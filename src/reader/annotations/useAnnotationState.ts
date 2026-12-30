// src/reader/annotations/useAnnotationState.ts
// Phase 5 Plan 05-02 — annotation state seam (ANNO-01/05/06, STATE-03).
//
// Owns the resolved-highlight state for one article: eager batch-resolve on
// open (loadHighlights → resolveQuoteSelector → ResolvedHighlight[]), create
// (capture→derive→save→prepend), delete (cascade-delete transaction), and a
// note-update STUB (Plan 05-03 fills the debounced save).
//
// Mirrors two codebase disciplines:
//   - SettingsContext.tsx / useScrollSave.ts: the cancelled-flag load pattern
//     (a slow load cannot overwrite a fast in-flight create) + debounced save
//     + dual-event flush + classifyStorageError routing.
//   - The Plan 05-01 anchor engine: captureSelection → TextPositionSelector,
//     deriveQuoteSelector → TextQuoteSelector, resolveQuoteSelector tri-state,
//     rangesOverlap disjoint check, saveHighlight/deleteHighlight persistence.
//
// REUSE-DO-NOT-FORK (D-05 contract): every offset round-trips through
// normalizeText.ts's D-05 substrate. We never fork normalization, never
// persist DOM Range/XPath/page-number/pixel anchors (STACK.md FORBIDS them).
//
// STATE-05 routing: persistence failures NEVER throw to the reader — they
// classify via classifyStorageError and route to the EXISTING StorageBanner
// via the onStorageError callback. Reading continues with in-memory state
// (D2-13 — fixtures are bundled JSON; the article is always readable).
// Issue #177 exception: a FAILED NOTE WRITE additionally flips the
// noteSavePhase register to "error" (and re-arms the draft) so the open
// note editor can keep itself on screen with the honest-failure line + a
// Retry control — the same keep-open-and-retry contract the modal delete
// confirm has had since issue #174.
//
// Issue #178 — note-write recovery: every pending edit write-throughs a
// recovery draft to the noteDrafts store (keyed by the highlightId — the
// recovery scope is exactly the original highlight), so a tab closed
// mid-edit does not depend on the dual-event flush landing. A landed save
// clears the draft (identity-gated: a late older success never clears a
// newer draft); a failed save retains it (Retry keeps the net up); a
// confirmed highlight deletion cascade-deletes it inside the
// deleteHighlight transaction. restoreNoteDraft hands the draft back to the
// next editor open — or retires it as stale (an already landed clear, equal to the
// landed note, or older than a newer landed write) so recovery never
// resurrects retired writing and never attaches a draft to another
// highlight.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanonicalArticle } from "../../content/types";
import type {
  HighlightColor,
  HighlightRecord,
  NoteDraftRecord,
  NoteRecord,
} from "../../content/schema";
import { deriveQuoteSelector } from "../../content/normalizeText";
import { resolveStoredHighlight } from "../../annotations/storedHighlight";
import { isHiddenByCorrections } from "../../content/corrections/engine";
import type { TextPositionSelector } from "../../content/normalizeText";
import {
  loadHighlights,
  saveHighlight,
  deleteHighlight as deleteHighlightFromStore,
} from "../../persistence/highlightsStore";
import { loadNote, saveNote, deleteNote } from "../../persistence/notesStore";
// Issue #178 — the note-write recovery draft seam. The draft is the
// write-through mirror of the in-memory pending note edit: persisted on
// every edit, cleared on a landed save, retained across failed saves, and
// restored (or retired as stale) on the next open — so an interrupted tab
// never depends on the browser unload event for recovery.
import { loadNoteDraft, saveNoteDraft, deleteNoteDraft } from "../../persistence/noteDraftsStore";
// Issue #177 — the ONE "does this commentary carry written content?"
// predicate. The note-save policy (persistence + the optimistic draft) uses
// it so empty AND whitespace-only commentary are consistently "no note".
import { hasNoteContent } from "../../annotations/noteText";
// Issue #116 — the ONE tag-write seam (mirrors TagEntry's setArticleTags
// write-through; already in the reader graph via src/reader/TagEntry.tsx).
import { setHighlightTags } from "../../ingestion/library/tagsStore";
// Issue #118 — the named-color write seam (the setHighlightTags twin, minus
// the casing routing: the color vocabulary is the closed schema enum).
import { setHighlightColor } from "../../persistence/highlightsStore";
// Issue #195 — the ONE slot→creation-payload vocabulary: a created record
// carries the chosen slot's color + normalized tags (ordinary routes pass
// the explicit default slot; a slot activation passes that slot). The
// additive apply-to-existing union lives here too — ONE seam, ONE write
// order, ONE compensating rollback.
import { activeCustomColor, applySlotWrites, swapSlotTags } from "../../annotations/highlightSlots";
import type { HighlightSlotPreset } from "../../annotations/highlightSlots";
import type { HighlightSlot } from "../../content/schema";
import { normalizeTags } from "../../ingestion/library/tagText";
import { classifyStorageError } from "../../persistence/errors";
import { textStamp } from "../../content/sameText";
// Issue #258 — Highlight adjusting: the same highlight over a new passage.
import { reextentRecord } from "../../annotations/adjust";

/** D5-02 tri-state — drives Plan 05-04 ambiguous/orphan surfacing. */
export type HighlightStatus = "confident" | "ambiguous" | "orphan";

/**
 * Issue #177 — the note editor's save-state register (see
 * UseAnnotationStateResult.noteSavePhase). "error" keeps the editor open
 * with the honest-failure line + Retry; "saved" always reflects a write
 * that landed.
 */
export type NoteSavePhase = "idle" | "pending" | "saving" | "saved" | "error";

/**
 * Issue #177 — a note edit awaiting persistence: the owning highlight's id
 * plus the draft text. The ONE draft shape that travels through the
 * debounce slot (pendingNoteRef), the in-flight map, and every flush seam —
 * the {id, text} pairing is the cross-highlight guard's substance (a retry
 * re-attempts THIS pairing or nothing). Issue #178: the same shape is what
 * restoreNoteDraft resolves with when a persisted recovery draft (keyed by
 * the same id — never another highlight's) is handed back to a fresh
 * editor session.
 */
export interface NoteDraft {
  id: string;
  text: string;
}

interface PendingNoteEdit extends NoteDraft {
  /** Edit time, preserved while the write waits in the save queue. */
  updatedAt: string;
}

/**
 * Issue #178 — the staleness key between a recovery draft and a landed
 * note: `landedWriteIsNewer(noteUpdatedAt, draftUpdatedAt)` is true when a
 * landed write happened AFTER the draft was written (recovery must then
 * retire the draft rather than resurrect older writing). Both sides are
 * Zod-parsed `z.string().datetime()` values; parsing also handles imported
 * timestamps whose fractional-second precision differs from toISOString.
 */
