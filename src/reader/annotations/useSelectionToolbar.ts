// src/reader/annotations/useSelectionToolbar.ts
// Issue #9 — the text-selection lifecycle extracted from the article route.
//
// Owns, behind ONE interface:
//   - selectionchange tracking (rAF-coalesced) → toolbar position + capture
//     result (UI-SPEC §Interaction 24). Issue #220: the toolbar mounts on
//     POINTER-UP only — while the pointer is down the drag's
//     selectionchanges are suppressed (no mid-drag mount, no reposition
//     jumping); keyboard selections show it immediately.
//   - the Gecko/WebKit focus-containment hold + saved-range restore
//     (Plan 13-11 G6 — .planning/debug/flowc-selection-toolbar-nvda.md),
//   - the keyboard routing matrix (Enter on <mark>, Tab routing onto
//     the toolbar, Tab-past dismissal, H/N shortcuts),
//   - focus-exit dismissal,
//   - issue #197/#220 — the ARMED slot-hold creation gesture: a slot digit (1–9, 0 for slot 10)
//     pressed at ANY point during a pointer gesture arms that slot; the
//     creation fires on pointer-up regardless of digit/pointer release
//     order. Escape mid-drag cancels; a new pointerdown re-arms after a
//     cancel. While armed during the sweep, the native selection is tinted
//     live with the slot's derived color (SelectionToolbarHost paints
//     `heldSlotTintFor(view.paintSlot)` onto the reading root; the
//     ::selection rule lives in app.css).
//   - issue #220 — the undo grace: every creation path arms a ~4s window in
//     which Escape deletes the just-created, UNEDITED highlight (one shot).
//     Retired by expiry, an edit to that highlight (retireGraceFor), a
//     dialog opening (the focusin retirement effect), or a newer creation.
//     It survives scrolling, resizing, and new selections. The Escape ladder
//     (topmost layer wins): open dialog (handled natively — modal dialogs
//     trap focus into the isFormField bail) → undo grace → fresh toolbar
//     (dismiss + collapse + return focus to the reading surface) → armed
//     hold (cancel) → nothing.
//   - issue #261 — the Current highlight (CONTEXT.md; currentHighlight.ts):
//     every creation path and highlight stepping (setCurrentHighlight) put
//     the reader's attention on a highlight, and Block stepping's current
//     block carries its own. It ends on a new selection, a page turn
//     (endCurrentHighlight; in scrolling, the highlight leaving the screen),
//     a step, another creation, or a dialog opening — no timer. Plain N with
//     nothing selected opens its annotation panel with the note ready to
//     write, ahead of creating anything over the current block.
//
// The route renders <SelectionToolbarHost> purely from the returned view
// store and handlers; every lifecycle invariant is testable at hook level
// (jsdom component tests) without mounting the whole reader. Issue #177: the
// toolbar's render state (rect, capture result, armed-hold paint slot) lives
// in that small external store, NOT in React state of the hook's caller — so
// a toolbar mounting, unmounting, or a hold starting re-renders only the
// host that subscribes, never the whole article route. Layout truth stays in
// the Playwright annotation specs (jsdom is not authoritative for layout).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MutableRefObject, RefObject } from "react";
import type { CanonicalArticle } from "../../content/types";
import type { HighlightSlot } from "../../content/schema";
import { MAX_HIGHLIGHT_SLOTS, defaultHighlightSlots } from "../../content/schema";
// Issue #195 — the ONE slot→creation-preset vocabulary (normalizeTags-backed).
import { slotLabel, slotPreset } from "../../annotations/highlightSlots";
import type { HighlightSlotPreset } from "../../annotations/highlightSlots";
// Issue #220 — the ONE slot→selection-tint derivation (same as the mark).
import { slotSelectionTint } from "../../settings/highlightTint";
import type { HighlightTintBases } from "../../settings/highlightTint";
import { keyIsTaken } from "../readerKeys";
import type { BlockStepTarget } from "../blockStepping";
// Issue #261 — the Current highlight's pure half.
import {
  highlightCoveringBlock,
  highlightOnBlock,
  resolveCurrentHighlight,
} from "./currentHighlight";
import type { CurrentHighlightMark } from "./currentHighlight";
import { visibleHighlightRect } from "./notePlacement";
import type {
  CreateFromSelectionResult,
  HighlightOverlayValue,
  ToolbarCaptureResult,
} from "./HighlightOverlay";

/**
 * Issue #177 — the toolbar's render state. Kept in an external store (not
 * the hook caller's React state) so updating it re-renders only the
 * component that subscribes (useSelectionToolbarView).
 */
export interface SelectionToolbarView {
  /** Live selection rect (position:fixed geometry). Null → toolbar hidden. */
  selectionRect: DOMRect | null;
  /** Enriched capture result. Null → toolbar hidden; !ok → hint variant. */
  captureResult: ToolbarCaptureResult | null;
  /**
   * Issue #220 — the armed slot (0-based) whose tint paints the native
   * selection while the sweep is live (armed + pointer down), or null.
   */
  paintSlot: number | null;
}

/** Read side of the view store (useSyncExternalStore-shaped). */
export interface SelectionToolbarViewStore {
  getSnapshot: () => SelectionToolbarView;
  subscribe: (listener: () => void) => () => void;
}

interface WritableViewStore extends SelectionToolbarViewStore {
  /** Merge `patch`; notifies only when a field actually changed. */
  set: (patch: Partial<SelectionToolbarView>) => void;
}

function createViewStore(): WritableViewStore {
  let view: SelectionToolbarView = { selectionRect: null, captureResult: null, paintSlot: null };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (patch) => {
      const changed = (Object.keys(patch) as Array<keyof SelectionToolbarView>).some(
        (key) => !Object.is(patch[key], view[key]),
      );
      if (!changed) return;
      view = { ...view, ...patch };
      for (const listener of listeners) listener();
    },
  };
}

