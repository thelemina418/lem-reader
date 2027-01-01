// One annotation session: controls, optional note, tags, and delete confirmation
// share a native modal boundary. Dismissal saves before returning to the origin.
// Keep showModal: the earlier nonmodal editor was unreachable in VoiceOver.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHighlightOverlay } from "./HighlightOverlay";
// Plan 19-02 (D19-10) — the excerpt derivation routes through the ONE
// shared pure helper (first fragment + calm ellipsis for spans). Issue #194
// adds the Copy action's clipboard derivation (the same verification gate;
// paragraph breaks for multi-block spans).
import { firstFragmentExcerpt, passagePlainText } from "../../annotations/excerpt";
import { quoteText } from "../../annotations/skips";
import { quoteMarkdown } from "../../portability/markdown";
// Issue #175 — the shared mark-resolution helpers (the post-delete focus
// target walk — the ONE copy, shared with HighlightControls).
import {
  captureDeleteFocusTarget,
  captureListDeleteFocusTarget,
  visibleMarkForId,
} from "./highlightMarks";
// Issue #174 — the ONE polite status-region primitive (the honest-failure
// line for a rejected delete).
import { StatusRegion } from "../../ui/StatusRegion";
// Issue #177 — the ONE unified in-flight button register (spinner arc +
// aria-busy + disabled) for the Retry control (and Done while the awaited
// write runs).
import { BusyButton } from "../../ui/BusyButton";
// Issue #176 — the ONE placement ladder (gutter → above/below → sheet →
// center) + the viewport/column DOM-resolution helpers. The edge constant
// feeds the session's visual-viewport height cap (the dialog must fit the
// VISIBLE area, not the layout viewport behind a mobile keyboard).
import {
  chooseNoteEditorPlacement,
  currentViewportRect,
  NOTE_EDITOR_EDGE_GUTTER,
  visibleReadingColumnRect,
  visibleHighlightRect,
  type NoteEditorPlacement,
} from "./notePlacement";
// Issue #176 — the shared zoom-compensation factor (the §25 register; the
// inline left/top/width are divided by it for the zoomed local space).
import { hasNoteContent } from "../../annotations/noteText";
// Issue #222 — the ONE color control: one wrapping row of slot pills (the named
// color picker is gone — the slots are THE color vocabulary).
import { HighlightSlotEntry } from "./HighlightSlotEntry";
// CONTEXT.md "Slot tap" — the ONE digit→slot vocabulary (0 names slot 10).
import { slotIndexFromDigit } from "./useSelectionToolbar";
// Issue #198 — Edit slots… / New slot… (the ONE Settings-launch seam).
import { useSlotEditing } from "./useSlotEditing";
import { TagEntry } from "../TagEntry";
import { effectiveZoom } from "./anchorPosition";
import { marginNoteTopFor } from "./MarginNotes";
import { dockedEntryTopFor, dockedPanelLeft } from "./HighlightsAndNotes";
import { ActionButton } from "../../ui/ActionButton";
import {
  AdjustIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  TrashIcon,
} from "../../ui/icons";

/** Issue #176 — the ONE measure-and-choose step shared by the open path and
 *  the viewport-change reposition (they must never drift): read the open
 *  dialog's real box, read the current viewport, run the ladder. Returns the
 *  placement plus the viewport height the dialog's inline max-height cap is
 *  derived from. */
function placeEditor(
  dlg: HTMLDialogElement,
  anchorRect: DOMRect | null,
  highlightId: string,
): { placement: NoteEditorPlacement; viewportHeight: number } {
  const viewport = currentViewportRect();
  // Apply the current cap before measuring: both keyboard shrink and expansion
  // must use the resulting box, rather than the previous session's height.
  dlg.style.maxHeight = `${Math.max(viewport.height - 2 * NOTE_EDITOR_EDGE_GUTTER, 0) / effectiveZoom()}px`;
  const box = dlg.getBoundingClientRect();
  const panelLeft = dockedPanelLeft();
  return {
    placement: chooseNoteEditorPlacement(
      anchorRect,
      { width: box.width, height: box.height },
      // Highlights and notes docked in the margin keeps its place: the editor
      // uses what is left beside it.
      panelLeft === null ? viewport : { ...viewport, width: panelLeft - viewport.left },
      visibleReadingColumnRect(),
      // Issue #127 — open in the margin note's place when one is shown.
      marginNoteTopFor(highlightId),
      dockedEntryTopFor(highlightId),
    ),
    viewportHeight: viewport.height,
  };
}

/** Float the tags line's suggestions inside the visible viewport
 *  (position: fixed escapes the panel's scroll clip), never over the tag
 *  chips or the slot row (issue #262): below the whole tags line — covering
 *  the footer is fine — or, when the list fits only above, above the slot
 *  row (over the writing). With room on neither side it takes the larger
 *  one and scrolls within it. The list spans the line's width, not the
 *  field's, so a short field at the end of a line still reads its options. */
export function placeTagSuggestions(list: HTMLElement, input: HTMLElement): void {
  const viewport = currentViewportRect();
  const edge = NOTE_EDITOR_EDGE_GUTTER;
  const gap = 4;
  const zoom = effectiveZoom();
  const line = input.closest<HTMLElement>(".annotation-panel-tags-line") ?? input;
  const lineRect = line.getBoundingClientRect();
  const slotRow = line.parentElement?.querySelector<HTMLElement>(".annotation-panel-organization");
  const topOfProtected = Math.min(lineRect.top, slotRow?.getBoundingClientRect().top ?? Infinity);
  list.style.maxHeight = "none";
  const natural = list.getBoundingClientRect().height;
  const belowSpace = Math.max(0, viewport.top + viewport.height - lineRect.bottom - edge - gap);
  const aboveSpace = Math.max(0, topOfProtected - viewport.top - edge - gap);
  const below = natural <= belowSpace || (natural > aboveSpace && belowSpace >= aboveSpace);
  const space = below ? belowSpace : aboveSpace;
  const height = Math.min(natural, space);
  list.style.maxHeight = `${space / zoom}px`;
  // The line's cells inset their drawn shapes 6px (app.css); the list
  // takes the same column as the chips and the field.
  const inset = Math.min(6, lineRect.width / 4);
  list.style.left = `${(lineRect.left + inset) / zoom}px`;
  list.style.width = `${(lineRect.width - inset * 2) / zoom}px`;
  list.style.top = `${(below ? lineRect.bottom + gap : topOfProtected - gap - height) / zoom}px`;
}

/** Excerpt cap for the dialog's accessible description (UI-SPEC §Interaction
 * 29) — Plan 19-02: the cap parameter feeding the shared firstFragmentExcerpt
 * derivation. The excerpt is visually-hidden (issue #175): context for the
 * accessible description only, never a visual repetition of the quotation. */
const EXCERPT_MAX_CHARS = 200;

/** Issue #174 — the honest-failure copy for a rejected delete (the
 *  DeleteHighlightConfirm register: the dialog stays open, the highlight +
 *  note stay visible, the reader can retry or close). Exported for
 *  HighlightControls (the SAME action verb on both surfaces of this reader —
 *  the review panel's twin constant tracks "Remove"; two surface families,
 *  two vocabularies, the shape shared). */
export const DELETE_FAILED_COPY = "Couldn't delete this highlight. Try again.";

/** Issue #177 — the honest-failure copy for a rejected note save (the
 *  ReviewNoteDialog register: the editor stays open, the draft stays
 *  editable, Retry re-attempts). The review panel's twin constant carries
 *  the same sentence — two surface families, one shape. */
export const NOTE_SAVE_FAILED_COPY = "Couldn't save the note. Try again.";

/** Issue #178 — the recovered-draft marker copy. Rendered (visible +
 *  politely announced through the persistent StatusRegion) when a persisted
 *  recovery draft is applied to a fresh editor session; cleared when the
 *  recovered text lands ("Saved.") — it marks UNLANDED recovered writing. */
export const NOTE_RECOVERED_DRAFT_COPY = "Recovered draft";