function landedWriteIsNewer(noteUpdatedAt: string, draftUpdatedAt: string): boolean {
  return Date.parse(noteUpdatedAt) > Date.parse(draftUpdatedAt);
}

/**
 * A highlight resolved against the current revision's normalized text.
 * - status drives the renderer (D5-04) + drawer flagging (Plan 05-04).
 * - resolvedPosition is the re-anchored position (confident) or the stored
 *   hint (ambiguous/orphan — best-effort vicinity rendering, never silent
 *   re-attach per ANNO-07).
 * - note is the attached NoteRecord (null for a bare highlight).
 */
export interface ResolvedHighlight {
  record: HighlightRecord;
  status: HighlightStatus;
  resolvedPosition: TextPositionSelector | null;
  note: NoteRecord | null;
  /** The skipped sections as the adjusting handles have them now, in article
   *  offsets. Read through
   *  skips.ts `resolvedSkips`. */
  liveSkips?: readonly TextPositionSelector[];
}

export type AnnotationStorageState = "ok" | "unavailable" | "corrupt" | "unupgradeable";

export interface UseAnnotationStateCallbacks {
  /**
   * Polite announce for consequential annotation events (D5-12, A11Y-08).
   * The caller (ArticleView) routes this to its `.status` live region.
   * Concise copy: "Highlight saved. Press Escape to undo." (issue #220 —
   * one announcement per creation, naming the grace) / "Highlight deleted."
   */
  onStatusAnnounce?: (message: string) => void;
  /** The reader's slots: applying one takes the old slot's tags away. */
  highlightSlots?: readonly HighlightSlot[];
  /**
   * Storage-error classification callback (STATE-05). The caller routes the
   * reason to the EXISTING StorageBanner — no new surface. Reading continues
   * with in-memory state (D2-13).
   */
  onStorageError?: (reason: AnnotationStorageState) => void;
  /**
   * Issue #195/#220 — edit notification for the undo-grace register: fired
   * synchronously when an edit method targets a highlight (note, tags,
   * color, or deletion). The selection toolbar retires the creation's undo
   * GRACE for that highlight — a stale grace must never discard writing or
   * tags the reader added after the creation gesture.
   */
  onHighlightEdited?: (id: string) => void;
}

export interface UseAnnotationStateResult {
  highlights: ResolvedHighlight[];
  /**
   * Create a highlight from an already-captured D-05 position. Derives the
   * TextQuoteSelector (D5-03 dual-selector persistence), persists via
   * saveHighlight, and optimistically prepends to in-memory state.
   * Issue #195: `preset` carries the creating slot's color + tags — ordinary
   * routes pass the explicit default slot, a slot activation passes that
   * slot. Omitted → the bare colorless-default creation the pre-#195 routes
   * wrote (empty tags). Returns the new highlight id (or null on failure).
   */
  createHighlight: (
    position: TextPositionSelector,
    preset?: HighlightSlotPreset,
    /** Issue #198 — false for a creation that gets no undo grace (the
     * toolbar's New slot): the announcement then does not offer Escape. */
    undoable?: boolean,
    /** Issue #309 — called with the new id as the highlight is shown, before
     * its save finishes. The undo grace starts here, not at the save. */
    onShown?: (id: string) => void,
  ) => Promise<string | null>;
  /**
   * Delete a highlight + cascade-delete its note atomically (D5-12). The
   * deleteHighlight store seam owns the Dexie transaction (Pitfall 10).
   *
   * Failure contract (issue #174 — a failed deletion must report without
   * silently losing content): the optimistic in-memory removal ROLLS BACK
   * (the mark + drawer entry re-match the persisted row), the error is
   * classified and routed to onStorageError (StorageBanner), and the error
   * RETHROWS so a modal host (NotePopover) can keep itself open with its
   * inline honest-failure line — the banner alone sits behind the dialog
   * backdrop while the reader is mid-delete. Fire-and-forget callers
   * (SelectionToolbar undo) must attach a no-op catch.
   */
  deleteHighlight: (id: string) => Promise<void>;
  /**
   * Update the note attached to a highlight. The in-memory state updates
   * optimistically; the persistence write is DEBOUNCED (~800ms, mirroring
   * SettingsContext D2-03) so rapid typing doesn't hammer IndexedDB. Empty
   * OR whitespace-only text = no NoteRecord (issue #177 — the shared
   * hasNoteContent semantics; the flush deletes the persisted row).
   */
  updateNote: (id: string, text: string) => void;
  /**
   * Flush any pending debounced note write immediately (D2-03), without
   * waiting for the outcome (fire-and-forget). The safety net for paths
   * that cannot await: the dual-event flush (visibilitychange-hidden +
   * pagehide) and the NotePopover close listener.
   */
  flushNoteSave: () => void;
  /**
   * Issue #177 — the ONE awaitable note-save seam ("waits for successful
   * saving"). Resolves every unresolved write for `id`: an in-flight commit
   * is awaited; a pending debounced draft is flushed immediately; on failure
   * the pending draft is RE-ARMED so a retry re-attempts the same write.
   *
   * The guard contract: a draft keyed to a DIFFERENT highlight is never
   * written by this call (retries cannot save a draft to another highlight —
   * the method returns true: THIS highlight has nothing unresolved). Only
   * one note editor exists at a time, so the guard is defensive, but it
   * makes cross-highlight writes impossible by construction.
   *
   * Resolves false when the write failed (the editor host then stays open
   * with the honest-failure line + Retry); true when every write for `id`
   * landed (or there was nothing to save). NotePopover's Done / Escape /
   * outside-click dismissal and its Retry await this seam — the editor only
   * closes on true.
   */
  ensureNoteSaved: (id: string) => Promise<boolean>;
  /**
   * Issue #178 — restore the persisted recovery draft for `id`, if one is
   * waiting. Resolves the draft ({id, text} keyed to exactly the requested
   * highlight — never another one) for the editor host to apply via
   * updateNote (seeding the textarea + marking the session "Recovered
   * draft"); resolves null when there is nothing to recover. A resolvable
   * draft becomes the pending note edit through the normal updateNote path
   * (the debounced save re-arms, so a recovered draft lands on Done or the
   * next debounce-fire).
   *
   * Stale-draft retirement (resolves null AND deletes the row): the draft
   * is a pending clear and no landed note remains; its text already equals
   * the landed note (the interrupted
   * save actually completed — nothing to recover, and never a re-attach of
   * what persisted); a NEWER landed note write exists (draft.updatedAt
   * older than note.updatedAt — e.g. the note was edited and saved from the
   * cross-library review panel meanwhile; recovery must not resurrect
   * older writing over newer); or the row is keyed to another highlight
   * (defence in depth — the keyed read makes this unreachable). The landed
   * note's freshness always reads the store: optimistic state is not a
   * successful save. Retirement checks the inspected draft version atomically.
   * Storage failures degrade to null — recovery is a
   * best-effort net and never blocks opening the editor.
   */
  restoreNoteDraft: (id: string) => Promise<NoteDraft | null>;
  /**
   * Issue #177 — the note editor's save-state register, driven by the
   * writes this hook owns: "idle" (nothing attempted), "pending" (a
   * debounced draft is scheduled), "saving" (a write is in flight),
   * "saved" (the latest write landed), "error" (the latest write failed —
   * the editor shows the honest-failure line + Retry). One register for the
   * whole hook: only one note editor can be open at a time.
   */
  noteSavePhase: NoteSavePhase;
  /** Reset the save-state register to "idle" (the fresh-editor-open reset). */
  resetNoteSaveState: () => void;
  /**
   * Replace the tag array on a highlight (issue #116). The in-memory record
   * updates optimistically; the persistence write is commit-per-change (tag
   * picks are discrete events — the TagEntry discipline, no debounce) and
   * runs through the ONE tagsStore seam so the existing library vocabulary's
   * stored casing wins (the routed casings are mirrored back into the
   * record once the write lands). Never touches article or book rows. The
   * attached note needs no update — it shares the highlight's tags by
   * construction.
   *
   * Failure contract (STATE-05 + the host's local surface): the optimistic
   * edit ROLLS BACK to the persisted value, the error is classified and
   * routed to onStorageError (StorageBanner) AND rethrown so the TagEntry
   * host's StatusRegion can show its inline "Couldn't save tag." copy
   * inside the modal popover — the banner alone would sit behind the dialog
   * backdrop while the reader is mid-edit.
   */
  updateHighlightTags: (id: string, tags: string[]) => Promise<void>;
  /**
   * Set the named color on a highlight (issue #118). In-memory state updates
   * optimistically; the persistence write is commit-per-change (a color pick
   * is a discrete event — the TagEntry discipline, no debounce) through the
   * ONE highlightsStore seam. Color never gates editability or anchoring —
   * it stays settable on ambiguous/orphaned highlights exactly like tags.
   *
   * Failure contract (the shared commitHighlightEdit contract): the
   * optimistic color ROLLS BACK to the persisted value (the mark + the
   * picker's checked radio re-match the row the disk kept), the error is
   * classified and routed to onStorageError (StorageBanner) AND rethrown so
   * the picker host's StatusRegion can show its inline "Couldn't save
   * color." copy inside the modal popover.
   */
  updateHighlightColor: (id: string, color: HighlightColor, customColor?: string) => Promise<void>;
  /**
   * Issue #195 — the ONE slot-application seam for an EXISTING highlight:
   * the slot's color replaces the record's color, the old slot's tags leave
   * when the highlight clearly carried one, and the slot's tags join the rest
   * (swapSlotTags). The slot tap on a highlighted block, the
   * selection toolbar's saved-state apply and the annotation panel's
   * "Apply slot" route through here, so the write order (tags, then color)
   * and the failure contract live in exactly one place: each write rolls
   * its own field back on failure; a color failure after landed tags
   * triggers a best-effort compensating tag restore unless a newer tag edit
   * has superseded it. A failed compensation may leave the added slot tags.
   * Failures are classified + routed to StorageBanner AND
   * rethrown for the host's inline status.
   */
  applyHighlightSlot: (id: string, slot: HighlightSlot) => Promise<void>;
  /**
   * Issue #258 — Highlight adjusting's Done: move a highlight to a new
   * passage. The SAME record is rewritten (id, note, tags, color, custom
   * color, createdAt kept; only the selectors and their text stamp change —
   * reextentRecord), so export and every reader of the row see an ordinary
   * highlight edit. The caller has already applied the adjusting rules
   * (src/annotations/adjust.ts). The shared commitHighlightEdit contract:
   * optimistic in memory, rolled back to the prior passage on a failed
   * write, routed to StorageBanner and rethrown.
   */
  adjustHighlight: (
    id: string,
    position: TextPositionSelector,
    skips?: readonly TextPositionSelector[],
  ) => Promise<void>;
  storageState: AnnotationStorageState;
}