/** Subscribe to the toolbar's render state (re-renders the caller only). */
export function useSelectionToolbarView(store: SelectionToolbarViewStore): SelectionToolbarView {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/**
 * Issue #220 — the CSS value for the reading root's `--held-slot-tint`
 * while an armed hold paints the native selection, or null. Derived at
 * render time from the CURRENT slots/bases, so a theme or slot edit
 * mid-hold re-derives like every other paint site — the same derivation
 * the eventual mark uses, so the release is seamless.
 */
export function heldSlotTintFor(
  paintSlot: number | null,
  slots: HighlightSlot[],
  bases?: HighlightTintBases,
): string | null {
  return paintSlot !== null ? slotSelectionTint(slots[paintSlot] ?? slots[0]!, bases) : null;
}

/** Issue #211 — a bare key (the block path never rides a chord). */
function noModifiers(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey;
}

/** Issue #261 — the highlight is still there, placed in the reading, and on
 * the reader's screen (in scrolling, leaving the screen ends it; in pages,
 * only the page on screen has marks). */
function isLiveHighlight(api: HighlightOverlayValue, id: string): boolean {
  const h = api.highlights.find((candidate) => candidate.record.id === id);
  if (!h || h.status === "ambiguous" || h.status === "orphan" || !h.resolvedPosition) return false;
  return visibleHighlightRect(id) !== null;
}

/** Every highlight's extent in the reading (null when it isn't placed). */
function placedHighlights(api: HighlightOverlayValue) {
  return api.highlights.map((h) => ({
    id: h.record.id,
    start: h.resolvedPosition?.start ?? null,
    end: h.resolvedPosition?.end ?? null,
  }));
}

/** The shipped-slot fallback for callers without settings (the unit harness;
 * any caller that omits the args keeps the pre-#195 behavior byte-for-byte). */
const FALLBACK_SLOTS = defaultHighlightSlots();

/** Issue #220 — the undo-grace window (~4s) after every creation. */
const GRACE_MS = 4000;

/** Issue #220 — the 0-based slot index a held digit key names, or null for
 * any other key. The one digit→slot vocabulary for keydown AND keyup.
 * Issue #41 (ADR 0012) — `1`–`9` name slots 1–9 and `0` names slot 10; a
 * digit beyond the current slot count is gated at the arm site (it does
 * nothing). */
export function slotIndexFromDigit(key: string): number | null {
  if (key === "0") return MAX_HIGHLIGHT_SLOTS - 1;
  return /^[1-9]$/.test(key) ? Number(key) - 1 : null;
}

export interface UseSelectionToolbarArgs {
  /**
   * The loaded article. Null while loading — the lifecycle no-ops (rules of
   * hooks: every listener registration is gated inside the effects) and a
   * swap clears the toolbar state (never carry a rect/capture/saved Range
   * across articles).
   */
  article: CanonicalArticle | null;
  /** Changes when the visible page or reading mode changes. */
  surfaceKey?: string | number;
  /**
   * The reading surface (<article> element) ref. Selection containment,
   * the measurement-body guard, and the H/N capture root all read it at
   * event/effect time.
   */
  readingRootRef: RefObject<HTMLElement | null>;
  /**
   * The article element as STATE (the route's callback-ref bridge). Effects
   * re-run when the element mounts; a bare ref would not re-trigger them.
   */
  articleEl: HTMLElement | null;
  /**
   * The HighlightOverlayProvider apiRef bridge (populated synchronously
   * during the provider's render). The hook reads captureCurrentSelection /
   * createHighlightFromSelection / setOpenPopoverFor through it.
   */
  highlightApiRef: MutableRefObject<HighlightOverlayValue | null>;
  /**
   * Issue #195 — the settings' ordered highlight slots (issue #41: 1..10). Defaults to the shipped
   * set so the hook's unit harness (and any caller without settings) keeps
   * the pre-slot behavior byte-for-byte.
   */
  highlightSlots?: HighlightSlot[];
  /**
   * Issue #195 — the POSITION of the settings' explicit default slot (issue
   * #41: the route resolves the stored identity → position). Ordinary
   * creation routes (Highlight button, H/N, the completed pointer gesture
   * showing slots) read it per creation; defaults to 0 (slot 1).
   */
  defaultHighlightSlotIndex?: number;
  /**
   * Issue #211 — Block stepping's current block (read at event time). With
   * NOTHING selected, the highlight keys act on it: a digit tap creates
   * with that slot over the whole block, H with the default slot, N with
   * Highlight + note, and Enter selects the block's text so the toolbar
   * shows. Any live selection (or a mounted toolbar) wins — the existing
   * behavior is untouched. Absent → no block path (the unit harness).
   */
  blockTargetRef?: RefObject<BlockStepTarget | null>;
  /** The reading's polite status line (a slot tap on a highlighted block). */
  announce?: (message: string) => void;
}

/**
 * The entire interface the article route needs to render the selection
 * toolbar: toolbar position, capture result, the highlight and
 * highlight-and-note activation handlers (toolbar buttons AND H/N share
 * ONE create path), the focus-exit dismissal (SelectionToolbar's
 * onFocusExit prop), the armed-hold live paint, and the undo-grace wiring.
 */
export interface SelectionToolbarController {
  /**
   * Issue #177 — the toolbar's render state (rect, capture result, armed
   * paint slot) as an external store. The caller does NOT re-render when it
   * changes; the component rendering the toolbar subscribes
   * (SelectionToolbarHost → useSelectionToolbarView).
   */
  view: SelectionToolbarViewStore;
  /**
   * Issue #195 — the resolved five-slot configuration the toolbar renders
   * (the settings' slots, or the shipped fallback). The route renders the
   * slot row from THIS value so the toolbar stays purely controller-driven.
   */
  slots: HighlightSlot[];
  /** Activate "Highlight" (bare) — toolbar button + H shortcut. */
  handleHighlight: () => void;
  /**
   * Issue #195 — activate slot `index` (0-based) from the toolbar's visible
   * slot row: with a fresh selection it creates the highlight with that
   * slot's color + tags (no annotation panel opens). With no selection it
   * no-ops (the saved-state apply variant retired with issue #220's
   * auto-dismiss — apply reaches an existing highlight through the mark →
   * panel → "Apply slot" path).
   */
  handleActivateSlot: (index: number) => void;
  /**
   * Issue #220 — retire the undo grace when `id` matches its target.
   * Wired to the overlay's onHighlightEdited so a note/tag/color edit (or
   * deletion) can never leave a grace whose Escape would discard the
   * reader's subsequent writing.
   */
  retireGraceFor: (id: string) => void;
  /** Activate "Highlight + note" — toolbar button + N shortcut. */
  handleHighlightAndNote: () => void;
  /** Issue #198 — save the selection as a highlight with a new slot's
   * payload, no undo grace; resolves its id (null: nothing saved). */
  createWithNewSlot: (slot: HighlightSlot) => Promise<string | null>;
  /** Focus-exit dismissal (the toolbar's focusout → this). */
  dismissFromFocusExit: () => void;
  /** Issue #261 — highlight stepping landed on `id`: it becomes the current
   * highlight (CONTEXT.md). */
  setCurrentHighlight: (id: string) => void;
  /** Issue #261 — a page turn ends the current highlight. */
  endCurrentHighlight: () => void;
}

/** Issue #220 — the highlight Escape would undo. `saving` until its first
 * save finishes (issue #309). */
interface UndoGrace {
  id: string;
  saving: boolean;
}

export function useSelectionToolbar({
  article,
  readingRootRef,
  articleEl,
  highlightApiRef,
  surfaceKey,
  highlightSlots,
  defaultHighlightSlotIndex = 0,
  blockTargetRef,
  announce,
}: UseSelectionToolbarArgs): SelectionToolbarController {
  const announceRef = useRef(announce);
  announceRef.current = announce;
  // The live selection rect + enriched capture result for the current
  // selection (ok / overlap / empty / empty-span / ineligible /
  // boundary-ineligible / measurement-body — Phase 19 vocabulary).
  // Issue #177 — held in an external store, so these updates never
  // re-render the hook's caller (the article route).
  const [view] = useState(createViewStore);
  // Event-time refs shared by the listeners (registered once per article
  // mount; every read happens at EVENT time, never from a stale closure):
  //   pendingSavesRef — in-flight pointer-path persistence (creation
  //     re-entrancy guard).
  //   generationRef — gesture generation; a new gesture invalidates an
  //     in-flight save's result.
  //   lastValidRangeRef — Plan 13-11 (G6): the saved live Range from the
  //     last VALID selection. Gecko/WebKit collapse the document selection
  //     synchronously whenever DOM focus moves, so the toolbar's keyboard
  //     activation path cannot rely on the live selection. Cleared in every
  //     branch that clears selectionRect/captureResult so it can never
  //     resurrect a stale selection. The clone is the ONLY persisted
  //     selection state.
  const pendingSavesRef = useRef(0);
  const generationRef = useRef(0);
  const lastValidRangeRef = useRef<Range | null>(null);
  // Issue #220 — the undo grace: the most recent UNEDITED creation, one
  // Escape-shot. The ref is what event-time reads use; the state drives the
  // expiry timer. updateGrace is their only writer. A newer creation REPLACES
  // the target (fresh timer); retirement is expiry / edit / dialog-open
  // (focusin).
  // Issue #309 — it starts when the highlight is shown, not when its save
  // finishes: in between, Escape would do nothing, or undo an older highlight.
  // The expiry window only starts once the save has finished.
  const [grace, setGrace] = useState<UndoGrace | null>(null);
  const graceRef = useRef<UndoGrace | null>(null);
  const updateGrace = useCallback((next: UndoGrace | null): void => {
    graceRef.current = next;
    setGrace(next);
  }, []);
  // The highlight Escape undid while it was still being saved: its creation
  // must not open a note for it afterwards.
  const undoneWhileSavingRef = useRef<string | null>(null);
  // Issue #261 — the Current highlight's last event (currentHighlight.ts),
  // stamped with Block stepping's move count; read at N time.
  const currentMarkRef = useRef<CurrentHighlightMark>(null);
  /** Block stepping's move count now (0 without Block stepping). */
  const blockMoves = useCallback(
    (): number => blockTargetRef?.current?.moves() ?? 0,
    [blockTargetRef],
  );
  const setCurrentHighlight = useCallback(
    (id: string): void => {
      currentMarkRef.current = { kind: "highlight", id, blockMoves: blockMoves() };
    },
    [blockMoves],
  );
  const endCurrentHighlight = useCallback((): void => {
    currentMarkRef.current = { kind: "ended", blockMoves: blockMoves() };
  }, [blockMoves]);
  // Issue #197/#220 — the armed slot-hold gesture, all read at EVENT time
  // (the listeners register once per article mount):
  //   armedSlotRef — the slot (0-based) a digit press armed for the current
  //     or next pointer gesture. A keyup disarms ONLY outside an active
  //     gesture (release-order independence: a digit released mid-gesture
  //     stays armed until pointer-up, and a successful creation consumes
  //     the arm).
  //   armedKeyCodeRef — physical key identity, surviving modifier changes
  //     between press and release (Shift+digit keyup spells a shifted key).
  //   holdCancelledRef — Escape pressed DURING an armed gesture (pointer
  //     down); suppresses that gesture's creation entirely (the native
  //     selection stays available). Only a new pointerdown re-arms — within
  //     a cancelled gesture nothing, not even a fresh digit press,
  //     resurrects the creation.
  //   pointerDownRef — a pointer button is physically down. It scopes the
  //     armed-cancel Escape rung to real gestures AND suppresses the
  //     toolbar's selectionchange mount/reposition while dragging.
  const armedSlotRef = useRef<number | null>(null);
  const armedKeyCodeRef = useRef<string | null>(null);
  // Field-feedback flash fix — true exactly while an armed pointer-up save is
  // in flight. Selectionchange-driven publishes stay suppressed for that
  // window: rendering the marks can fire selectionchange with the selection
  // still live, and without this the toolbar would mount for one frame
  // between the save's start and the creation's own clear (the reported
  // "toolbar flashes then disappears"). Cleared when the save settles, and
  // by a fresh pointerdown — a new gesture owns the surface from that
  // moment. A publish that ARRIVES during that window is deferred, not
  // dropped: savePublishPendingRef remembers it, and the save's settlement
  // re-publishes (a newer keyboard selection made while the save was in
  // flight still gets its toolbar — a beat later, never flashed).
  const armedSaveInFlightRef = useRef(false);
  const savePublishPendingRef = useRef(false);
  // Whether the ARMED digit's own keyup already arrived (a plain release is
  // tolerated mid-gesture for release-order independence, but the arm must
  // die at gesture end if the digit is no longer down — a stale arm would
  // otherwise create on a later, unrelated plain drag).
  const armedKeyReleasedRef = useRef(false);
  const holdCancelledRef = useRef(false);
  const pointerDownRef = useRef(false);
  // Issue #220 — the live-paint slot (view.paintSlot) is non-null exactly
  // while the sweep should paint: armed AND pointer down. Issue #177: it
  // rides the view store, so a hold starting or ending re-renders only the
  // toolbar host that applies the paint, never the article route.
  const setPaintSlot = useCallback((paintSlot: number | null) => view.set({ paintSlot }), [view]);
  // Issue #195 — the slot configuration the creation routes read at event
  // time. The defaults keep the hook's unit harness (and any caller without
  // settings) byte-compatible with the pre-slot behavior.
  const slots = highlightSlots ?? FALLBACK_SLOTS;
  /** The slot at `index` — one lookup shape shared by the visible picker's
   * activation and the armed-hold gesture. */
  const slotAt = useCallback(
    (index: number): HighlightSlot => slots[index] ?? FALLBACK_SLOTS[0]!,
    [slots],
  );
  // Issue #41 — the event-time slot count: a digit beyond it never arms (the
  // keydown listener is registered once per mount, so it reads the ref).
  const slotCountRef = useRef(slots.length);
  slotCountRef.current = slots.length;
  /** The explicit default slot's creation payload, read per invocation. */
  const defaultPreset = useCallback(
    (): HighlightSlotPreset => slotPreset(slotAt(defaultHighlightSlotIndex)),
    [slotAt, defaultHighlightSlotIndex],
  );
  // Event-time reads for the window listeners (registered once per article
  // mount — NO state deps; the Tab branches read the store at EVENT time,
  // never a stale closure).
  const isCaptureOk = useCallback(() => view.getSnapshot().captureResult?.ok === true, [view]);
  const isToolbarRectActive = useCallback(() => view.getSnapshot().selectionRect !== null, [view]);

  /** The exact trio every clear-branch clears. */
  const clearToolbarState = useCallback(() => {
    view.set({ selectionRect: null, captureResult: null });
    lastValidRangeRef.current = null;
  }, [view]);

  /** Issue #220 — disarm the armed hold + its live paint. Shared by the
   * consumed-creation, keyup, blur, and article-reset paths. */
  const disarmHold = useCallback(() => {
    armedSlotRef.current = null;
    armedKeyCodeRef.current = null;
    armedKeyReleasedRef.current = false;
    setPaintSlot(null);
  }, [setPaintSlot]);

  // Article mount/swap reset: a stale rect/capture/saved Range from the
  // previous article must never flash (or resurrect a detached selection)
  // across an article transition. Issue #220: the hold gesture state resets
  // with it (a swap mid-hold never carries the slot into the next article).
  useEffect(() => {
    clearToolbarState();
    generationRef.current += 1;
    disarmHold();
    holdCancelledRef.current = false;
  }, [article, surfaceKey, clearToolbarState, disarmHold]);

  // Issue #220 — the undo grace resets on an ARTICLE swap only (its target
  // highlight belongs to the previous article); surface changes — page
  // turns, mode switches — are scrolling to the grace, and it survives
  // scrolling by contract.
  useEffect(() => {
    updateGrace(null);
    // Issue #261 — the current highlight belongs to its article too.
    currentMarkRef.current = null;
  }, [article, updateGrace]);

  // Plan 13-11 (G6 — truth 4, the Tab-past exit): stable focus-exit
  // dismissal passed to SelectionToolbar as onFocusExit (the focusout
  // detection itself lives on the toolbar root). Idempotent by construction
  // (clearing already-cleared state is a no-op), which is what makes it safe
  // around both activation paths: the Enter/click activation relies on its
  // OWN clear above, which runs before any focus move. This is the ONLY
  // Tab-past dismissal mechanism in Chromium, where the live selection
  // survives the focus move so selectionchange never fires a collapse.
  const dismissFromFocusExit = useCallback(() => {
    generationRef.current += 1;
    clearToolbarState();
  }, [clearToolbarState]);

  /**
   * Issue #220 — the ONE "publish the live selection into toolbar state"
   * body, shared by the selectionchange rAF (keyboard + AT selections,
   * post-release repositions) and the pointer-up publish. Guards: collapsed
   * (unless the focus-containment hold applies), outside the reading
   * surface, inside the hidden measurement body (D5-08). NOT called while
   * the pointer is down — that is the mid-drag suppression.
   */
  const syncToolbarFromSelection = useCallback(() => {
    // The flash fix: an in-flight armed save owns the toolbar state
    // transition (its success clears, its failure re-publishes). A publish
    // here would mount the toolbar for one frame mid-save — defer it; the
    // save's settlement re-publishes if the outcome leaves it wanted.
    if (armedSaveInFlightRef.current) {
      savePublishPendingRef.current = true;
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      // Plan 13-11 (G6 focus-containment hold): if the toolbar currently
      // owns focus, this collapse was caused by the focus move itself
      // (Gecko/WebKit collapse the selection synchronously inside
      // focus()). Keep the toolbar mounted with its last
      // captureResult/selectionRect while it contains
      // document.activeElement. Focus-INTO and intra-toolbar survival
      // are owned here; focus-EXIT is owned by the toolbar's focusout →
      // dismissFromFocusExit. They never conflict: the hold applies only
      // while activeElement is inside the toolbar, the dismissal only
      // when the incoming focus target is outside it.
      const active = document.activeElement;
      if (active instanceof Element && active.closest(".selection-toolbar") !== null) {
        return; // the toolbar stays mounted while it owns focus
      }
      clearToolbarState();
      return;
    }
    // Only track selections inside the reading surface. Selections
    // outside (e.g. in chrome) don't trigger the toolbar.
    const range = selection.getRangeAt(0);
    const articleNode = readingRootRef.current;
    if (
      !articleNode ||
      !articleNode.contains(range.startContainer) ||
      !articleNode.contains(range.endContainer)
    ) {
      clearToolbarState();
      return;
    }
    // Skip selections inside the hidden measurement body (D5-08 — should
    // never happen due to user-select:none, but defend).
    const measurementBody = articleNode.querySelector(".article-body-measurement");
    if (
      measurementBody &&
      (measurementBody.contains(range.startContainer) ||
        measurementBody.contains(range.endContainer))
    ) {
      clearToolbarState();
      return;
    }
    // Plan 13-11 (G6): persist the valid Range for the keyboard
    // activation path's restore branch. Cloned — the live Range mutates
    // with the selection.
    lastValidRangeRef.current = range.cloneRange();
    // Issue #261 — a new selection ends the current highlight.
    endCurrentHighlight();
    // Enriched capture result (capture + D5-13 overlap check — no
    // highlight created).
    const api = highlightApiRef.current;
    view.set({
      selectionRect: range.getBoundingClientRect(),
      ...(api ? { captureResult: api.captureCurrentSelection(articleNode) } : {}),
    });
  }, [readingRootRef, highlightApiRef, clearToolbarState, view, endCurrentHighlight]);

  // Issue #220 — the undo-grace expiry: one timer per grace target; a newer
  // creation replaces the target (new object identity → fresh full window).
  useEffect(() => {
    if (grace === null || grace.saving) return;
    const timer = window.setTimeout(() => updateGrace(null), GRACE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [grace, updateGrace]);

  // Issue #220 — "a dialog opening retires the grace": modal dialogs trap
  // focus (showModal moves it in synchronously), so the FIRST focus landing
  // inside any open <dialog> is the observable moment a dialog opened. The
  // annotation panel, note editor, and settings all open such dialogs; from
  // that moment Escape belongs to the dialog (dismiss + save) and the grace
  // is gone — it can never fire "through" a dialog.
  useEffect(() => {
    if (!article || !articleEl) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("dialog[open]") !== null) {
        updateGrace(null);
        // Issue #261 — opening any panel ends the current highlight.
        endCurrentHighlight();
      }
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [article, articleEl, endCurrentHighlight, updateGrace]);

  /** Issue #220 — arm the undo grace for a creation as it is shown. A newer
   * creation replaces the target. */
  const armGrace = useCallback((id: string) => updateGrace({ id, saving: true }), [updateGrace]);
  /** Issue #309 — the creation's save finished: its undo window starts now,
   * unless the grace was used, retired or replaced while saving. */
  const startGraceWindow = useCallback(
    (id: string) => {
      if (graceRef.current?.id === id) updateGrace({ id, saving: false });
    },
    [updateGrace],
  );

  /**
   * H/N shortcuts (UI-SPEC §Interaction 33) + the toolbar buttons' +
   * slot row's activation path — ONE create path. SELECTION-DEPENDENT: bails
   * (no action) when window.getSelection() is collapsed or captureSelection
   * returns ok:false, so H/N are never hijacked while just reading.
   *
   * Issue #220 — every creation auto-dismisses the toolbar (the saved-state
   * variant is gone) and arms the undo grace; the announcement itself
   * ("Highlight saved. Press Escape to undo.") rides the shared creation
   * path in useAnnotationState.
   *
   * Saved-range restore (Plan 13-11 G6): Gecko/WebKit collapse the selection
   * synchronously when focus moved onto the toolbar, so Enter on a focused
   * toolbar button (or H/N with focus inside the toolbar) arrives with a
   * collapsed live selection. If focus is INSIDE the toolbar and we hold the
   * last valid Range, restore it and fall through — the restored Range
   * re-enters createHighlightFromSelection, so the single-block rule,
   * overlap check, measurement-body guard, and grapheme capture all
   * re-validate against the live DOM (ONE creation path, zero forked
   * validation). H/N with focus anywhere else can never resurrect a stale
   * selection.
   */
  const runCreation = useCallback(
    async (
      withNote: boolean,
      preset: HighlightSlotPreset,
      armUndo = true,
    ): Promise<string | null> => {
      const api = highlightApiRef.current;
      const readingRoot = readingRootRef.current;
      if (!api || !readingRoot || pendingSavesRef.current > 0) return null;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        const active = document.activeElement;
        if (
          selection &&
          active instanceof Element &&
          active.closest(".selection-toolbar") !== null &&
          lastValidRangeRef.current !== null
        ) {
          selection.removeAllRanges();
          selection.addRange(lastValidRangeRef.current);
        } else {
          return null;
        }
      }
      const result: CreateFromSelectionResult = await api.createHighlightFromSelection(
        readingRoot,
        preset,
        armUndo,
        // Issue #313 — all of this happens as the highlight is shown, not when
        // its save finishes: by then the selection may be the reader's next.
        (id) => {
          // Clear the selection so the <mark> renders cleanly, then the toolbar
          // state so it dismisses on highlight creation (UI-SPEC §Interaction
          // 25). Runs BEFORE any focus move (Enter does not move focus), so the
          // focus-exit dismissal can only ever be a no-op after this.
          window.getSelection()?.removeAllRanges();
          clearToolbarState();
          // Issue #198 — New slot ("+") arms no undo grace: Settings takes over
          // at once (the reader deletes the highlight from the panel if unwanted).
          if (armUndo) armGrace(id);
          // Issue #261 — the highlight just made is the current highlight (a
          // panel opening next — N, New slot's Settings — ends it at once).
          setCurrentHighlight(id);
        },
      );
      if (!result.ok) return null; // invalid selection — toolbar shows the hint
      startGraceWindow(result.highlightId);
      if (withNote && undoneWhileSavingRef.current !== result.highlightId) {
        // N: open the note popover for the new highlight. Strictly ordered:
        // state-clear → toolbar unmount → popover opens — any focusout the
        // unmount dispatches is an idempotent no-op, never a double-dismiss.
        // The popover is a modal dialog: its opening retires this grace via
        // the focusin effect (Escape there dismisses the dialog — the
        // highlight survives — exactly the panel anchor's contract).
        api.setOpenPopoverFor(result.highlightId);
      }
      return result.highlightId;
    },
    [
      highlightApiRef,
      readingRootRef,
      clearToolbarState,
      armGrace,
      startGraceWindow,
      setCurrentHighlight,
    ],
  );

  /**
   * Issue #211 — the highlight keys over Block stepping's current block when
   * NOTHING is selected. The same creation body as the selection routes
   * (createHighlightAt shares createHighlightFromSelection's overlap
   * refusal, in-flight guard and preset), then the same aftermath: the
   * toolbar state clears, the undo grace arms, and N opens the note.
   * Returns false when there is no current block to act on, so the caller
   * falls through to the ordinary (selection-dependent) behavior.
   */
  const runBlockCreation = useCallback(
    (withNote: boolean, preset: HighlightSlotPreset): boolean => {
      const api = highlightApiRef.current;
      const stop = blockTargetRef?.current?.current() ?? null;
      if (!api || !stop || pendingSavesRef.current > 0) return false;
      void (async () => {
        const result = await api.createHighlightAt(stop, preset, true, (id) => {
          clearToolbarState();
          armGrace(id);
          setCurrentHighlight(id); // issue #261
        });
        if (!result.ok) return; // refused (overlap) — announced by the overlay
        startGraceWindow(result.highlightId);
        if (withNote && undoneWhileSavingRef.current !== result.highlightId)
          api.setOpenPopoverFor(result.highlightId);
      })();
      return true;
    },
    [
      highlightApiRef,
      blockTargetRef,
      clearToolbarState,
      armGrace,
      startGraceWindow,
      setCurrentHighlight,
    ],
  );
  /**
   * Issue #261 — plain N with nothing selected: open the current
   * highlight's annotation panel with the note ready to write. Returns
   * false when there is no current highlight, so the caller falls through
   * to the block creation and then the ordinary behavior.
   */
  const openCurrentHighlightNote = useCallback((): boolean => {
    const api = highlightApiRef.current;
    if (!api) return false;
    const id = resolveCurrentHighlight(currentMarkRef.current, {
      blockMoves: blockMoves(),
      isLive: (candidate) => isLiveHighlight(api, candidate),
      blockHighlightId: () => {
        const stop = blockTargetRef?.current?.current() ?? null;
        if (!stop) return null;
        return highlightOnBlock(placedHighlights(api), stop);
      },
    });
    if (id === null) return false;
    api.setOpenPopoverFor(id);
    return true;
  }, [highlightApiRef, blockTargetRef, blockMoves]);
  /** Enter on a block that carries a highlight opens that highlight's
   * annotation panel (the first in reading order, as N chooses). Returns false
   * when the current block carries none: Enter then selects the block. */
  const openBlockHighlight = useCallback((): boolean => {
    const api = highlightApiRef.current;
    const stop = blockTargetRef?.current?.current() ?? null;
    if (!api || !stop) return false;
    const id = highlightOnBlock(placedHighlights(api), stop);
    const rect = id === null ? null : visibleHighlightRect(id);
    if (id === null || rect === null) return false;
    api.setControlsFor({ id, rect, focus: true });
    return true;
  }, [highlightApiRef, blockTargetRef]);
  /** A slot tap on a block that is highlighted whole re-slots that highlight.
   * Returns false for any other block, a partly highlighted one included: a
   * digit never recolors a phrase inside the block. */
  const applySlotToBlock = useCallback(
    (slot: HighlightSlot, index: number): boolean => {
      const api = highlightApiRef.current;
      const stop = blockTargetRef?.current?.current() ?? null;
      if (!api || !stop) return false;
      const id = highlightCoveringBlock(placedHighlights(api), stop);
      if (id === null) return false;
      void api.applyHighlightSlot(id, slot).then(
        () => announceRef.current?.(`${slotLabel(slot, index)} applied.`),
        () => announceRef.current?.("Couldn't apply slot. Try again."),
      );
      return true;
    },
    [highlightApiRef, blockTargetRef],
  );
  /** Issue #211 — "nothing selected": no live selection and no toolbar
   * (focus moving into the toolbar collapses the live selection in
   * Gecko/WebKit; the mounted toolbar still owns the keys then). */
  const nothingSelected = useCallback((): boolean => {
    const selection = window.getSelection();
    const live = selection !== null && !selection.isCollapsed && selection.rangeCount > 0;
    return !live && !isToolbarRectActive();
  }, [isToolbarRectActive]);
  const runBlockCreationRef = useRef(runBlockCreation);
  runBlockCreationRef.current = runBlockCreation;
  const openBlockHighlightRef = useRef(openBlockHighlight);
  openBlockHighlightRef.current = openBlockHighlight;
  const applySlotToBlockRef = useRef(applySlotToBlock);
  applySlotToBlockRef.current = applySlotToBlock;
  const openCurrentHighlightNoteRef = useRef(openCurrentHighlightNote);
  openCurrentHighlightNoteRef.current = openCurrentHighlightNote;
  const nothingSelectedRef = useRef(nothingSelected);
  nothingSelectedRef.current = nothingSelected;
  const defaultPresetRef = useRef(defaultPreset);
  defaultPresetRef.current = defaultPreset;
  const slotAtRef = useRef(slotAt);
  slotAtRef.current = slotAt;

  /** Stable `() => void` wrappers for the toolbar buttons + keydown refs. */
  const handleHighlight = useCallback(() => {
    void runCreation(false, defaultPreset());
  }, [runCreation, defaultPreset]);
  const handleHighlightAndNote = useCallback(() => {
    void runCreation(true, defaultPreset());
  }, [runCreation, defaultPreset]);
  /**
   * Issue #195 — a visible slot activation creates with that slot's payload
   * (no panel opens). The no-selection case is owned by runCreation's
   * guards — INCLUDING the Gecko/WebKit restore branch (focus inside the
   * toolbar + the saved Range), which a keyboard Enter on a slot pill NEEDS
   * in Firefox/WebKit where the focus move collapsed the live selection.
   * Issue #220: the saved-state apply variant is gone (apply reaches an
   * existing highlight through mark → panel → Apply slot).
   */
  const handleActivateSlot = useCallback(
    (index: number): void => {
      void runCreation(false, slotPreset(slotAt(index)));
    },
    [slotAt, runCreation],
  );
  /**
   * Issue #198 — the toolbar's New slot ("+"): save the highlight NOW with
   * the new slot's payload (a copy of the default at this moment) through
   * the same creation path, with no undo grace. Resolves the new
   * highlight's id, or null when nothing was saved.
   */
  const createWithNewSlot = useCallback(
    (slot: HighlightSlot): Promise<string | null> => runCreation(false, slotPreset(slot), false),
    [runCreation],
  );
  const handleHighlightRef = useRef(handleHighlight);
  handleHighlightRef.current = handleHighlight;
  const handleHighlightAndNoteRef = useRef(handleHighlightAndNote);
  handleHighlightAndNoteRef.current = handleHighlightAndNote;
  // Field-feedback round — the keyup tap-commit reaches the slot creation
  // through this mirror (the keyup listener registers once per article
  // mount with NO state deps; the ref is re-pointed every render, so slot
  // edits are always read at event time).
  const commitSlotRef = useRef(handleActivateSlot);
  commitSlotRef.current = handleActivateSlot;

  // Issue #220 — retire the grace when an edit (note, tags, color, or
  // deletion) targets ITS highlight. Wired from ArticleView to the overlay's
  // onHighlightEdited notification; only the matching id clears (an edit to
  // an OLDER highlight never retires a newer creation's grace).
  const retireGraceFor = useCallback(
    (id: string): void => {
      if (graceRef.current?.id === id) updateGrace(null);
    },
    [updateGrace],
  );

  useEffect(() => {
    if (!article || !articleEl) return;
    const onKey = (event: KeyboardEvent) => {
      if (keyIsTaken(event)) return;
      const key = event.key;
      // Keyboard selection shaping must invalidate pending pointer feedback.
      if (
        event.shiftKey &&
        [
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "Home",
          "End",
          "PageUp",
          "PageDown",
        ].includes(key)
      ) {
        generationRef.current += 1;
      }
      // Issue #220 — arm-on-press. A bare slot digit (issue #41: 1–9, 0 for
      // slot 10 — only within the current slot count; never with modifier
      // keys, never in editable fields — the isFormField bail above) arms
      // that slot for the current or next pointer gesture; auto-repeat
      // re-affirms. The arm survives a digit keyup DURING a gesture
      // (release-order independence) and is consumed by the creation.
      const digitSlot = slotIndexFromDigit(key);
      if (
        digitSlot !== null &&
        digitSlot < slotCountRef.current &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        armedSlotRef.current = digitSlot;
        armedKeyCodeRef.current = event.code || null;
        armedKeyReleasedRef.current = false;
        // Mid-gesture presses paint immediately (the sweep tints as it goes).
        if (pointerDownRef.current) setPaintSlot(digitSlot);
      }
      if (key === "Escape") {
        // The Escape ladder (issue #220 — topmost layer wins). Rung 1, an
        // open dialog, never reaches here: modal dialogs trap focus, so the
        // isFormField bail above already handed them the key (dismiss +
        // save), and the focusin effect retired the grace at open.
        // A refusal on screen is the topmost layer and offers nothing to
        // save: Escape takes only it away. Undoing here would delete the
        // very highlight the refusal is about.
        if (isToolbarRectActive() && !isCaptureOk()) {
          event.preventDefault();
          dismissFromFocusExit();
          window.getSelection()?.removeAllRanges();
          document.body.focus();
          return;
        }
        // Rung 2 — the undo grace: delete the just-created, UNEDITED
        // highlight (one shot).
        // Each rung that acts claims the key (preventDefault), so the
        // ladder's last rung — leaving full-page reading (issue #195) —
        // never fires on the same press.
        const g = graceRef.current;
        if (g !== null) {
          event.preventDefault();
          updateGrace(null); // consume first — one shot, never a repeat
          if (g.saving) undoneWhileSavingRef.current = g.id;
          // Issue #174 — deleteHighlight RETHROWS after routing a failed
          // write to StorageBanner (the optimistic removal rolls back, so
          // the mark stays); the no-op catch keeps the fire-and-forget
          // grace path from turning that routed error into an unhandled
          // rejection.
          void highlightApiRef.current?.deleteHighlight(g.id)?.catch(() => {});
          return;
        }
        // Rung 3 — the fresh toolbar over a selection: its FIRST explicit
        // keyboard dismissal. Dismiss, collapse the native selection, and
        // return focus to the reading context (body — where focus rests
        // during ordinary keyboard reading; when the reader had Tabbed into
        // the toolbar, unmounting it already drops focus to body).
        if (isToolbarRectActive()) {
          event.preventDefault();
          dismissFromFocusExit();
          window.getSelection()?.removeAllRanges();
          document.body.focus();
          return;
        }
        // Rung 4 — an armed hold: Escape cancels the gesture's pending
        // creation (the hold is still physically down; undoing an OLDER
        // highlight is never what a mid-hold Escape means — and with the
        // ladder above, a live grace would already have fired).
        if (armedSlotRef.current !== null && pointerDownRef.current) {
          event.preventDefault();
          holdCancelledRef.current = true;
        }
        // Otherwise nothing.
        return;
      }
      // Enter on a focused <mark> (D5-10 / UI-SPEC §Interaction 29)
      // exposes the lightweight highlight controls via setControlsFor —
      // keyboard activation moves focus INTO the controls (the focus flag),
      // the writing-only editor stays one step away. Space is deliberately
      // NOT an activation key here (GitHub issue #175): closing the panel
      // returns focus to the mark, and the reader's next Space must only
      // turn the page (PageTurnControls) or scroll natively (scrolling
      // mode) — never also reopen the panel. The mark is not a button, so
      // Enter is its whole activation contract.
      if (key === "Enter") {
        const target = event.target as HTMLElement | null;
        const mark = target?.closest?.("mark.highlight[data-highlight-id]") as HTMLElement | null;
        if (mark) {
          event.preventDefault();
          const id = mark.getAttribute("data-highlight-id");
          const api = highlightApiRef.current;
          if (id && api) {
            api.setControlsFor({ id, rect: mark.getBoundingClientRect(), focus: true });
          }
          return;
        }
      }
      // Field-feedback round — Enter over a mounted, valid toolbar selection
      // commits the default slot (the toolbar is the standing save surface;
      // Enter is its commit key). Reading context ONLY: never in form fields
      // (the isFormField bail above), never on a focused <mark> (handled
      // above — that Enter opens the panel), never on a focused link or any
      // other article focusable (their native activation wins), never while
      // focus is inside the toolbar (native button activation). A hint
      // toolbar (captureOk false) never commits. Rides the ONE creation
      // path via the H mirror: auto-dismiss, grace, announcement included.
      if (key === "Enter") {
        const active = document.activeElement;
        const activeEl = active instanceof Element ? active : null;
        const articleNode = readingRootRef.current;
        const inReadingContext =
          active === document.body ||
          (activeEl !== null &&
            articleNode !== null &&
            articleNode.contains(activeEl) &&
            activeEl.closest("a, button, input, textarea, select, summary, [contenteditable]") ===
              null);
        if (inReadingContext && isCaptureOk() && isToolbarRectActive()) {
          event.preventDefault();
          handleHighlightRef.current();
        } else if (
          inReadingContext &&
          !event.repeat &&
          nothingSelectedRef.current() &&
          (openBlockHighlightRef.current() || blockTargetRef?.current?.selectText() === true)
        ) {
          // Issue #211 — Enter with nothing selected selects the current
          // block's text; the keyboard selection mounts the toolbar at once
          // (selectionchange), and a second Enter commits the default slot
          // through the branch above, as for any selection.
          event.preventDefault();
        }
      }
      // Plan 13-11 (G6 — Flow C2 Tab routing): a plain Tab from the reading
      // context routes focus DIRECTLY onto the toolbar's first button. The
      // toolbar sits near the END of DOM order, so "Tab to it" would mean a
      // long walk; and in Gecko/WebKit the FIRST Tab collapsed the selection
      // and unmounted the toolbar before focus could ever arrive. Per
      // engine: chromium keeps the live selection (activation proceeds
      // normally); firefox/webkit collapse it synchronously inside focus()
      // → the containment guard in syncToolbarFromSelection keeps the
      // toolbar mounted. Guards, ALL evaluated at EVENT time:
      //   - plain Tab only (never touch Shift+Tab);
      //   - captureOk — never route into a hint-only toolbar;
      //   - toolbarRectActive non-null — the toolbar is actually mounted;
      //   - activeElement is document.body OR contained by the article
      //     (dialogs/popovers are never intercepted);
      //   - activeElement NOT already inside .selection-toolbar;
      //   - a toolbar button actually exists right before preventDefault
      //     (trap-proofing: after a focus-exit dismissal unmounts the
      //     toolbar, Tab proceeds natively — no bounce-back loop).
      if (key === "Tab" && !event.shiftKey) {
        const active = document.activeElement;
        const activeEl = active instanceof Element ? active : null;
        const articleNode = readingRootRef.current;
        const inReadingContext =
          active === document.body ||
          (activeEl !== null && articleNode !== null && articleNode.contains(activeEl));
        const insideToolbar = activeEl !== null && activeEl.closest(".selection-toolbar") !== null;
        if (isCaptureOk() && isToolbarRectActive() && inReadingContext && !insideToolbar) {
          const toolbarBtn = document.querySelector<HTMLElement>(".selection-toolbar button");
          if (toolbarBtn) {
            event.preventDefault();
            toolbarBtn.focus();
            return;
          }
        }
        // Plan 13-11 (G6 — truth 4 completion): a Tab pressed ON the
        // toolbar's LAST button is "tabbing past the toolbar" — dismiss.
        // Firefox parks focus on the last focusable when nothing follows it
        // (no focusout fires — the dismissal would wedge otherwise). No
        // preventDefault; idempotent with any focusout that follows.
        if (insideToolbar) {
          const toolbarRoot = document.querySelector(".selection-toolbar");
          const toolbarButtons = toolbarRoot?.querySelectorAll("button");
          const lastBtn = toolbarButtons?.[toolbarButtons.length - 1];
          if (activeEl !== null && lastBtn instanceof Element && lastBtn.contains(activeEl)) {
            dismissFromFocusExit();
          }
        }
      }
      // H/N highlight the current selection (UI-SPEC §Interaction 33) — the
      // explicit default slot's payload rides the ONE creation path (#195).
      // No preventDefault — no native default action worth suppressing.
      // Issue #211 — with NOTHING selected they act on Block stepping's
      // current block instead (whole block, same creation path).
      if (key === "h" || key === "H") {
        if (!(
          noModifiers(event) &&
          nothingSelectedRef.current() &&
          runBlockCreationRef.current(false, defaultPresetRef.current())
        )) {
          handleHighlightRef.current();
        }
      } else if (key === "n" || key === "N") {
        // Issue #261 — the current highlight comes first: plain N with
        // nothing selected opens its note (ahead of block stepping's
        // N-creates, which would refuse the overlap anyway).
        if (
          noModifiers(event) &&
          !event.shiftKey &&
          nothingSelectedRef.current() &&
          openCurrentHighlightNoteRef.current()
        ) {
          event.preventDefault();
          return;
        }
        if (!(
          noModifiers(event) &&
          nothingSelectedRef.current() &&
          runBlockCreationRef.current(true, defaultPresetRef.current())
        )) {
          handleHighlightAndNoteRef.current();
        }
      }
    };
    // Registered on window (shortcuts from anywhere in the app while an
    // article is mounted, EXCEPT inside form fields per isFormField).
    // Never passive — the Tab branch's preventDefault needs it.
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
    // dismissFromFocusExit and the store readers are stable — listed for
    // the exhaustive-deps rule. NO state deps: the Tab branches read refs
    // and the view store at event time.
  }, [
    article,
    articleEl,
    readingRootRef,
    highlightApiRef,
    dismissFromFocusExit,
    clearToolbarState,
    isCaptureOk,
    isToolbarRectActive,
    setPaintSlot,
    blockTargetRef,
    updateGrace,
  ]);

  // Issue #220 — the armed hold's release semantics: a digit keyup disarms
  // ONLY outside an active gesture (inside one, the arm survives until
  // pointer-up — release-order independence). A window blur clears the arm,
  // the press tracker, and the paint (a keyup/pointerup can never arrive
  // once the window loses focus mid-hold — without this the hold would
  // stick and silently retarget the NEXT ordinary selection). Only the
  // ARMED digit's own keyup disarms (a second digit released first must not
  // end the first's arm).
  useEffect(() => {
    if (!article || !articleEl) return;
    const onKeyUp = (event: KeyboardEvent) => {
      if (
        armedSlotRef.current !== null &&
        (armedKeyCodeRef.current !== null
          ? event.code === armedKeyCodeRef.current
          : armedSlotRef.current === slotIndexFromDigit(event.key))
      ) {
        // Inside an active gesture a PLAIN digit release keeps the arm
        // (release-order independence — the creation still fires on
        // pointer-up) but is REMEMBERED: once the pointer comes back up
        // without a creation, the arm dies with the gesture. A MODIFIED
        // release (Shift+digit keyup spells another key) ends the hold even
        // mid-gesture: the reader deliberately let go of the number, so
        // neither this nor the next gesture creates.
        if (
          pointerDownRef.current &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          armedKeyReleasedRef.current = true;
          return;
        }
        // Field-feedback round — a plain release OUTSIDE a gesture is a TAP,
        // and a tap commits: when the toolbar is showing a valid selection
        // (however it was made — pointer or keyboard) and the arm wasn't
        // Escape-cancelled, the tap creates with the armed slot through the
        // ONE creation path. A hold never reaches here with a live toolbar
        // (its pointerdown dismissed it), so the sweep gesture is untouched;
        // a modified release or a hint toolbar disarms without committing —
        // a tap never sticks around to retarget a later selection.
        const armedTap = armedSlotRef.current;
        const modifiedRelease = event.shiftKey || event.ctrlKey || event.metaKey || event.altKey;
        const canCommitTap =
          !modifiedRelease && !holdCancelledRef.current && isToolbarRectActive() && isCaptureOk();
        disarmHold(); // consumed either way — the digit is physically up
        if (canCommitTap) {
          commitSlotRef.current?.(armedTap);
        } else if (!modifiedRelease && !holdCancelledRef.current && nothingSelectedRef.current()) {
          // Issue #211 — a tap with NOTHING selected is a slot tap on Block
          // stepping's current block (a no-op when stepping is off).
          const slot = slotAtRef.current(armedTap);
          if (!applySlotToBlockRef.current(slot, armedTap)) {
            runBlockCreationRef.current(false, slotPreset(slot));
          }
        }
      }
    };
    const onWindowBlur = () => {
      disarmHold();
      pointerDownRef.current = false;
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [article, articleEl, disarmHold, isCaptureOk, isToolbarRectActive]);

  // Issue #197/#220 — the pointer gesture boundary. Down: open the gesture
  // (re-arming after a cancel; a slot armed before the press paints the
  // sweep as soon as it forms) and invalidate pending saves. Up: publish
  // the release's selection (the drag was suppressed) and fire the armed
  // creation through the ONE creation path — regardless of digit/pointer
  // release order. Cancel: keep the press tracker honest.
  useEffect(() => {
    if (!article || !articleEl) return;
    const onPointerDown = (event: PointerEvent) => {
      pointerDownRef.current = true;
      // A new pointer gesture is the only way to re-arm after Escape.
      holdCancelledRef.current = false;
      if (!(event.target instanceof Element) || !event.target.closest(".selection-toolbar")) {
        generationRef.current += 1;
        // Tap-vs-hold (field-feedback round): a fresh press dismisses a
        // mounted toolbar — old chrome never survives into a new gesture, so
        // a digit pressed during the next sweep can only ever ARM; the
        // keyup tap-commit can never fire on the previous selection. It also
        // lifts an in-flight armed save's publish suppression: the new
        // gesture invalidated that save (generation above) and owns the
        // surface now.
        clearToolbarState();
        armedSaveInFlightRef.current = false;
        savePublishPendingRef.current = false;
      }
      // A slot armed before the press (digit-first) paints from the first
      // selected pixel.
      const armed = armedSlotRef.current;
      if (armed !== null) setPaintSlot(armed);
    };
    const onPointerUp = (event: PointerEvent) => {
      pointerDownRef.current = false;
      // The pointer came up — the sweep paint is over either way (creation,
      // cancellation, or plain selection).
      setPaintSlot(null);
      if (event.button !== 0) return;
      // Issue #220 — publish the release's selection state. The drag's
      // selectionchanges were suppressed, so THIS is the toolbar's mount
      // moment for a plain selection (and the hint's for an invalid one).
      // Field-feedback flash fix: an armed, uncancelled release is about to
      // attempt its creation — publishing first used to mount the toolbar
      // for exactly the duration of one save (the reported "flashes then
      // disappears"), so the publish is SKIPPED and the creation path owns
      // the state transition. Every bail below publishes explicitly, so
      // refusal hints still surface.
      const armedAttempt = armedSlotRef.current;
      if (armedAttempt !== null && !holdCancelledRef.current) {
        armedSaveInFlightRef.current = true;
      } else {
        syncToolbarFromSelection();
      }
      // Issue #220 — the armed creation fires on release regardless of
      // digit/pointer release order; a cancelled gesture never does. When
      // the gesture ends WITHOUT a creation and the armed digit is already
      // physically up, the arm dies with it — a stale arm must never
      // retarget a later, unrelated plain drag. (A still-held digit keeps
      // its arm: a fresh gesture from the same hold is new intent — the
      // re-arm-after-cancel contract — and a failed capture leaves the arm
      // alive for an immediate retry while the reader keeps the digit down.)
      // A successful creation consumes the arm explicitly.
      if (holdCancelledRef.current) {
        if (armedKeyReleasedRef.current) disarmHold();
        return;
      }
      const armed = armedAttempt;
      if (armed === null) return;
      const bailWithoutCreation = () => {
        // The suppressed publish happens here instead: the state the release
        // would have mounted (usually the refusal hint) still surfaces.
        armedSaveInFlightRef.current = false;
        syncToolbarFromSelection();
        if (armedKeyReleasedRef.current) disarmHold();
      };
      const root = readingRootRef.current;
      const api = highlightApiRef.current;
      const selection = window.getSelection();
      if (
        !root ||
        !api ||
        !selection ||
        selection.isCollapsed ||
        !selection.rangeCount ||
        !(event.target instanceof Node) ||
        !root.contains(event.target)
      ) {
        bailWithoutCreation();
        return;
      }
      const range = selection.getRangeAt(0);
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
        bailWithoutCreation();
        return;
      }
      // The canonical capture boundary re-validates BEFORE persisting (the
      // pre-#220 order): an invalid selection never reaches the creation —
      // the publish above already mounted the matching hint.
      if (!api.captureCurrentSelection(root).ok) {
        bailWithoutCreation();
        return;
      }
      const preset = slotPreset(slotAt(armed));
      // Copy boundaries before awaiting: DOM Range objects remain live.
      const { startContainer, startOffset, endContainer, endOffset } = range;
      const generation = generationRef.current;
      pendingSavesRef.current += 1;
      void (async () => {
        try {
          const result = await api.createHighlightFromSelection(root, preset, true, armGrace);
          // Before the checks below: a newer gesture or selection leaves the
          // grace alone, so its window must start either way.
          if (result.ok) startGraceWindow(result.highlightId);
          if (!result.ok || generation !== generationRef.current) {
            // A failed armed save (the pre-save capture re-validation raced
            // a DOM change): re-publish the live selection state unless a
            // newer gesture already owns the surface — the skipped publish
            // must not leave the reader toolbar-less after a refusal.
            if (generation === generationRef.current) syncToolbarFromSelection();
            return;
          }
          // Do not clear a newer selection made while persistence was pending.
          const current = window.getSelection();
          if (current?.rangeCount && !current.isCollapsed) {
            const currentRange = current.getRangeAt(0);
            if (
              currentRange.startContainer !== startContainer ||
              currentRange.startOffset !== startOffset ||
              currentRange.endContainer !== endContainer ||
              currentRange.endOffset !== endOffset
            ) {
              // Rendering marks replaces the selected text nodes and can
              // retarget the browser's live Range to block boundaries. That
              // is our render, not a newer gesture. Real pointer/keyboard
              // gestures invalidate the generation above; unchanged DOM
              // endpoints still let us detect newer selections during saving.
              if (startContainer.isConnected && endContainer.isConnected) return;
            }
            current.removeAllRanges();
          }
          clearToolbarState();
          disarmHold();
          setCurrentHighlight(result.highlightId); // issue #261
        } finally {
          pendingSavesRef.current -= 1;
          armedSaveInFlightRef.current = false;
          // Settlement: if a publish arrived mid-save (a newer selection, or
          // the save's own mark render), re-publish now that the outcome is
          // known — a successful creation collapses the selection so the
          // re-publish is a calm no-op clear; a superseded save's newer
          // selection finally gets its toolbar. Never on a newer gesture.
          if (savePublishPendingRef.current) {
            savePublishPendingRef.current = false;
            if (generation === generationRef.current) syncToolbarFromSelection();
          }
        }
      })();
    };
    // Issue #197 — an OS-cancelled drag never delivers the pointerup; keep
    // the press tracker (and the sweep paint) from sticking.
    const onPointerCancel = () => {
      pointerDownRef.current = false;
      setPaintSlot(null);
      if (armedKeyReleasedRef.current) disarmHold();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerCancel);
    return () => {
      generationRef.current += 1;
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerCancel);
    };
    // Slots ride the settings' slot configuration (#195, #197) — a slot
    // edit must reach the next pointer creation, never a stale payload for
    // the armed creation. syncToolbarFromSelection is stable per refs.
  }, [
    article,
    articleEl,
    readingRootRef,
    highlightApiRef,
    clearToolbarState,
    slotAt,
    syncToolbarFromSelection,
    disarmHold,
    armGrace,
    startGraceWindow,
    setPaintSlot,
    setCurrentHighlight,
  ]);

  // UI-SPEC §Interaction 24: selectionchange tracking for the toolbar.
  // rAF-throttled (coalesce — one update per frame) so rapid selection
  // shaping doesn't thrash React state. Issue #220: SUPPRESSED while the
  // pointer is down — the toolbar mounts on pointer-up only (the pointer-up
  // handler publishes then); keyboard/AT selections show it immediately.
  useEffect(() => {
    if (!article || !articleEl) return;
    let rafId: number | null = null;
    const onSelectChange = () => {
      if (rafId !== null) return; // coalesce — one rAF per frame
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (pointerDownRef.current) return; // mid-drag suppression (#220)
        syncToolbarFromSelection();
      });
    };
    document.addEventListener("selectionchange", onSelectChange, {
      passive: true,
    });
    return () => {
      document.removeEventListener("selectionchange", onSelectChange);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [article, articleEl, syncToolbarFromSelection]);

  return {
    view,
    slots,
    handleHighlight,
    handleActivateSlot,
    retireGraceFor,
    handleHighlightAndNote,
    createWithNewSlot,
    dismissFromFocusExit,
    setCurrentHighlight,
    endCurrentHighlight,
  };
}