/** Issue #194 — the Copy action's registers. Success confirms in one word
 *  (the "Saved." register); failure names the operation's outcome honestly
 *  WITH the next step (native selection + copy stays available — passage
 *  metadata is never claimed copied when the clipboard failed). */
export const COPY_OK_COPY = "Copied.";
const COPIED_TIP_MS = 4000;
export const COPY_FAILED_COPY = "Couldn't copy. Select the highlighted text and copy it manually.";

/** A rejected pill removal: the tag stays (the write rolled back), and the
 *  failure is announced rather than swallowed — the tag field's own commit
 *  failure carries the same register. */
export const TAG_REMOVE_FAILED_COPY = "Couldn't remove tag. Try again.";

/** Issue #261 — focus the note with the caret at its end. */
function focusNoteAtEnd(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return;
  textarea.focus();
  const end = textarea.value.length;
  textarea.setSelectionRange(end, end);
}

/** Issue #261 — a field the panel's N must type into rather than act on. */
/** The panel's letter keys and the footer button each one presses. */
const PANEL_KEY_BUTTONS: Record<string, string> = {
  a: "button.annotation-panel-adjust",
  c: "button.annotation-panel-copy",
  d: "button.annotation-panel-delete",
  delete: "button.annotation-panel-delete",
};

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select") !== null;
}