/**
 * Eager batch-resolve highlights on article open + provide CRUD.
 *
 * RESEARCH.md Open Question #1: eager batch-resolve is recommended —
 * resolveQuoteSelector is a pure function; same-revision path is sub-ms.
 * Ambiguous/orphan states are genuinely reachable cross-revision (D5-01).
 */
export function useAnnotationState(
  article: CanonicalArticle,
  callbacks: UseAnnotationStateCallbacks,
): UseAnnotationStateResult {
  const [highlights, setHighlights] = useState<ResolvedHighlight[]>([]);
  const [storageState, setStorageState] = useState<AnnotationStorageState>("ok");

  // Ref mirror of the committed state so a commit can capture the pre-edit
  // field value for its failure rollback (no impure reads inside setState
  // updaters).
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;

  // Only the latest edit per {field, highlight} may mirror or roll back —
  // a superseded in-flight write must not clobber a newer pick.
  const latestRecordEdits = useRef(new Map<string, symbol>());
  // Retain the last tag edit identity after it settles. Slot compensation
  // must not overwrite a newer tag edit, including one already persisted.
  const latestTagEdits = useRef(new Map<string, symbol>());
  // Issue #309 — new highlights whose first save is still running. Deleting
  // one takes it out, so the finished save doesn't announce it as saved.
  const firstSaves = useRef(new Set<string>());

  // Ref-stable callbacks so the load effect doesn't re-run on callback identity
  // drift (mirrors SettingsContext.tsx L67-68 pendingRef pattern).
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  // ── Debounced note save (D2-03 pattern, mirrors SettingsContext L113-165) ──
  // pendingNoteRef stashes the {id, text} of the in-flight note edit so the
  // dual-event flush + the dismissal flush can persist the latest value without
  // waiting for the debounce window. Only ONE note can be edited at a time
  // (only one popover is open), so a single pendingRef is sufficient.
  //
  // Issue #177 — the save-state register + the in-flight map:
  //   - noteSavePhase drives the editor's saved/error surface (a failed write
  //     keeps the editor open with the honest-failure line + Retry).
  //   - inFlightNoteSaves tracks the promise of each running commit so
  //     ensureNoteSaved can AWAIT an in-flight write instead of racing it
  //     (a dismissal during a debounce-fire waits for the write; a failed
  //     write is observed, never silently dropped).
  const NOTE_SAVE_DEBOUNCE_MS = 800;
  const noteSaveTimer = useRef<number | null>(null);
  const pendingNoteRef = useRef<PendingNoteEdit | null>(null);
  // Identity distinguishes the latest edit from older queued/running writes.
  const latestNoteDrafts = useRef(new Map<string, PendingNoteEdit>());
  // Each entry tracks the queue's tail, including every earlier write.
  // The latest failed draft is re-armed before this promise settles.
  const inFlightNoteSaves = useRef(new Map<string, { text: string; write: Promise<boolean> }>());
  const [noteSavePhase, setNoteSavePhase] = useState<NoteSavePhase>("idle");

  // Eager batch-resolve on article open (cancelled-flag pattern — mirrors
  // SettingsContext.tsx L81-105 + ArticleView.tsx L455-484 load effects). A
  // slow loadHighlights cannot overwrite a fast in-flight create: if the
  // article swaps before the load resolves, `cancelled` gates the setState.
  useEffect(() => {
    let cancelled = false;
    latestTagEdits.current.clear();
    setHighlights([]); // reset on article change
    setStorageState("ok");
    loadHighlights(article.id)
      .then(async (result) => {
        if (cancelled) return;
        if (!result.ok) {
          setStorageState(result.reason);
          callbacksRef.current.onStorageError?.(result.reason);
          return;
        }
        // Eager batch-resolve each record (D5-02 tri-state).
        const resolved: ResolvedHighlight[] = [];
        for (const record of result.highlights) {
          // Spec #68 — never re-attached by the loose fallback across a
          // corrected block boundary (src/annotations/storedHighlight.ts).
          const resolution = resolveStoredHighlight(article, record);
          let status: HighlightStatus;
          let resolvedPosition: TextPositionSelector | null;
          if (resolution === "ambiguous") {
            status = "ambiguous";
            // Best-effort vicinity at the stored hint (D5-04).
            resolvedPosition = record.position;
          } else if (resolution === "orphan") {
            // Spec #68 / #72 — a highlight inside a hidden block is hidden
            // while the block is hidden (never "couldn't relocate"): not
            // shown anywhere in the reader; it matches again on unhide.
            if (isHiddenByCorrections(article, record.quote)) continue;
            status = "orphan";
            resolvedPosition = record.position;
          } else {
            status = "confident";
            resolvedPosition = resolution;
          }
          // Load the attached note (1:1 via highlightId). A note load failure
          // is non-critical — treat as "no note" so the highlight still renders.
          let note: NoteRecord | null = null;
          try {
            note = await loadNote(record.id);
          } catch {
            // Fall through with note = null.
          }
          resolved.push({ record, status, resolvedPosition, note });
        }
        if (!cancelled) {
          setHighlights(resolved);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        // loadHighlights never throws (it classifies internally), but defend
        // against any unexpected path — reading continues with no highlights.
        const reason = classifyStorageError(e);
        setStorageState(reason);
        callbacksRef.current.onStorageError?.(reason);
      });
    return () => {
      cancelled = true;
    };
  }, [article]);

  const createHighlight = useCallback(
    async (
      position: TextPositionSelector,
      preset?: HighlightSlotPreset,
      undoable = true,
      onShown?: (id: string) => void,
    ): Promise<string | null> => {
      // crypto.randomUUID() per RESEARCH.md Open Question #2 (no collision
      // with fn-N footnote ids which match /^fn-\d+$/).
      const id = crypto.randomUUID();
      // D5-03 dual-selector persistence: position is the O(1) primary anchor;
      // quote is the recovery substrate for cross-revision re-anchoring.
      const quote = deriveQuoteSelector(article, position);
      const record: HighlightRecord = {
        schemaVersion: 1,
        id,
        articleId: article.id,
        ...textStamp(article),
        position,
        quote,
        createdAt: new Date().toISOString(),
        // Issue #116 — new records carry the field (empty) so a row is
        // byte-stable across export → import: the exporter's Zod self-check
        // hydrates the additive field to [] on every parsed record, and the
        // re-imported row must deep-equal the local one (the portability
        // spine's raw-row equality check). Consumers still read `tags ?? []`
        // for pre-#116 rows, which omit the key.
        // Issue #195 — creation copies the chosen slot's tags (normalized —
        // the ONE normalizeTags seam; slotPreset normalizes already, this
        // second pass keeps the invariant local to the record builder).
        tags: preset ? normalizeTags(preset.tags) : [],
        // Issue #118 — new records carry the DEFAULT color explicitly so a
        // row is byte-stable across export → import (the same discipline as
        // tags above: the exporter's Zod self-check hydrates the additive
        // field on every parsed record). Consumers read `color ?? "default"`
        // for pre-#118 rows, which omit the key.
        // Issue #195 — the color is the creating slot's choice (the explicit
        // default slot for ordinary routes; the activated slot otherwise).
        // Issue #196 — a custom slot's color snapshots onto the record as
        // the customColor field beside the named fallback: the snapshot is
        // independent of the mutable slot from creation onward (later slot
        // edits never recolor historical annotations). Absent stays ABSENT
        // (never undefined-valued) so the JSON round-trip is byte-stable.
        color: preset?.color ?? "default",
        ...(preset?.customColor !== undefined ? { customColor: preset.customColor } : {}),
      };
      // Optimistic prepend — same-revision capture is always "confident".
      const resolved: ResolvedHighlight = {
        record,
        status: "confident",
        resolvedPosition: position,
        note: null,
      };
      setHighlights((prev) => [resolved, ...prev]);
      firstSaves.current.add(id);
      onShown?.(id);
      try {
        await saveHighlight(record);
        if (!firstSaves.current.has(id)) return id; // deleted meanwhile
        // Issue #220 — one polite announcement per creation, on EVERY path
        // (gesture, slot pill, H, N — all funnel through this ONE creation
        // seam). It names the undo grace; the toolbar itself auto-dismisses.
        // Issue #198 — a creation with no grace never promises one.
        callbacksRef.current.onStatusAnnounce?.(
          undoable ? "Highlight saved. Press Escape to undo." : "Highlight saved.",
        );
        return id;
      } catch (e) {
        // STATE-05: classify + route to StorageBanner. The in-memory highlight
        // stays (D2-13 — reading continues; the highlight will persist when
        // storage recovers or the reader re-creates it).
        const reason = classifyStorageError(e);
        setStorageState(reason);
        callbacksRef.current.onStorageError?.(reason);
        return id;
      } finally {
        firstSaves.current.delete(id);
      }
    },
    [article],
  );

  // Issue #174 — the deleteHighlight failure contract: a rejected write must
  // never leave the reader's content silently gone. The optimistic removal
  // captures the removed entry + its index first; on failure the entry is
  // RE-INSERTED at that index (the drawer order re-matches the persisted
  // rows), the error is classified + routed to StorageBanner (STATE-05), and
  // the error RETHROWS so the modal host (NotePopover) can keep itself open
  // with its inline failure line instead of closing as if the delete landed.
  const deleteHighlight = useCallback(async (id: string): Promise<void> => {
    // Issue #195/#220 — a deletion is an edit: the undo-grace register must
    // retire so Escape can never re-delete after an explicit delete.
    callbacksRef.current.onHighlightEdited?.(id);
    const previous = highlightsRef.current;
    const index = previous.findIndex((h) => h.record.id === id);
    const removed = index >= 0 ? previous[index] : undefined;
    // Still being saved (#309)? IndexedDB runs the queued writes in order, so
    // the save cannot bring the row back after the deletion below.
    firstSaves.current.delete(id);
    // Optimistic remove from in-memory state.
    setHighlights((prev) => prev.filter((h) => h.record.id !== id));
    try {
      await deleteHighlightFromStore(id);
      callbacksRef.current.onStatusAnnounce?.("Highlight deleted.");
    } catch (e) {
      if (removed !== undefined) {
        setHighlights((prev) => {
          // A rollback is only meaningful while the entry is still absent
          // (a superseding create may already have re-populated the list).
          if (prev.some((h) => h.record.id === id)) return prev;
          const next = prev.slice();
          next.splice(Math.min(index, next.length), 0, removed);
          return next;
        });
      }
      const reason = classifyStorageError(e);
      setStorageState(reason);
      callbacksRef.current.onStorageError?.(reason);
      throw e;
    }
  }, []);

  /**
   * Issue #178 — the ONE best-effort draft discard behind every cleanup
   * path (the landed save's identity-gated retire
   * and restore's version-checked stale retirement): a failed delete costs
   * nothing the
   * reader wrote — a leftover row is retired as stale at the next restore.
   */
  const retireNoteDraft = useCallback((id: string, expected?: NoteDraftRecord): void => {
    void deleteNoteDraft(id, expected).catch(() => {
      /* best-effort — a stale draft is discarded at the next restore */
    });
  }, []);

  /**
   * Issue #178 — the write-through recovery draft. Every pending edit
   * mirrors to the noteDrafts store IMMEDIATELY (no debounce — recovery
   * must not depend on the debounce firing or on the dual-event flush
   * landing before a tab dies). One row per highlight (the primary key is
   * the highlightId), so consecutive edits replace the row in place.
   *
   * Best-effort by contract: a failed draft write is swallowed (no
   * StorageBanner routing, no register flip) — the net must never disturb
   * the reading surface, and the note save itself still reports honestly
   * through the register when it fails. Whitespace remains a pending clear
   * until the note deletion lands,
   * so an interrupted or failed clear is recoverable too.
   */
  const persistNoteDraft = useCallback((id: string, text: string): void => {
    void saveNoteDraft({
      schemaVersion: 1,
      highlightId: id,
      text,
      updatedAt: latestNoteDrafts.current.get(id)!.updatedAt,
    }).catch(() => {
      /* best-effort — recovery is a net, never a surface */
    });
  }, []);

  // Debounced note save (D5-10, D2-03 pattern). The in-memory state updates
  // optimistically (so the <mark>.has-note modifier + drawer note text reflect
  // immediately); the persistence write is debounced ~800ms so rapid typing
  // doesn't hammer IndexedDB. Empty OR whitespace-only text = no NoteRecord
  // (the flush deletes the persisted row — issue #177, the shared
  // hasNoteContent semantics). Mirrors SettingsContext.tsx
  // scheduleSave/flushSave, swapping settingsStore.saveSettings →
  // notesStore.saveNote/deleteNote.
  //
  // Issue #177 — the write RESOLVES to a boolean (the honest-commit
  // discipline, ReviewNoteDialog's twin): the latest draft's success
  // announces "Note saved." and flips the register to "saved"; failure
  // routes to StorageBanner (STATE-05), and the latest draft's failure
  // flips the register to "error" so the open
  // editor keeps the draft on screen with the failure line + Retry. The
  // NoteRecord is built HERE from the ref mirror (never inside a setState
  // updater — an updater side-effect can be skipped on unmount, which
  // mattered once the [article]-swap cleanup flush below started relying
  // on this path), reusing the optimistic note's id so the row key is
  // stable across the draft → persisted round-trip.
  const commitNoteSave = useCallback(
    async (draft: PendingNoteEdit): Promise<boolean> => {
      const { id, text } = draft;
      if (latestNoteDrafts.current.get(id) === draft) setNoteSavePhase("saving");
      try {
        if (hasNoteContent(text)) {
          // Upsert: reuse the optimistic draft's note id if present (updateNote
          // minted it), else generate one.
          const existingId = highlightsRef.current.find((h) => h.record.id === id)?.note?.id;
          await saveNote({
            schemaVersion: 1,
            id: existingId ?? crypto.randomUUID(),
            highlightId: id,
            text,
            updatedAt: draft.updatedAt,
          });
        } else {
          // D5-10 empty/whitespace-only policy: no written content = no
          // NoteRecord. Delete the persisted row if one exists.
          await deleteNote(id);
        }
        if (latestNoteDrafts.current.get(id) === draft) {
          callbacksRef.current.onStatusAnnounce?.("Note saved.");
          setNoteSavePhase("saved");
          // Issue #178 — the landed write retires the recovery draft, gated
          // on the SAME latest-draft identity as the announce: a late
          // completion of an OLDER save must not clear a NEWER pending
          // draft (the newer draft's own success clears it when it lands).
          retireNoteDraft(id);
        }
        return true;
      } catch (e) {
        const reason = classifyStorageError(e);
        setStorageState(reason);
        callbacksRef.current.onStorageError?.(reason);
        if (latestNoteDrafts.current.get(id) === draft) setNoteSavePhase("error");
        return false;
      }
    },
    [retireNoteDraft],
  );

  /**
   * Issue #177 — start ONE note write for `pending` and track it in the
   * in-flight map (keyed by highlight id, carrying the exact payload). The
   * shared bookkeeping behind every write path: the debounce fire, the
   * fire-and-forget flush, and ensureNoteSaved's awaited step.
   *
   * On failure the failed payload is RE-ARMED as the pending draft (unless a
   * NEWER draft superseded it meanwhile) so the open editor's Retry can
   * re-attempt it — the ReviewNoteDialog committedRef re-arm discipline,
   * applied to the fire-and-forget paths too (a debounce-fire failure during
   * typing must leave the reader able to retry).
   */
  const startNoteWrite = useCallback(
    (pending: PendingNoteEdit): Promise<boolean> => {
      // All callers (including debounce and lifecycle flushes) join the same
      // per-highlight queue. A later edit cannot finish before an older write.
      const previous = inFlightNoteSaves.current.get(pending.id)?.write;
      const write = (async () => {
        if (previous) await previous;
        const ok = await commitNoteSave(pending);
        if (
          !ok &&
          latestNoteDrafts.current.get(pending.id) === pending &&
          pendingNoteRef.current === null
        ) {
          pendingNoteRef.current = pending;
        }
        return ok;
      })().finally(() => {
        // An older completion must not remove a newer queued write.
        if (inFlightNoteSaves.current.get(pending.id)?.write === write) {
          inFlightNoteSaves.current.delete(pending.id);
        }
      });
      inFlightNoteSaves.current.set(pending.id, { text: pending.text, write });
      return write;
    },
    [commitNoteSave],
  );

  const lastNoteEditTime = useRef(0);
  const scheduleNoteSave = useCallback(
    (id: string, text: string): void => {
      lastNoteEditTime.current = Math.max(Date.now(), lastNoteEditTime.current + 1);
      const draft: PendingNoteEdit = {
        id,
        text,
        updatedAt: new Date(lastNoteEditTime.current).toISOString(),
      };
      latestNoteDrafts.current.set(id, draft);
      pendingNoteRef.current = draft;
      setNoteSavePhase("pending");
      if (noteSaveTimer.current !== null) {
        window.clearTimeout(noteSaveTimer.current);
      }
      noteSaveTimer.current = window.setTimeout(() => {
        noteSaveTimer.current = null;
        const pending = pendingNoteRef.current;
        if (!pending) return;
        pendingNoteRef.current = null;
        startNoteWrite(pending);
      }, NOTE_SAVE_DEBOUNCE_MS);
    },
    [startNoteWrite],
  );

  /** Fire-and-forget flush of the pending note write (D2-03 — the dual-event
   *  flush + the editor's close-event safety net). Failure still surfaces
   *  through the register AND re-arms the draft: an open editor shows the
   *  error line + a working Retry. */
  const flushNoteSave = useCallback((): void => {
    if (noteSaveTimer.current !== null) {
      window.clearTimeout(noteSaveTimer.current);
      noteSaveTimer.current = null;
    }
    const pending = pendingNoteRef.current;
    if (!pending) return;
    pendingNoteRef.current = null;
    startNoteWrite(pending);
  }, [startNoteWrite]);

  /**
   * Issue #177 — the ONE awaitable note-save seam. Every dismissal path
   * (Done, Escape, outside click) and the Retry control await this; the
   * editor closes only on `true`. The loop settles the highlight's write
   * pipeline completely: an in-flight commit is awaited first (a dismissal
   * during a debounce-fire never races it), then a pending draft is flushed
   * — repeating while newer edits arrived mid-write so the LATEST text is
   * always what lands.
   *
   * Failure re-arms the failed payload as the pending draft (see
   * startNoteWrite) and resolves false; a NEWER draft typed during the
   * failing write supersedes the re-arm (the reader's latest words are what
   * a retry saves). The cross-highlight guard makes "a retry saved my draft
   * to the wrong highlight" impossible by construction: only drafts keyed
   * to `id` are ever written here.
   */
  const ensureNoteSaved = useCallback(
    async (id: string): Promise<boolean> => {
      for (;;) {
        const inFlight = inFlightNoteSaves.current.get(id);
        if (inFlight) {
          const ok = await inFlight.write;
          if (!ok) {
            // startNoteWrite re-armed the failed payload (unless a newer
            // draft superseded it) — either way the retry state is honest.
            return false;
          }
          continue;
        }
        const pending = pendingNoteRef.current;
        if (pending && pending.id !== id) {
          // Nothing unresolved for THIS highlight. Another highlight's live
          // draft is left COMPLETELY untouched — its debounce timer keeps
          // running, so its own flush still lands it (a foreign draft is
          // never cancelled, consumed, or written by this call).
          return true;
        }
        if (noteSaveTimer.current !== null) {
          window.clearTimeout(noteSaveTimer.current);
          noteSaveTimer.current = null;
        }
        if (!pending) {
          // Nothing unresolved for THIS highlight.
          return true;
        }
        pendingNoteRef.current = null;
        const ok = await startNoteWrite(pending);
        if (!ok) {
          // startNoteWrite re-armed the failed draft: the next Retry
          // re-attempts THE SAME {id, text} — never a different highlight's.
          return false;
        }
      }
    },
    [startNoteWrite],
  );

  const resetNoteSaveState = useCallback((): void => {
    setNoteSavePhase("idle");
  }, []);

  /**
   * Issue #178 — restore (or retire) the persisted recovery draft for `id`.
   * See the UseAnnotationStateResult doc for the full contract. Keyed reads
   * make cross-highlight attachment impossible by construction: a draft is
   * only ever loaded, applied, or deleted by ITS OWN highlight id. The
   * staleness gates resolve BEFORE any state changes, so a retired draft
   * can never resurrect retired writing over a newer landed note.
   */
  const restoreNoteDraft = useCallback(
    async (id: string): Promise<NoteDraft | null> => {
      let draft: NoteDraftRecord | null = null;
      try {
        draft = await loadNoteDraft(id);
      } catch {
        // Recovery is a best-effort net — a storage failure means no draft,
        // never a broken editor open.
        return null;
      }
      if (!draft) return null;
      if (draft.highlightId !== id) {
        // Defence in depth: a row whose highlightId FIELD disagrees with the
        // key it was read from is corrupt — it can never attach to THIS
        // highlight, so retire the row exactly where it was read (the keyed
        // read makes this branch unreachable in practice).
        retireNoteDraft(id, draft);
        return null;
      }
      const text = draft.text;
      // Only disk state is authoritative: the in-memory note includes edits
      // whose saves are still pending or failed.
      let resolvedNote: NoteRecord | null;
      try {
        resolvedNote = await loadNote(id);
      } catch {
        return null;
      }
      if (resolvedNote) {
        if (landedWriteIsNewer(resolvedNote.updatedAt, draft.updatedAt)) {
          // A NEWER landed write exists (e.g. the note was edited and saved
          // from the cross-library review panel meanwhile) — the draft is
          // stale; recovery must not resurrect older writing over newer.
          retireNoteDraft(id, draft);
          return null;
        }
        if (resolvedNote.text === text) {
          // The interrupted save actually landed (the tab died between the
          // note put and the draft cleanup) — a stale duplicate; discard it
          // silently. Never re-attach what already persisted.
          retireNoteDraft(id, draft);
          return null;
        }
      }
      if (!resolvedNote && !hasNoteContent(text)) {
        // The interrupted clear already landed.
        retireNoteDraft(id, draft);
        return null;
      }
      return { id, text };
    },
    [retireNoteDraft],
  );

  // Dual-event flush (Pitfall 4 — bfcache-safe, mirrors SettingsContext L154-165).
  // visibilitychange-hidden + pagehide guarantee the final pending value persists
  // even if the reader tabs away mid-debounce. The deprecated bfcache-breaking
  // session-end events are FORBIDDEN per Plan 05-02's useAnnotationState header.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushNoteSave();
    };
    const onPageHide = () => flushNoteSave();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flushNoteSave]);

  // Issue #177 — on article swap/unmount, FLUSH the pending note draft
  // instead of dropping it. The debounce's timer cannot fire after the
  // hook's state is gone (the original reason for this cleanup, mirrored
  // from SettingsContext L169-177) — but a merely-SCHEDULED save must not
  // be lost when the reader navigates (the useScrollSave.saveLocationNow
  // lesson: unmount cleanup cancels pending debounces). The flush is
  // fire-and-forget: the async write survives the unmount (it only touches
  // IndexedDB + refs), so a chapter swap or Back-to-library still lands the
  // draft. A FAILED flush at this boundary routes through the register +
  // StorageBanner; the retry surface is the recovery ticket's scope
  // (browser-level interruption), in-app paths keep the editor open.
  useEffect(() => {
    return () => {
      if (noteSaveTimer.current !== null) {
        window.clearTimeout(noteSaveTimer.current);
        noteSaveTimer.current = null;
      }
      const pending = pendingNoteRef.current;
      pendingNoteRef.current = null;
      if (pending) {
        // Teardown must join the queue too: an older running write cannot
        // overwrite this final draft. Recovery after unmount remains separate.
        void startNoteWrite(pending);
      }
    };
  }, [article, startNoteWrite]);

  const updateNote = useCallback(
    (id: string, text: string): void => {
      // Issue #195/#220 — a note write is an edit: retire the creation's undo grace
      // synchronously so a stale Undo can never discard written content.
      callbacksRef.current.onHighlightEdited?.(id);
      // Optimistic in-memory update so the <mark>.has-note modifier + drawer
      // note text reflect immediately (no debounce on the visible state).
      // Issue #177 — empty OR whitespace-only commentary is no note (the
      // ONE shared hasNoteContent predicate, consistent with the drawer /
      // controls / review gates).
      setHighlights((prev) =>
        prev.map((h) => {
          if (h.record.id !== id) return h;
          const note: NoteRecord | null = hasNoteContent(text)
            ? {
                schemaVersion: 1,
                id: h.note?.id ?? crypto.randomUUID(),
                highlightId: id,
                text,
                updatedAt: new Date().toISOString(),
              }
            : null;
          return { ...h, note };
        }),
      );
      // Schedule the debounced persistence write. Issue #178 — the
      // write-through recovery draft mirrors the edit immediately (no
      // debounce), so a tab closed mid-debounce still has its writing on
      // disk; the landed save's identity-gated cleanup retires the row.
      scheduleNoteSave(id, text);
      persistNoteDraft(id, text);
    },
    [scheduleNoteSave, persistNoteDraft],
  );

  /**
   * ONE commit-per-change record-edit contract (issues #116 tags + #118
   * color — previously two verbatim copies of this shape). An edit symbol
   * keyed `${field}:${id}` gates every post-write state touch so only the
   * latest edit per field wins. The optimistic field edit mirrors
   * immediately; then:
   *   - success + `mirror`: the seam's authoritative value mirrors back,
   *     gated on still-latest (tags: the routed stored casings);
   *   - failure (still-latest-gated): the optimistic edit ROLLS BACK to the
   *     captured pre-edit value so the record re-matches the persisted row —
   *     the visible mark + picker never keep a value the disk refused —
   *     then the error is classified + routed to StorageBanner (STATE-05)
   *     and RETHROWN so the host's inline StatusRegion fires inside the
   *     modal popover.
   */
  const commitHighlightEdit = useCallback(
    async <T>(args: {
      key: string;
      applyOptimistic: (prev: ResolvedHighlight[]) => ResolvedHighlight[];
      seam: () => Promise<T>;
      mirror?: (routed: T) => void;
      rollback: () => void;
    }): Promise<void> => {
      const edit = Symbol();
      latestRecordEdits.current.set(args.key, edit);
      setHighlights(args.applyOptimistic);
      try {
        const routed = await args.seam();
        if (args.mirror && latestRecordEdits.current.get(args.key) === edit) {
          args.mirror(routed);
        }
      } catch (e) {
        if (latestRecordEdits.current.get(args.key) === edit) {
          args.rollback();
        }
        const reason = classifyStorageError(e);
        setStorageState(reason);
        callbacksRef.current.onStorageError?.(reason);
        throw e;
      } finally {
        if (latestRecordEdits.current.get(args.key) === edit) {
          latestRecordEdits.current.delete(args.key);
        }
      }
    },
    [],
  );

  // Issue #116 — commit-per-change highlight-tag write (the TagEntry
  // discipline: optimistic mirror + fire-and-forget seam write) through the
  // shared contract above. See the interface doc for the failure contract.
  const updateHighlightTags = useCallback(
    async (id: string, tags: string[]): Promise<void> => {
      // Issue #195/#220 — a tag write is an edit: retire the creation's undo grace.
      callbacksRef.current.onHighlightEdited?.(id);
      latestTagEdits.current.set(id, Symbol());
      const previous = highlightsRef.current.find((h) => h.record.id === id)?.record.tags ?? [];
      await commitHighlightEdit({
        key: `tags:${id}`,
        applyOptimistic: (prev) =>
          prev.map((h) => (h.record.id === id ? { ...h, record: { ...h.record, tags } } : h)),
        // setHighlightTags normalizes + routes to the persisted casing
        // (tagsStore.ts) before touching the highlight row only; the routed
        // array mirrors the exact written casings back into the record.
        seam: () => setHighlightTags(id, tags),
        mirror: (routed) =>
          setHighlights((prev) =>
            prev.map((h) =>
              h.record.id === id ? { ...h, record: { ...h.record, tags: routed } } : h,
            ),
          ),
        rollback: () =>
          setHighlights((prev) =>
            prev.map((h) =>
              h.record.id === id ? { ...h, record: { ...h.record, tags: previous } } : h,
            ),
          ),
      });
    },
    [commitHighlightEdit],
  );

  // Issue #118 — commit-per-change highlight-color write through the shared
  // contract above (the updateHighlightTags twin). See the interface doc for
  // the failure contract — the rollback is what keeps the rendered mark + the
  // picker's checked radio matched to the persisted row after a failed write.
  // Issue #196 — the seam widens to the record's FULL color state: pass
  // `customColor` to snapshot a custom color onto the record (a slot
  // application), omit it to clear (a named pick — direct color editing
  // changes only color, never tags). The optimistic mirror + rollback track
  // BOTH fields so a failed write restores the exact prior state.
  const updateHighlightColor = useCallback(
    async (id: string, color: HighlightColor, customColor?: string): Promise<void> => {
      // Issue #195/#220 — a color write is an edit: retire the creation's undo grace.
      callbacksRef.current.onHighlightEdited?.(id);
      const previousRecord = highlightsRef.current.find((h) => h.record.id === id)?.record;
      const previousColor = previousRecord?.color ?? "default";
      const previousCustomColor = previousRecord?.customColor;
      await commitHighlightEdit({
        key: `color:${id}`,
        // Optimistic in-memory record update so the picker's selection + the
        // rendered <mark> modifier reflect immediately. The in-memory clear
        // is an undefined-valued key — every consumer checks `!== undefined`
        // and the export/manifest JSON drops it (verified: identical bytes
        // to the absent key).
        applyOptimistic: (prev) =>
          prev.map((h) =>
            h.record.id === id
              ? {
                  ...h,
                  record: {
                    ...h.record,
                    color,
                    customColor,
                  },
                }
              : h,
          ),
        seam: () => setHighlightColor(id, color, customColor),
        rollback: () =>
          setHighlights((prev) =>
            prev.map((h) =>
              h.record.id === id
                ? {
                    ...h,
                    record: {
                      ...h.record,
                      color: previousColor,
                      customColor: previousCustomColor,
                    },
                  }
                : h,
            ),
          ),
      });
    },
    [commitHighlightEdit],
  );

  // Issue #195 — the ONE slot-application seam (see the interface doc). The
  // write order + compensating rollback ride the ONE applySlotWrites helper
  // (shared with the review dialog's apply closure — issue #222); this
  // surface's newer-edit guard rides mayRestoreTags. The compensating
  // restore is best-effort: a failed restore still leaves the honest
  // "Couldn't apply slot." + StorageBanner surface, and the record's tags
  // field matches whatever the disk actually kept (each write's own rollback
  // contract). A later tag edit takes precedence over compensation.
  // Issue #196/#222 — applying a slot snapshots its ACTIVE customColor onto
  // the record when it carries one (and a named slot's application clears
  // any earlier custom snapshot — the slot IS the new color state, tags
  // untouched; a dormant hex never copies onto the record).
  const applyHighlightSlot = useCallback(
    async (id: string, slot: HighlightSlot): Promise<void> => {
      // The two writes each retire the creation's undo grace themselves.
      const record = highlightsRef.current.find((h) => h.record.id === id)?.record;
      const previousTags = record?.tags ?? [];
      let tagEdit = latestTagEdits.current.get(id);
      await applySlotWrites({
        existingTags: previousTags,
        nextTags: swapSlotTags(
          {
            tags: previousTags,
            color: record?.color ?? "default",
            customColor: record?.customColor,
          },
          slot,
          callbacksRef.current.highlightSlots ?? [],
        ),
        writeTags: (tags) => {
          const write = updateHighlightTags(id, tags);
          // Capture the edit-generation the moment the write STARTS (the
          // same semantics the pre-helper shape pinned) — a manual tag edit
          // landing DURING the write must win over compensation.
          tagEdit = latestTagEdits.current.get(id);
          return write;
        },
        writeColor: () => updateHighlightColor(id, slot.color, activeCustomColor(slot)),
        mayRestoreTags: () => latestTagEdits.current.get(id) === tagEdit,
      });
    },
    [updateHighlightTags, updateHighlightColor],
  );

  // Issue #258 — Highlight adjusting's Done (see the interface doc).
  const adjustHighlight = useCallback(
    async (
      id: string,
      position: TextPositionSelector,
      skips: readonly TextPositionSelector[] = [],
    ): Promise<void> => {
      const previous = highlightsRef.current.find((h) => h.record.id === id);
      if (!previous) return;
      // An adjustment is an edit: it retires the creation's undo grace (the
      // grace must never delete a passage the reader has since reshaped).
      callbacksRef.current.onHighlightEdited?.(id);
      const record = reextentRecord(article, previous.record, position, skips);
      // Only the passage moves: the optimistic write and its rollback carry
      // the selector fields alone, so a concurrent tag/color/note edit on the
      // same highlight is never overwritten by either.
      const passageOf = (h: ResolvedHighlight, from: ResolvedHighlight): ResolvedHighlight => ({
        ...h,
        status: from.status,
        resolvedPosition: from.resolvedPosition,
        record: {
          ...h.record,
          revision: from.record.revision,
          fingerprint: from.record.fingerprint,
          textId: from.record.textId,
          position: from.record.position,
          quote: from.record.quote,
          skips: from.record.skips,
        },
      });
      // Adjusted on the text being read: confident by construction.
      const moved: ResolvedHighlight = {
        ...previous,
        record,
        status: "confident",
        resolvedPosition: record.position,
      };
      await commitHighlightEdit({
        key: `position:${id}`,
        applyOptimistic: (prev) => prev.map((h) => (h.record.id === id ? passageOf(h, moved) : h)),
        seam: () => saveHighlight(record),
        rollback: () =>
          setHighlights((prev) =>
            prev.map((h) => (h.record.id === id ? passageOf(h, previous) : h)),
          ),
      });
    },
    [article, commitHighlightEdit],
  );

  // Referentially stable result: HighlightOverlayProvider memoizes its
  // context value on this object, and every context consumer — including
  // the memoized ArticleBody (the whole block tree) — re-renders when that
  // value changes. A fresh literal per render made every owner re-render
  // (ArticleView's per-scroll progress ratio, the per-turn page state)
  // re-render the entire article: ~570 blocks, 250–600 ms on the giant
  // article under CPU throttle (longtask-smoke giant flow). Every field is
  // useState state or a useCallback, so this changes only when one does.
  return useMemo(
    () => ({
      highlights,
      createHighlight,
      deleteHighlight,
      updateNote,
      flushNoteSave,
      ensureNoteSaved,
      restoreNoteDraft,
      noteSavePhase,
      resetNoteSaveState,
      updateHighlightTags,
      updateHighlightColor,
      applyHighlightSlot,
      adjustHighlight,
      storageState,
    }),
    [
      highlights,
      createHighlight,
      deleteHighlight,
      updateNote,
      flushNoteSave,
      ensureNoteSaved,
      restoreNoteDraft,
      noteSavePhase,
      resetNoteSaveState,
      updateHighlightTags,
      updateHighlightColor,
      applyHighlightSlot,
      adjustHighlight,
      storageState,
    ],
  );
}