export function NotePopover(): React.ReactElement | null {
  const {
    article,
    highlights,
    openPopoverFor,
    setOpenPopoverFor,
    confirmDeleteFor,
    setConfirmDeleteFor,
    setControlsFor,
    controlsFor,
    updateHighlightTags,
    // Issue #222 — the panel's color control applies slots (color + additive
    // tags) through this ONE seam; direct color editing is gone.
    applyHighlightSlot,
    updateNote,
    flushNoteSave,
    ensureNoteSaved,
    restoreNoteDraft,
    noteSavePhase,
    resetNoteSaveState,
    deleteHighlight,
    // Issue #195 — the numbered slots ride the overlay context (the
    // host feeds its settings record in; no settings dependency here).
    highlightSlots,
    // Issue #196 — the active-theme base pair for the custom-color tints
    // (swatch + picker pill; same derivation as every other paint site).
    bases,
    // Issue #258 — Adjust: Highlight adjusting begins in the reading.
    adjustAvailable,
    beginAdjusting,
  } = useHighlightOverlay();

  const [panelFor, setPanelFor] = useState<string | null>(null);
  const [noteExpanded, setNoteExpanded] = useState(false);
  // Issue #262 — ONE tags line: the chips, then + Tag at the end. + Tag
  // becomes the field in that same spot (after the last chip); the slot row
  // above stays put and usable. Escape (once the draft is clear), an empty
  // blur and an outside tap turn the field back into + Tag. Tab order runs
  // slots → chips → field → footer.
  const [tagFieldOpen, setTagFieldOpen] = useState(false);
  const [tagRemoveFailed, setTagRemoveFailed] = useState(false);
  const tagFieldOpenRef = useRef(false);
  tagFieldOpenRef.current = tagFieldOpen;
  const addTagRef = useRef<HTMLButtonElement>(null);
  const tagFieldRef = useRef<HTMLDivElement>(null);
  const tagsLineRef = useRef<HTMLDivElement>(null);
  const pillRowRef = useRef<HTMLUListElement>(null);
  // One Escape press closes the field (or cancels the inline delete
  // confirmation); a WebKit `cancel` from the same press must not then also
  // dismiss the panel. Scoped to that press: every new Escape keydown clears
  // it first (document capture), so a quick next press — even one sent from
  // <body> while focus is still moving to + Tag — always reaches guarded
  // dismissal.
  const escapeHandledRef = useRef(false);
  // Escape returns focus to + Tag only when it was inside the field: an
  // Escape pressed while writing the note leaves the caret in the note.
  const focusInTagField = () => tagFieldRef.current?.contains(document.activeElement) ?? false;
  const closeTagField = useCallback((restoreFocus: boolean) => {
    setTagFieldOpen(false);
    if (restoreFocus) requestAnimationFrame(() => addTagRef.current?.focus());
  }, []);
  const tagDraftIsEmpty = () =>
    (tagFieldRef.current?.querySelector<HTMLInputElement>("input")?.value ?? "").trim().length ===
    0;
  // Touch: tapping a non-focusable spot (the panel's padding, the passage
  // behind the sheet) does not blur the input on iOS, so an outside press
  // closes an empty field directly. Focus goes where the press sends it;
  // when it lands nowhere (a bare spot, or a button Safari won't focus) it
  // stays in the panel on + Tag. The suggestion list lives inside the line,
  // so picking from it never counts as outside.
  useEffect(() => {
    if (!tagFieldOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && tagsLineRef.current?.contains(target)) return;
      if (!tagDraftIsEmpty()) return;
      closeTagField(false);
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const panel = popoverRef.current;
        if (panel?.open && (!active || active === document.body || active === panel)) {
          addTagRef.current?.focus();
        }
      });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [tagFieldOpen, closeTagField]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const [session, setSession] = useState(0);
  const popoverRef = useRef<HTMLDialogElement | null>(null);
  // Latest-ref mirror of the resolved highlights so the restore's async
  // resolution (issue #178) reads the reader's CURRENT text for the
  // newest-writing guard, not the render-captured snapshot.
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;
  // The trigger element that opened the dialog (the anchor <mark> via the
  // HighlightControls handoff, the drawer's Edit-note/Delete button, or the
  // pre-activation focus on the create paths). Captured on open so the
  // `close` listener can restore focus to it (Pitfall 1 — mirrors
  // SettingsPanel/AnnotationsDrawer).
  const triggerRef = useRef<HTMLElement | null>(null);
  const readingHighlightRef = useRef<string | null>(null);
  // Issue #174 — the focus target for a close that followed a SUCCESSFUL
  // delete: the deleted highlight's visible containing block (the <mark>
  // unmounts, so the default trigger restore would silently no-op and drop
  // focus to <body> — the article top). The close listener prefers this over
  // the trigger and clears it after use.
  const listOriginRef = useRef<{ id: string; actionIndex: number } | null>(null);
  const focusRestoreRef = useRef<HTMLElement | null>(null);

  // Issue #175 — the honest-failure register for a rejected delete: the
  // dialog stays open with the calm inline line. Reset on every fresh open.
  const [deleteFailed, setDeleteFailed] = useState(false);

  // Issue #194 — the Copy action's register ("idle" | "copied" | "failed").
  // A rejected clipboard write keeps the editor open with the honest line +
  // next step; a landed write confirms "Copied." Reset on every fresh open.
  const [copyStatus, setCopyStatus] = useState<{
    phase: "idle" | "copied" | "failed";
    attempt: number;
  }>({ phase: "idle", attempt: 0 });
  // Each attempt and fresh session invalidates older clipboard completions.
  const copyAttemptRef = useRef(0);

  // Issue #177 — the guarded-dismissal register. `working` carries the
  // unified busy register (Retry + Done) while the awaited write runs;
  // workingRef is the synchronous latch that makes rapid repeated actions
  // (double-Done, Escape spam, Retry spam) single-shot. dismissalPendingRef
  // remembers that a dismissal was interrupted by a failed write so a
  // successful Retry COMPLETES it; the textarea onChange clears it (a new
  // edit after the failed dismissal is a decision to stay).
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  // The browser fires `close` asynchronously after dlg.close(). Set when this
  // component closes the dialog because its state already went empty, so the
  // listener knows that state is cleared and must not be cleared again: a
  // highlight activated before the event fires has already set new state.
  const stateDrivenCloseRef = useRef(false);
  const dismissalPendingRef = useRef(false);
  // The highlight id THIS editor session belongs to, captured at open.
  // Retry and the dismissal flush only ever address this id — the
  // ensureNoteSaved guard makes a cross-highlight write impossible even if
  // the surrounding state churned.
  const sessionIdRef = useRef<string | null>(null);

  // Issue #178 — the recovered-draft register: true while THIS session is
  // editing text restored from the persisted recovery draft (the visible +
  // announced "Recovered draft" marker). Reset per open; cleared when the
  // recovered text lands (the register's "saved" phase) — the marker means
  // UNLANDED recovered writing.
  const [recoveredDraft, setRecoveredDraft] = useState(false);

  // Issue #176 — the session's editor placement (null = UA-centered fallback:
  // no visible anchor — drawer paths on scrolled-away passages, jsdom unit
  // renders). Chosen ONCE at open (pre-paint, so no centered frame ever
  // flashes); re-run only by the viewport-change listeners below. The
  // inline delete confirmation (issue #176 of this repo) changes only the
  // action row, so the panel keeps its placement and size.
  const [placement, setPlacement] = useState<NoteEditorPlacement | null>(null);
  // The session's viewport height (issue #176): the dialog's inline
  // max-height is derived from it so the editor stays bounded by the
  // VISIBLE area — the CSS 100vh cap reads the layout viewport, which
  // behind a mobile keyboard is larger than what the reader can see.
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  // The anchor rect the session was placed from. Repositioning reuses it
  // when the mark is momentarily unresolvable (a paginated resize can
  // repaginate and unmount the mark mid-listener) — the editor never jumps
  // to center because of a transient remount.
  const anchorRectRef = useRef<DOMRect | null>(null);
  const panelBottomRef = useRef<number | null>(null);
  const placementSessionRef = useRef(-1);
  const initialFocusRef = useRef<"note" | "controls" | "confirm">("controls");

  // Existing entry points feed one session. Expanded sections never create
  // a second dialog or an extra dismissal layer.
  const activeId = openPopoverFor ?? confirmDeleteFor ?? controlsFor?.id ?? panelFor;
  // The inline delete confirmation: the action row asks "Delete highlight
  // and note?" while the note, color and tags stay in view.
  const isConfirm = confirmDeleteFor !== null;
  const isConfirmRef = useRef(isConfirm);
  isConfirmRef.current = isConfirm;

  // Find the resolved highlight for the open dialog.
  const resolved = activeId ? (highlights.find((h) => h.record.id === activeId) ?? null) : null;

  const noteText = resolved?.note?.text ?? "";
  const noteVisible = noteExpanded || openPopoverFor !== null || hasNoteContent(noteText);
  // Plan 19-02 (D19-10): the excerpt derives from the FIRST FRAGMENT of the
  // stored quote via the shared pure helper — cap unchanged (200). It feeds
  // the accessible description of the dialog and of the inline delete
  // confirmation (visually hidden).
  const excerpt = firstFragmentExcerpt(
    resolved ? quoteText(resolved.record) : "",
    EXCERPT_MAX_CHARS,
  );
  const isUnresolved = resolved?.status === "ambiguous" || resolved?.status === "orphan";

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || !noteVisible) return;
    // A closed dialog is display:none, so scrollHeight reads 0 and the field
    // would collapse to its minimum. Measure only inside the open dialog; the
    // session bump after showModal re-runs this for every reopen.
    if (!popoverRef.current?.open) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [noteText, noteVisible, session]);

  // Sync the dialog's visibility with the editor states. Native <dialog> +
  // showModal gives VoiceOver the modal-dialog accessibility context (focus
  // scope + background inert + platform "modal shown" AT event). See file
  // header HISTORY note.
  //
  // useLayoutEffect (issue #176): the open branch must measure the dialog
  // and choose its placement BEFORE the browser paints — otherwise the
  // freshly opened editor flashes at the CSS-centered position for one
  // frame before jumping beside the passage. A layout effect runs before
  // paint, and the placement setState inside it re-renders in the same
  // render cycle (the style application and the open are one visual step).
  useLayoutEffect(() => {
    const dlg = popoverRef.current;
    if (!dlg) return;
    if (activeId && resolved && !dlg.open) {
      // Capture the trigger (the anchor <mark> or the drawer action) BEFORE
      // showModal moves focus into the dialog (Pitfall 1).
      triggerRef.current = document.activeElement as HTMLElement | null;
      const originItem = triggerRef.current?.closest<HTMLElement>(".drawer-item");
      listOriginRef.current = originItem
        ? {
            id: activeId,
            actionIndex: Array.from(originItem.querySelectorAll("button")).indexOf(
              triggerRef.current as HTMLButtonElement,
            ),
          }
        : null;
      // Drawer actions restore their own trigger; reading editors return to
      // the surviving highlight, including selection-created notes.
      readingHighlightRef.current = triggerRef.current?.closest(".annotations-drawer")
        ? null
        : activeId;
      setPanelFor(activeId);
      setNoteExpanded(openPopoverFor !== null || hasNoteContent(noteText));
      setTagFieldOpen(false);
      setSession((value) => value + 1);
      try {
        dlg.showModal();
      } catch {
        // showModal throws if the element is already in the top layer or if
        // the browser doesn't support <dialog>. Either way, the editor is in
        // the DOM; the close path is guarded by dlg.open below.
      }
      // Issue #176 — choose the placement on open (pre-paint): the anchor is
      // the highlight's visible mark; the editor's measured box comes from
      // the just-opened dialog (real content, real footprint). A missing or
      // off-viewport mark → the centered fallback (placement stays null).
      const markRect = visibleHighlightRect(activeId);
      anchorRectRef.current = markRect;
      const chosen = placeEditor(dlg, markRect, activeId);
      setPlacement(chosen.placement.mode === "center" ? null : chosen.placement);
      setViewportHeight(chosen.viewportHeight);
      panelBottomRef.current = chosen.placement.top + dlg.getBoundingClientRect().height;
      // Reset per open (fresh session). A prior session's delete-failure
      // line never leaks either. Issue #177: the session's highlight id is
      // captured here (Retry + the dismissal flush only ever address THIS
      // id) and the save-state register resets to idle (a prior session's
      // saved/error phase never leaks into the fresh editor).
      setDeleteFailed(false);
      setTagRemoveFailed(false);
      setCopyStatus({ phase: "idle", attempt: ++copyAttemptRef.current });
      sessionIdRef.current = activeId;
      dismissalPendingRef.current = false;
      setRecoveredDraft(false);
      resetNoteSaveState();
      initialFocusRef.current = isConfirm ? "confirm" : openPopoverFor ? "note" : "controls";
    } else if (!activeId && dlg.open) {
      copyAttemptRef.current++;
      // State-driven close (guarded dismissal / Keep / delete-confirm).
      // dlg.close() fires the `close` event → the listener below flushes the
      // note save (safety net) + restores focus.
      stateDrivenCloseRef.current = true;
      dlg.close();
    }
  }, [activeId, isConfirm, resetNoteSaveState, resolved, openPopoverFor, noteText]);

  // Wait for the session's expanded state to commit before focusing: opening
  // an empty highlight after a note must target Add note (the compact bar's
  // first action), not a mid-session structure.
  useLayoutEffect(() => {
    if (session === 0 || initialFocusRef.current === "confirm") return;
    const dlg = popoverRef.current;
    if (!dlg?.open) return;
    if (initialFocusRef.current === "note") {
      // Issue #261 — the caret lands at the end of the note, never over a
      // select-all the next keystroke would replace.
      focusNoteAtEnd(dlg.querySelector<HTMLTextAreaElement>("textarea"));
    } else
      // Add note while writing is hidden, otherwise Done — never a
      // destructive or clipboard action as the landing spot.
      dlg
        .querySelector<HTMLElement>(".annotation-panel-add-note, .highlight-popover-done")
        ?.focus();
  }, [session]);

  // Issue #178 — restore an interrupted save's recovery draft for THIS
  // session's highlight. Runs after the open layout effect (sessionIdRef is
  // captured); resolves are session-guarded + cancelled-flag guarded so a
  // slow load can never apply a draft to a closed or swapped session. The
  // resolved draft rides the NORMAL updateNote path — the restored text
  // becomes the pending edit (Done / Retry / the debounce save it), and the
  // "Recovered draft" marker stays until the recovered text lands.
  //
  // A keystroke that lands during the restore's await is NEWER writing —
  // its write-through already refreshed the draft row — so the (now older)
  // resolution is skipped entirely instead of displacing it.
  useEffect(() => {
    if (!activeId || sessionIdRef.current !== activeId) return;
    const id = activeId;
    const noteTextAtOpen = highlightsRef.current.find((h) => h.record.id === id)?.note?.text ?? "";
    let cancelled = false;
    void restoreNoteDraft(id).then((draft) => {
      if (cancelled || !draft) return;
      // Session guard: only the editor session that requested the draft
      // consumes it (the ensureNoteSaved/updateNote guards keep the write
      // on THIS highlight even if the surrounding state churned).
      if (sessionIdRef.current !== id) return;
      // Newer-writing guard: the reader typed during the await.
      const noteTextNow = highlightsRef.current.find((h) => h.record.id === id)?.note?.text ?? "";
      if (noteTextNow !== noteTextAtOpen) return;
      setRecoveredDraft(true);
      setNoteExpanded(true);
      updateNote(id, draft.text);
    });
    return () => {
      cancelled = true;
    };
  }, [activeId, session, restoreNoteDraft, updateNote]);

  // Issue #178 — the "Recovered draft" marker means UNLANDED recovered
  // writing: once the recovered text lands ("Saved."), it is no longer a
  // recovery — the marker clears (an older failure's marker never lingers
  // over landed text).
  useEffect(() => {
    if (noteSavePhase === "saved") setRecoveredDraft(false);
  }, [noteSavePhase]);

  // Issue #176 — reposition on viewport change (the AC ladder: stable while
  // typing — typing fires no events here). Window resize covers desktop
  // viewports + the 400%-zoom scenario; visualViewport resize/scroll covers
  // the mobile keyboard shrinking (or panning) the visible area. A fresh
  // mark measure keeps the anchored placements truthful after a resize-
  // driven repagination; a transiently unresolvable mark (mid-repagination)
  // falls back to the session's captured anchor rect instead of jumping to
  // center. Identical results never re-render (the position is stable).
  //
  // Issue #207 — the dialog's OWN box is a reposition source too: the
  // always-visible organization area changes height mid-session (a tag chip
  // row appears, a slot status line lands, the note grows toward its cap)
  // without touching any React dep. The ResizeObserver routes those box
  // changes through the SAME ladder with the session's bottom-edge retention
  // applied — content growth pushes the panel UP (a sheet re-pins to the
  // viewport bottom instead of overflowing it). Viewport-driven repositions
  // run the fresh ladder instead (the viewport genuinely moved).
  // Issue #176/#207 — the ONE bottom-edge retention (the review-reviewer's
  // single home for the #176 contract): a same-session structural change
  // (note expansion, organization growth) keeps the panel's established
  // bottom edge when the placement mode is unchanged — growth pushes the
  // panel UP — floored at the viewport top (bounds take precedence). A
  // fresh session or a mode flip returns `next` untouched (the ladder's
  // fresh placement stands). The stable-listener closure reads fresh values
  // through the mirrors.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const placementModeRef = useRef<NoteEditorPlacement["mode"] | null>(null);
  placementModeRef.current = placement?.mode ?? null;
  const retainBottomEdge = useCallback(
    (dlg: HTMLDialogElement, next: NoteEditorPlacement): NoteEditorPlacement => {
      if (
        placementSessionRef.current !== sessionRef.current ||
        panelBottomRef.current === null ||
        next.mode === "center" ||
        next.mode !== placementModeRef.current
      ) {
        return next;
      }
      const vp = currentViewportRect();
      const height = dlg.getBoundingClientRect().height;
      const minTop =
        next.mode === "below" && anchorRectRef.current
          ? Math.max(
              vp.top + NOTE_EDITOR_EDGE_GUTTER,
              anchorRectRef.current.bottom + NOTE_EDITOR_EDGE_GUTTER,
            )
          : vp.top + NOTE_EDITOR_EDGE_GUTTER;
      return {
        ...next,
        top: Math.max(
          minTop,
          Math.min(
            panelBottomRef.current - height,
            vp.top + vp.height - height - NOTE_EDITOR_EDGE_GUTTER,
          ),
        ),
      };
    },
    [],
  );
  useEffect(() => {
    if (!activeId) return;
    const reposition = (retainBottom = false) => {
      const dlg = popoverRef.current;
      if (!dlg || !dlg.open) return;
      const markRect = visibleHighlightRect(activeId);
      if (markRect) anchorRectRef.current = markRect;
      const chosen = placeEditor(dlg, anchorRectRef.current, activeId);
      const next = retainBottom ? retainBottomEdge(dlg, chosen.placement) : chosen.placement;
      setViewportHeight(chosen.viewportHeight);
      panelBottomRef.current = next.top + dlg.getBoundingClientRect().height;
      setPlacement((prev) => {
        if (
          prev !== null &&
          prev.mode === next.mode &&
          Math.round(prev.left) === Math.round(next.left) &&
          Math.round(prev.top) === Math.round(next.top) &&
          Math.round(prev.width) === Math.round(next.width)
        ) {
          return prev;
        }
        return next.mode === "center" ? null : next;
      });
    };
    const onViewportChange = () => reposition(false);
    window.addEventListener("resize", onViewportChange);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);
    const panel = popoverRef.current;
    let resizeFrame: number | null = null;
    const boxObserver = panel
      ? new ResizeObserver(() => {
          if (resizeFrame !== null) return;
          // Measure/write outside observer delivery to avoid resize feedback
          // errors when releasing a placement-derived height cap.
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            reposition(true);
          });
        })
      : null;
    if (panel && boxObserver) {
      boxObserver.observe(panel);
      // A placement-derived max-height can keep the border box unchanged
      // while disclosed content grows beyond it. Observe the content too,
      // so the full-viewport measure can release that stale cap and re-pin
      // the sheet before its footer becomes stranded below the fold.
      panel
        .querySelectorAll(
          ".highlight-popover-note, .annotation-panel-organization, .annotation-panel-tags-line, .annotation-panel-footer",
        )
        .forEach((element) => boxObserver.observe(element));
    }
    return () => {
      window.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("scroll", onViewportChange);
      boxObserver?.disconnect();
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
    };
    // The stable-listener closure reads fresh values through the mirrors.
  }, [activeId, retainBottomEdge]);

  const placementMode = placement?.mode;
  useLayoutEffect(() => {
    const dlg = popoverRef.current;
    if (!activeId || !dlg?.open) return;
    const chosen = placeEditor(dlg, anchorRectRef.current, activeId);
    // Structural expansion grows above the control bar. Preserve passage
    // visibility and viewport bounds when there is insufficient headroom.
    // A fresh session must measure after its status resets commit. A stale
    // Saved./Copied. line can wrap the footer and change the opening height.
    // Only structural changes within the same session retain the panel's
    // bottom edge (retainBottomEdge — the ONE home for that contract, shared
    // with the reposition listeners; a mode flip or a fresh session keeps
    // the ladder's fresh placement).
    const next = retainBottomEdge(dlg, chosen.placement);
    placementSessionRef.current = session;
    panelBottomRef.current = next.top + dlg.getBoundingClientRect().height;
    setPlacement(next.mode === "center" ? null : next);
    setViewportHeight(chosen.viewportHeight);
  }, [activeId, session, noteExpanded, placementMode, placement?.width, retainBottomEdge]);

  /** Close the dialog (the guarded dismissal's success path, Keep, and the
   *  post-delete close route through here). The actual hide + focus-restore
   *  happens in the `close` event listener below. Stable identity so the
   *  guarded-dismissal callbacks can depend on it. */
  const handleClose = useCallback((): void => {
    setPanelFor(null);
    setOpenPopoverFor(null);
    setConfirmDeleteFor(null);
    setControlsFor(null);
  }, [setOpenPopoverFor, setConfirmDeleteFor, setControlsFor]);

  /**
   * Issue #177 — the ONE guarded dismissal seam. Every close path for the
   * note (Done, Escape, outside click, Cmd/Ctrl+Enter) routes through here:
   * flush the pending write via ensureNoteSaved and close ONLY on success.
   *
   *   - A failed write keeps the editor + draft on screen with the
   *     honest-failure line + Retry (the register renders them) and moves
   *     focus to Retry — the reader asked to leave and was refused.
   *   - Outside click also saves and closes from the inline delete
   *     confirmation (Escape there cancels the confirmation instead); only
   *     the explicit Delete action removes the highlight.
   *   - The workingRef latch makes rapid repeated actions single-shot: a
   *     double-Done or Escape spam during the awaited write is one write,
   *     one close.
   */
  /**
   * Issue #177 — the shared latch + await shape behind requestDismiss and
   * handleRetry: the workingRef latch (rapid repeated actions are
   * single-shot), the awaited flush for THIS session's highlight, and the
   * busy-register release. Returns the write outcome.
   */
  const guardedSave = useCallback(async (): Promise<boolean> => {
    if (workingRef.current || sessionIdRef.current === null) return false;
    workingRef.current = true;
    setWorking(true);
    try {
      return await ensureNoteSaved(sessionIdRef.current);
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  }, [ensureNoteSaved]);

  const requestDismiss = useCallback(async (): Promise<boolean> => {
    if (workingRef.current) return false;
    if (sessionIdRef.current === null) {
      handleClose();
      return true;
    }
    const ok = await guardedSave();
    if (ok) {
      dismissalPendingRef.current = false;
      handleClose();
      return true;
    } else {
      dismissalPendingRef.current = true;
      // Focus moves to Retry — AFTER the register's re-render mounts it (the
      // requestDismiss resumption runs before React flushes the "error"
      // phase, so the querySelector-focus below would miss).
      focusRetryOnRenderRef.current = true;
      return false;
    }
  }, [guardedSave, handleClose]);

  // Issue #198 — Edit slots… / New slot… close the panel the normal way (the
  // guarded dismissal saves first), THEN continue — after the close event
  // has returned focus to the reading place, so Settings captures that place
  // as its own return target. A refused dismissal (the save failed) keeps
  // the panel open and drops the continuation: the reader's next action is
  // theirs (Retry completes only the close).
  const afterCloseRef = useRef<(() => void) | null>(null);
  const dismissThen = async (after: () => void): Promise<void> => {
    afterCloseRef.current = after;
    if (!(await requestDismiss())) afterCloseRef.current = null;
  };
  const slotEditing = useSlotEditing();

  // Issue #177 — move focus to the Retry control once the failed write's
  // re-render has mounted it (the reader asked to leave and was refused —
  // the next action is theirs). Consumed once per failure.
  const focusRetryOnRenderRef = useRef(false);
  // Waits for the busy register to release too: a write that fails inside
  // a longer action (the delete's pre-flush) renders "error" while Retry is
  // still disabled, and a disabled button cannot take focus.
  useEffect(() => {
    if (noteSavePhase !== "error" || working || !focusRetryOnRenderRef.current) return;
    focusRetryOnRenderRef.current = false;
    popoverRef.current?.querySelector<HTMLButtonElement>(".highlight-popover-retry")?.focus();
  }, [noteSavePhase, working]);

  /**
   * Issue #177 — Retry: re-attempt the save for THIS session's highlight
   * (the sessionIdRef capture + the ensureNoteSaved guard mean the draft can
   * only ever be written to the highlight the editor opened for — never a
   * different one). Success completes an interrupted dismissal (the reader
   * asked to leave; the write landed; the dismissal finishes); a
   * mid-typing failure's retry keeps the editor open (they are still
   * writing — the error line clears via the register's "saved" phase).
   */
  const handleRetry = useCallback(async (): Promise<void> => {
    if (workingRef.current) return;
    const ok = await guardedSave();
    if (ok && dismissalPendingRef.current) {
      dismissalPendingRef.current = false;
      handleClose();
    }
  }, [guardedSave, handleClose]);

  // Latest-ref indirection for the NATIVE dialog listeners below (the
  // route's standard pattern): the `cancel` handler reads the freshest
  // requestDismiss without re-binding on every render.
  const requestDismissRef = useRef(requestDismiss);
  requestDismissRef.current = requestDismiss;

  /** Keep (and Escape) leave the inline confirmation: the panel returns to
   *  its normal action row with focus on Delete. A confirmation opened
   *  straight from a list (the drawer's Delete — no panel session behind
   *  it) dismisses instead, returning focus to that list action. */
  const keepHighlight = (): void => {
    if (workingRef.current) return;
    if (!controlsFor && !openPopoverFor) {
      void requestDismissRef.current();
      return;
    }
    setConfirmDeleteFor(null);
    requestAnimationFrame(() => deleteButtonRef.current?.focus());
  };
  const keepHighlightRef = useRef(keepHighlight);
  keepHighlightRef.current = keepHighlight;

  // Register the `close` + `cancel` event listeners (with cleanup). Native
  // <dialog> fires `close` on EVERY close path: the guarded dismissal's
  // success (the state-driven dlg.close()), and delete-confirm. On close:
  // flush the debounced note save (D2-03 safety net — after issue #177 the
  // guarded dismissal has already awaited the write, so this is a no-op on
  // the happy path), clear BOTH editor states (whichever was open), and
  // restore focus — to the captured passage block when the close followed a
  // successful delete (issue #174: the <mark> is gone, so the trigger
  // restore would silently no-op), else to the surviving reading highlight
  // (including creation paths), or the captured drawer trigger (Pitfall 1 /
  // A11Y-02 — showModal does NOT auto-restore). The dialog has left the top
  // layer by close-event time, so focusing the in-flow block is
  // unobstructed. All annotation coordination states clear together;
  // returning focus never recreates the controls or another dismissal layer.
  //
  // The event is asynchronous (#285): a highlight can be activated after
  // dlg.close() but before `close` fires. When the close was state-driven,
  // the coordination state is already empty, so the listener leaves it
  // alone rather than clearing the newer request. When a newer session has
  // already reopened the dialog, the listener does nothing at all.
  //
  // `cancel` (issue #177): the browser fires it for Escape BEFORE closing.
  // preventDefault + the guarded dismissal — the browser-default close must
  // never outrun the awaited save, or a failed write would close the editor
  // and strand the draft.
  useEffect(() => {
    const dlg = popoverRef.current;
    if (!dlg) return;
    const handleCloseEvent = () => {
      const stateDriven = stateDrivenCloseRef.current;
      stateDrivenCloseRef.current = false;
      // A newer session reopened the dialog before this late event arrived.
      // Its state, refs and focus are current; leave them alone.
      if (dlg.open) return;
      copyAttemptRef.current++;
      flushNoteSave();
      setTagFieldOpen(false);
      if (!stateDriven) {
        // A close this component did not drive: clear the session's state.
        // After a state-driven close it is already empty, and clearing it
        // again would discard a request made before this event fired.
        setPanelFor(null);
        setOpenPopoverFor(null);
        setConfirmDeleteFor(null);
        setControlsFor(null);
      }
      const mark = readingHighlightRef.current
        ? visibleMarkForId(readingHighlightRef.current)
        : null;
      const origin = listOriginRef.current;
      const originItem = origin
        ? Array.from(document.querySelectorAll<HTMLElement>(".drawer-item")).find(
            (item) => item.dataset.highlightId === origin.id,
          )
        : null;
      const listTrigger =
        originItem?.querySelectorAll<HTMLElement>("button")[origin?.actionIndex ?? 0];
      const restoreTo = focusRestoreRef.current ?? listTrigger ?? mark ?? triggerRef.current;
      listOriginRef.current = null;
      readingHighlightRef.current = null;
      focusRestoreRef.current = null;
      if (restoreTo) {
        // A passage block is not focusable by default — the programmatic-focus
        // discipline sets tabindex="-1" before focusing (the resolveToc-
        // Destination/settleFocus pattern). The guard keeps a <mark> trigger's
        // existing tabindex="0" untouched (normal Done/Escape restore).
        if (!restoreTo.hasAttribute("tabindex")) restoreTo.setAttribute("tabindex", "-1");
        restoreTo.focus();
      }
      // Issue #198 — the Edit slots… / New slot… continuation, once.
      const after = afterCloseRef.current;
      afterCloseRef.current = null;
      after?.();
    };
    const handleCancelEvent = (event: Event) => {
      event.preventDefault();
      // Escape layers: an open tag field closes, then an inline delete
      // confirmation cancels, before the panel does.
      if (escapeHandledRef.current) return;
      if (tagFieldOpenRef.current) {
        closeTagField(focusInTagField());
        return;
      }
      if (isConfirmRef.current) {
        keepHighlightRef.current();
        return;
      }
      void requestDismissRef.current();
    };
    const handleEscapePress = (event: KeyboardEvent) => {
      if (event.key === "Escape") escapeHandledRef.current = false;
    };
    dlg.addEventListener("close", handleCloseEvent);
    dlg.addEventListener("cancel", handleCancelEvent);
    document.addEventListener("keydown", handleEscapePress, true);
    return () => {
      dlg.removeEventListener("close", handleCloseEvent);
      dlg.removeEventListener("cancel", handleCancelEvent);
      document.removeEventListener("keydown", handleEscapePress, true);
    };
  }, [flushNoteSave, setOpenPopoverFor, setConfirmDeleteFor, setControlsFor, closeTagField]);

  /** Escape layers between the picker's own layer (uncommitted text — it
   *  stops propagation when it acts) and guarded
   *  panel dismissal: close the open tag field and return to + Tag; else
   *  cancel an inline delete confirmation (Keep's path). */
  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    // CONTEXT.md "Annotation panel" — each action has a plain key, live only
    // outside a text field (note, tag input, slot name types as usual) and
    // never during the delete confirmation (only an explicit Delete answers
    // it, so a repeated D or Delete cannot confirm).
    const letterKey =
      !event.defaultPrevented &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isTextEntry(event.target) &&
      !isConfirmRef.current;
    const plainKey = letterKey && !event.shiftKey;
    // Issue #261 — N goes to the note: shown if hidden (Add note's path),
    // focused, caret at the end; no "n" is typed.
    if (plainKey && (event.key === "n" || event.key === "N") && !isUnresolved) {
      event.preventDefault();
      revealNote();
      return;
    }
    // Shift+C copies for a writing tool: the passage as a Markdown quotation
    // with its source and note.
    if (letterKey && event.shiftKey && event.key.toLowerCase() === "c" && !event.repeat) {
      event.preventDefault();
      void handleCopy("markdown");
      return;
    }
    // A slot's digit (a slot tap) and A / C / D / Delete press the very
    // button they name, so each key does exactly what its button does and
    // only while that button is offered (absent or disabled: nothing).
    const target = plainKey && !event.repeat ? panelKeyTarget(event.key) : null;
    if (target) {
      event.preventDefault();
      target.click();
      return;
    }
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (tagFieldOpenRef.current) {
      event.preventDefault();
      escapeHandledRef.current = true;
      closeTagField(focusInTagField());
    } else if (isConfirmRef.current) {
      event.preventDefault();
      escapeHandledRef.current = true;
      keepHighlight();
    }
  };

  /** The enabled button a panel key presses, or null (no such button). */
  function panelKeyTarget(key: string): HTMLButtonElement | null {
    const root = popoverRef.current;
    if (!root) return null;
    const slotIndex = slotIndexFromDigit(key);
    const button =
      slotIndex !== null
        ? (root.querySelectorAll<HTMLButtonElement>(".highlight-slot-choice")[slotIndex] ?? null)
        : root.querySelector<HTMLButtonElement>(PANEL_KEY_BUTTONS[key.toLowerCase()] ?? ":not(*)");
    return button && !button.disabled ? button : null;
  }

  /** Show the note (if hidden) and move focus into it, caret at the end —
   *  Add note and the panel's N share it. The rAF waits for the reveal's
   *  render (a hidden field cannot take focus). */
  function revealNote(): void {
    setNoteExpanded(true);
    requestAnimationFrame(() =>
      focusNoteAtEnd(popoverRef.current?.querySelector<HTMLTextAreaElement>("textarea") ?? null),
    );
  }

  /** Pill removal moves focus to the next pill, else the previous, else the
   *  tag entry point (the open field's input, or + Tag). Focus lands after
   *  the tag list re-renders without the removed pill. */
  const pendingPillFocusRef = useRef<number | null>(null);
  const highlightTags = resolved?.record.tags ?? [];
  const tagsKey = highlightTags.join("\u0000");
  const removeTag = (index: number) => {
    if (!resolved) return;
    const name = highlightTags[index];
    if (name === undefined) return;
    pendingPillFocusRef.current = index;
    setTagRemoveFailed(false);
    void updateHighlightTags(
      resolved.record.id,
      highlightTags.filter((t) => t !== name),
    ).catch(() => {
      pendingPillFocusRef.current = null;
      setTagRemoveFailed(true);
    });
  };
  useLayoutEffect(() => {
    const index = pendingPillFocusRef.current;
    if (index === null) return;
    pendingPillFocusRef.current = null;
    const buttons = pillRowRef.current?.querySelectorAll<HTMLButtonElement>("button");
    const target =
      (buttons && buttons.length > 0 ? buttons[Math.min(index, buttons.length - 1)] : null) ??
      tagFieldRef.current?.querySelector<HTMLInputElement>("input") ??
      addTagRef.current;
    target?.focus();
  }, [tagsKey]);

  /**
   * Issue #177 — outside click (the ::backdrop) dismisses like Escape. The
   * click must land on the dialog ELEMENT with coordinates OUTSIDE the
   * dialog's own box: the ::backdrop is the element's pseudo-element, so
   * backdrop clicks target the dialog itself — but so do clicks on the
   * card's own padding, which must NOT dismiss. The modal makes the article
   * inert behind the dialog, so the dismissing gesture is swallowed (the
   * article beneath never activates; a subsequent interaction operates the
   * article).
   */
  const handleBackdropClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const insideCard =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (insideCard) return;
    void requestDismissRef.current();
  };

  // Confirmation initial focus (D5-12, mirrors WipeConfirm Pitfall 8): move
  // focus to the non-destructive Keep button ([data-initial-focus]) so an
  // accidental Enter keeps the highlight. Keep sits inside the labelled
  // confirmation group, so focus arriving there announces the question and
  // the passage context. A useEffect (not a click-handler rAF) so focus runs
  // AFTER React commits the confirmation AND after the browser settles the
  // modal focus relocation (a rAF form raced WebKit's modal focus management
  // and left focus on the dialog).
  useEffect(() => {
    if (!isConfirm) return;
    const keepBtn = popoverRef.current?.querySelector<HTMLButtonElement>("[data-initial-focus]");
    keepBtn?.focus();
  }, [isConfirm]);

  /** Run the delete from the inline confirmation (or straight away for a
   *  highlight without a note): capture the passage block, run
   *  the write, route the honest failure / successful close. */
  const performDelete = async () => {
    if (!activeId || workingRef.current) return;
    // Capture the passage block BEFORE the optimistic removal unmounts the
    // <mark> (after the await, the mark is gone from the DOM).
    const focusTarget =
      captureListDeleteFocusTarget(triggerRef.current) ?? captureDeleteFocusTarget(activeId);
    try {
      workingRef.current = true;
      setWorking(true);
      // Drain pending/in-flight note writes before the cascade delete so a
      // late debounce cannot recreate a note after its highlight is gone.
      if (!(await ensureNoteSaved(activeId))) {
        focusRetryOnRenderRef.current = true;
        return;
      }
      await deleteHighlight(activeId);
    } catch {
      // Honest failure (issue #98 register): deleteHighlight rolled the
      // in-memory removal back (mark + note stay) and routed the error to
      // StorageBanner. The dialog STAYS OPEN with the inline line so the
      // reader can retry or close — never a close that implies success.
      setDeleteFailed(true);
      return;
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
    // The close listener prefers this block over the (now unmounted) trigger
    // — focus lands near the passage, not at the article top. The
    // lightweight controls were anchored at the deleted mark: clear them too.
    focusRestoreRef.current = focusTarget;
    setControlsFor(null);
    // handleClose routes through the state clear → the effect calls
    // dlg.close() → the close listener flushes + restores focus.
    handleClose();
  };

  /** Issue #194 — copy ONLY the highlighted passage as plain text (the
   *  verified paragraph-break derivation; notes, tags, title, and URL are
   *  structurally absent — the derivation's only input is the stored quote).
   *  The clipboard write is awaited and honest: a failure (API missing,
   *  permission denied, engine rejection) shows the failure line with the
   *  next step — never a success claim. The dialog stays open either way;
   *  focus remains where the reader left it (the Copy button). */
  const handleCopy = async (format: "plain" | "markdown" = "plain"): Promise<void> => {
    if (!resolved) return;
    const text =
      format === "markdown"
        ? quoteMarkdown(article, resolved.record, noteText)
        : passagePlainText(resolved.record, article, resolved.resolvedPosition);
    const attempt = ++copyAttemptRef.current;
    setCopyStatus({ phase: "idle", attempt });
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (copyAttemptRef.current === attempt && popoverRef.current?.open) {
        setCopyStatus({ phase: "copied", attempt });
      }
    } catch {
      if (copyAttemptRef.current === attempt && popoverRef.current?.open) {
        setCopyStatus({ phase: "failed", attempt });
      }
    }
  };

  // "Copied" floats over the Copy button for a moment, then its name returns.
  useEffect(() => {
    if (copyStatus.phase !== "copied") return;
    const timer = window.setTimeout(
      () => setCopyStatus((s) => (s === copyStatus ? { ...s, phase: "idle" } : s)),
      COPIED_TIP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  // The <dialog> is always mounted (showModal requires the element to be in
  // the DOM). Until showModal() runs it is display:none (native dialog UA
  // stylesheet) and therefore absent from the accessibility tree — no SR
  // reads the empty editor before it opens.
  //
  // Issue #176 — anchored placement: data-placement flips the CSS margin:auto
  // centering off (dialog.highlight-popover[data-placement]), and the inline
  // left/top/width carry the chosen geometry. Coordinates are divided by the
  // effective page zoom (the §25 register — getBoundingClientRect reads
  // visual px; position:fixed offsets apply in the zoomed local space), and
  // --effective-zoom is mirrored for any viewport-unit CSS. The centered
  // fallback (no visible anchor) sets NEITHER — the dialog keeps the
  // pre-#176 UA-centered look.
  //
  // The inline max-height is derived from the session's VISUAL viewport
  // height (not the CSS 100vh cap, which reads the layout viewport): behind
  // a mobile keyboard the visible area is smaller, and the editor — sheet
  // included — must stay bounded by what the reader can actually see. The
  // textarea scrolls internally under the tighter cap (the dialog's own
  // overflow-y is the last-resort clamp, unchanged).
  const anchored = placement !== null;
  const zoom = effectiveZoom();
  const availableHeight =
    viewportHeight === null
      ? null
      : Math.min(
          viewportHeight - 2 * NOTE_EDITOR_EDGE_GUTTER,
          placement
            ? currentViewportRect().top + viewportHeight - placement.top - NOTE_EDITOR_EDGE_GUTTER
            : Infinity,
        );
  const placementStyle: React.CSSProperties | undefined =
    viewportHeight !== null
      ? ({
          ...(anchored
            ? {
                left: `${placement.left / zoom}px`,
                top: `${placement.top / zoom}px`,
                width: `${placement.width / zoom}px`,
              }
            : {}),
          ...(!anchored
            ? {
                maxWidth: `${Math.min(380, Math.max(0, currentViewportRect().width - 2 * NOTE_EDITOR_EDGE_GUTTER) / zoom)}px`,
              }
            : {}),
          maxHeight: `${availableHeight! / zoom}px`,
          "--effective-zoom": zoom,
        } as React.CSSProperties)
      : undefined;
  return (
    <dialog
      ref={popoverRef}
      id="highlight-popover"
      className="highlight-popover annotation-panel"
      aria-label="Highlight"
      aria-describedby={excerpt.length > 0 ? "highlight-popover-excerpt" : undefined}
      data-placement={anchored ? placement.mode : undefined}
      style={placementStyle}
      onClick={handleBackdropClick}
      onKeyDown={handleDialogKeyDown}
    >
      {resolved && (
        <>
          {/* The SR-only passage context block
                (the dialog's accessible description, aria-describedby above)
                keeps VoiceOver announcing the highlighted text when the
                editor opens (ACPT-02 finding #5), while nothing repeats the
                quotation visually. The visually-hidden "Highlighted text:"
                prefix lives INSIDE the <p> so the description is a single,
                unambiguous string. */}
          {excerpt.length > 0 && (
            <p className="highlight-popover-excerpt visually-hidden" id="highlight-popover-excerpt">
              <span className="visually-hidden">Highlighted text:</span> {excerpt}
            </p>
          )}
          <div className="highlight-popover-note" hidden={!noteVisible}>
            {/* Issue #178 — the recovered-draft marker: visible (calm
                  quiet-line styling, the popover's saved-line register) and
                  announced through the existing persistent status region so a
                  screen reader hears that this session edits restored
                  writing. Cleared when the recovered text lands. */}
            {recoveredDraft && (
              <p className="highlight-popover-recovered">{NOTE_RECOVERED_DRAFT_COPY}</p>
            )}
            <label className="visually-hidden" htmlFor="highlight-popover-textarea">
              Note
            </label>
            <textarea
              id="highlight-popover-textarea"
              className="highlight-popover-textarea"
              value={noteText}
              ref={textareaRef}
              placeholder="Write a note…"
              onChange={(e) => {
                if (activeId) {
                  // A new edit after a failed dismissal is a decision to
                  // stay — Retry no longer completes the interrupted close.
                  dismissalPendingRef.current = false;
                  updateNote(activeId, e.currentTarget.value);
                }
              }}
              onKeyDown={(e) => {
                // Cmd/Ctrl+Enter saves and closes (the guarded Done path:
                // the awaited flush must land before the close — no edit
                // lost, no close that implies a save that failed). Plain
                // Enter/Shift+Enter keep native textarea behavior.
                // The isComposing guard keeps the shortcut from firing when
                // Enter CONFIRMS an IME composition (the confirming keyDown
                // reports isComposing=true — save-and-close mid-composition
                // would discard the in-flight text).
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void requestDismissRef.current();
                }
              }}
              rows={1}
              // Keep native showModal from opening the mobile keyboard on
              // ordinary mark activation. Explicit note entry still focuses
              // writing immediately; the field joins tab order after open.
              inert={openPopoverFor === null && panelFor !== activeId}
              // While the inline delete confirmation is open the note stays
              // in view but read-only: the reader sees exactly what Delete
              // removes, and Keep returns the same text, editable again.
              readOnly={isConfirm}
              disabled={isUnresolved}
            />
          </div>
          <div className="annotation-panel-organization">
            <HighlightSlotEntry
              key={`${activeId}-${session}`}
              compact
              slots={highlightSlots}
              bases={bases}
              onApply={(slot) => applyHighlightSlot(resolved.record.id, slot)}
              // Issue #198 — absent without a Settings to open.
              slotsFull={slotEditing?.atMax}
              onEditSlots={slotEditing ? () => void dismissThen(slotEditing.editSlots) : undefined}
              onNewSlot={
                slotEditing
                  ? () => {
                      const highlightId = resolved.record.id;
                      void dismissThen(
                        () =>
                          void slotEditing.newSlot(
                            () => Promise.resolve(highlightId),
                            applyHighlightSlot,
                          ),
                      );
                    }
                  : undefined
              }
            />
          </div>
          {/* Issue #262 — the ONE tags line: chips first, + Tag (or, once
              pressed, the field in its place) after the last chip. It wraps
              only when the chips don't fit, and is always mounted so the
              placement observer re-pins the panel as it grows. */}
          <div
            ref={tagsLineRef}
            className="annotation-panel-tags-line"
            onBlur={(event) => {
              // Focus leaving the line closes an empty field. Blur never
              // commits and never discards: uncommitted text keeps the field
              // open for the reader to finish or clear.
              if (!tagFieldOpenRef.current) return;
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              if (tagDraftIsEmpty()) closeTagField(false);
            }}
          >
            {/* role="list" keeps list semantics through display: contents
                (the chips join the line's own wrapping flow). */}
            <ul
              className="annotation-panel-tags"
              role="list"
              aria-label="Highlight tags"
              ref={pillRowRef}
              hidden={highlightTags.length === 0}
            >
              {highlightTags.map((name, index) => (
                <li key={name} className="annotation-panel-tag">
                  <span className="annotation-panel-tag-text">{name}</span>
                  <button
                    type="button"
                    className="annotation-panel-tag-remove"
                    aria-label={`Remove tag ${name}`}
                    onClick={() => removeTag(index)}
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
            {tagFieldOpen ? (
              <div ref={tagFieldRef} className="annotation-panel-tag-field">
                <TagEntry
                  key={`${activeId}-${session}`}
                  recordId={resolved.record.id}
                  tags={highlightTags}
                  saveTags={(next) => updateHighlightTags(resolved.record.id, next)}
                  inputId="highlight-tags-input"
                  // Escape clears typed text first (the list goes with it);
                  // the next Escape closes the field (handleDialogKeyDown).
                  clearDraftOnEscape
                  showSelectedChips={false}
                  focusOnMount
                  syncTags
                  hideLegend
                  placeSuggestions={placeTagSuggestions}
                />
              </div>
            ) : (
              <button
                ref={addTagRef}
                type="button"
                className="highlight-controls-button annotation-panel-add-tag"
                aria-label="Add tag"
                onClick={() => setTagFieldOpen(true)}
              >
                <PlusIcon />
                Tag
              </button>
            )}
          </div>
          <StatusRegion>
            {deleteFailed && <p>{DELETE_FAILED_COPY}</p>}
            {tagRemoveFailed && <p>{TAG_REMOVE_FAILED_COPY}</p>}
          </StatusRegion>
          <div
            className="highlight-controls-actions annotation-panel-footer"
            role="group"
            aria-label="Highlight controls"
          >
            {isConfirm ? (
              // The inline delete confirmation: the action row itself asks,
              // so the note, color and tags stay in view and the panel
              // keeps its size. Reachable only with a nonempty note, so the
              // question names the note (the cascade-honest register of
              // issue #174). The excerpt describes the group, so focus
              // arriving on Keep announces the question with its passage
              // (issue #175).
              <div
                className="annotation-panel-confirm highlight-popover-confirm"
                role="group"
                aria-labelledby="highlight-popover-confirm-prompt"
                aria-describedby={excerpt.length > 0 ? "highlight-popover-excerpt" : undefined}
              >
                <p
                  id="highlight-popover-confirm-prompt"
                  className="highlight-popover-confirm-prompt"
                >
                  Delete highlight and note?
                </p>
                <div className="annotation-panel-confirm-actions">
                  {noteSavePhase === "error" && (
                    <BusyButton
                      className="btn btn-quiet highlight-popover-retry"
                      busy={working}
                      onClick={() => void handleRetry()}
                    >
                      Retry
                    </BusyButton>
                  )}
                  {/* Non-destructive default focus (Pitfall 8 — mirrors
                      WipeConfirm): an accidental Enter keeps the highlight. */}
                  <button
                    type="button"
                    className="btn btn-quiet highlight-popover-cancel"
                    disabled={working}
                    onClick={keepHighlight}
                    data-initial-focus
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    className="btn btn-destructive highlight-popover-destructive"
                    onClick={() => void performDelete()}
                    disabled={working}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              /* Two pinned groups: Copy + Delete at the inline start, Add
                 note + Done at the inline end. Add note leaving (writing
                 opened) leaves its gap empty — no other control moves. */
              <div className="annotation-panel-footer-start">
                {/* Issue #258 — Copy and Adjust are icon-only (each name
                    floats on hover/focus) so the 380px footer keeps one row
                    with Adjust added; Delete keeps its caption. */}
                <ActionButton
                  label="Copy highlight"
                  text="Copy"
                  icon={copyStatus.phase === "copied" ? <CheckIcon /> : <CopyIcon />}
                  tip={copyStatus.phase === "copied" ? "Copied" : undefined}
                  compact
                  className="annotation-panel-copy"
                  shortcut="C"
                  keyshortcuts="C Shift+C"
                  disabled={working}
                  onActivate={() => void handleCopy()}
                />
                {/* Issue #258 — Adjust closes the panel the normal way (the
                    guarded dismissal saves the note first), then the
                    highlight enters adjusting in the reading. Only a placed
                    highlight on a reading surface can be adjusted. */}
                {adjustAvailable && !isUnresolved && (
                  <ActionButton
                    label="Adjust highlight"
                    text="Adjust"
                    icon={<AdjustIcon />}
                    compact
                    className="annotation-panel-adjust"
                    shortcut="A"
                    disabled={working}
                    onActivate={() => {
                      const highlightId = resolved.record.id;
                      void dismissThen(() => beginAdjusting(highlightId));
                    }}
                  />
                )}
                <ActionButton
                  label="Delete highlight"
                  text="Delete"
                  icon={<TrashIcon />}
                  className="annotation-panel-delete"
                  shortcut="D"
                  keyshortcuts="D Delete"
                  buttonRef={deleteButtonRef}
                  disabled={working}
                  onActivate={() => {
                    setDeleteFailed(false);
                    if (hasNoteContent(noteText)) setConfirmDeleteFor(activeId);
                    else void performDelete();
                  }}
                />
              </div>
            )}
            {/* Success belongs to the modal's live region: the article-level
                announcement is inert while showModal keeps the editor open.
                Always mounted; while confirming, only the honest failure
                line speaks (the confirmation fills the row). */}
            <StatusRegion>
              {recoveredDraft && (
                <span className="visually-hidden">{NOTE_RECOVERED_DRAFT_COPY}</span>
              )}
              {noteSavePhase === "error" && <p>{NOTE_SAVE_FAILED_COPY}</p>}
              {!isConfirm && working && <p className="highlight-popover-saved">Saving…</p>}
              {!isConfirm && copyStatus.phase === "copied" && (
                <p key={copyStatus.attempt} className="visually-hidden">
                  {COPY_OK_COPY}
                </p>
              )}
              {!isConfirm && copyStatus.phase === "failed" && (
                <p key={copyStatus.attempt}>{COPY_FAILED_COPY}</p>
              )}
            </StatusRegion>
            {!isConfirm && (
              <div className="annotation-panel-footer-end">
                {!noteVisible && (
                  <ActionButton
                    label="Add note"
                    text="Note"
                    icon={<EditIcon />}
                    align="end"
                    className="annotation-panel-add-note"
                    shortcut="N"
                    onActivate={revealNote}
                  />
                )}
                {noteSavePhase === "error" && (
                  <BusyButton
                    className="highlight-controls-button highlight-popover-retry"
                    busy={working}
                    onClick={() => void handleRetry()}
                  >
                    Retry
                  </BusyButton>
                )}
                <BusyButton
                  className="highlight-controls-button highlight-popover-done"
                  busy={working}
                  onClick={() => void requestDismissRef.current()}
                >
                  Done
                </BusyButton>
              </div>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
