// src/reader/annotations/AnnotationsDrawer.tsx
// Phase 5 Plan 05-03 — native `<dialog>` slide-over list of highlights + notes
// in reading order (D5-09, ANNO-03/04).
//
// Reuses the D2-01 native <dialog>/showModal pattern from SettingsPanel VERBATIM
// (Pitfall 1 — capture activeElement on open, triggerRef.current?.focus() on
// close; explicit focus on first control after showModal for WebKit). Sibling
// of .settings-panel — same sheet geometry (near-full-width <640px; ~400px
// ≥640px; ::backdrop covers the article; free focus-trap + Esc + inert backdrop).
//
// Contents (UI-SPEC §Interaction 30): header row (title + × close) + body. The
// body is an `<ol>` of entries in reading order (grapheme start offset ascending
// — D5-09 canonical order, no sort/filter for MVP) OR the empty-state card.
// Each entry is a `<button class="drawer-entry">` (whole-row jump affordance —
// A11Y-07) with sibling Edit note / Delete text buttons OUTSIDE the jump button
// so they don't trigger navigation.
//
// Ambiguous/orphan entries (D5-04): jump button disabled (never navigates —
// ANNO-07); a visually-hidden note in the aria-label explains why. Edit disabled;
// Delete stays enabled.
//
// Reduced motion (A11Y-06): the drawer appears/disappears as an instant
// show/hide (the global prefers-reduced-motion gate disables the slide). No
// transition/animation property on any drawer selector.
//
// Pitfall 8: excerpts + notes render as React text children. NEVER raw HTML.
import { effectiveZoom } from "./anchorPosition";
import { ArticleNotes } from "./ArticleNotes";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useHighlightOverlay } from "./HighlightOverlay";
// Plan 19-02 (D19-10) — the excerpt derivation routes through the ONE
// shared pure helper (first fragment + calm ellipsis for spans).
import { firstFragmentExcerpt } from "../../annotations/excerpt";
// Issue #174 — the ONE "does this note carry written content?" predicate.
// The drawer's note preview + jump aria-label ride it too (the ReviewView
// preview gate already does): a whitespace-only note is treated as absent
// everywhere a NOTE PRESENCE decision is made, not just at delete time.
import { hasNoteContent } from "../../annotations/noteText";
import { CloseIcon, DownloadIcon, EditIcon, ReviewListIcon, TrashIcon } from "../../ui/icons";
import { ActionButton } from "../../ui/ActionButton";
// Issue #98 (decision #96) — the ONE polite status-region primitive (the
// drawer's no-content state renders through it).
import { StatusRegion } from "../../ui/StatusRegion";

/** Truncation limits for drawer entries (UI-SPEC §Interaction 30). */
const EXCERPT_MAX_CHARS = 120;
const NOTE_MAX_CHARS = 200;

/** Plan 19-02 — serves NOTE previews only (every quote.exact excerpt site
 * derives through the shared firstFragmentExcerpt helper instead). */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "\u2026";
}

export interface AnnotationsDrawerProps {
  /** Whether the drawer is open (controlled by App, same pattern as SettingsPanel). */
  open: boolean;
  articleId: string;
  /** Close the drawer (App's setter — called on Esc / scrim / × / navigate-back). */
  onClose: () => void;
  /**
   * D5-11 navigate-back: invoked when the reader taps a RESOLVED entry's jump
   * button. ArticleView implements the offset → block → page/scroll → focus
   * pipeline (D4-10/D4-11 anchor machinery in reverse).
   */
  onNavigate: (highlightId: string) => void;
  /**
   * Open the writing-only note editor on a highlight (after navigate-back,
   * or directly).
   */
  onEditNote: (highlightId: string) => void;
  /**
   * Issue #175 — the drawer's proportional delete (the issue #174 rules at
   * THIS button, no longer a detour through the editor): a noted highlight
   * opens the annotation panel's inline delete confirmation; a no-note highlight deletes
   * immediately. The route owns the write + the failure/focus contract.
   */
  onDelete: (highlightId: string) => void;
  /**
   * Plan 13-10 (G5): export this article's highlights — the per-article
   * PORT-03 action relocated INTO the drawer (highlight-scoped action in the
   * highlight-scoped surface). ArticleView owns the handler + the
   * visually-hidden announcement region; only the trigger moved.
   */
  onExportHighlights: () => void;
  /**
   * Plan 13-10 (G5): true while a download is in flight — disables the
   * export button (the ArticleView state, threaded in).
   */
  exportingHighlights: boolean;
  /**
   * Issue #76 (decision #72) — the per-article review entry: the href of
   * the URL-scoped review (#/highlights?article=<id>), template-built by
   * ArticleView from the validated record id. Rendered as an anchor NEXT TO
   * "Export highlights", hidden at 0 highlights (the gate IS the zero
   * state — one entry point per surface). Absent = never rendered.
   */
  reviewHref?: string;
}

export function AnnotationsDrawer({
  open,
  articleId,
  onClose,
  onNavigate,
  onEditNote,
  onDelete,
  onExportHighlights,
  exportingHighlights,
  reviewHref,
}: AnnotationsDrawerProps): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  const [editingArticleNote, setEditingArticleNote] = useState(false);
  // Capture the trigger (the annotations-trigger button in the header) on open
  // so the close listener can restore focus (Pitfall 1 — same discipline as
  // SettingsPanel).
  const triggerRef = useRef<HTMLElement | null>(null);

  // Focus restore deferred past the browser's own post-close restore. macOS
  // WebKit restores focus itself after a modal <dialog> closes — and when an
  // EDITABLE element (the article-note textarea) was focused during the
  // dialog's lifetime, that restore lands in a task after the close event
  // with <body> as its target, clobbering any restore done synchronously or
  // in the close-event handler (article-notes e2e, macOS-WebKit-only;
  // Chromium/Firefox/Linux-WebKit run no such late restore). Two frames put
  // our trigger restore last in every engine; the open guard keeps a stale
  // callback from stealing focus from a fast reopen.
  //
  // The restore only RECOVERS focus: it runs when focus was dropped to
  // <body> or is still inside the closed dialog. A close that hands focus
  // to a destination (navigate-back focuses the highlight's <mark> once
  // its jump settles) keeps it. Under load the two frames can outlast that
  // settle, and the trigger used to take focus back from the <mark> (Linux
  // WebKit, lem-reader #2 attempt 5, core-reading-flow).
  const restoreFocusAfterClose = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const dlg = ref.current;
        if (dlg?.open) return;
        const active = document.activeElement;
        const focusLost = !active || active === document.body || !!dlg?.contains(active);
        if (focusLost) triggerRef.current?.focus();
      });
    });
  }, []);

  const { highlights } = useHighlightOverlay();

  // Issue #103 — the entry actions read the LATEST handlers through a ref,
  // so the list below depends on the highlights alone. ArticleView
  // re-renders on every page turn and passes fresh inline handlers; with
  // the list rebuilt each time, a heavily annotated article spent about
  // half of every turn's render rebuilding this (usually closed) drawer.
  // Updated after commit (never written during render); the list only
  // reads it from event handlers, which always run after that.
  const actionsRef = useRef({ onNavigate, onEditNote, onDelete });
  useLayoutEffect(() => {
    actionsRef.current = { onNavigate, onEditNote, onDelete };
  });

  // Sort by reading order: grapheme start offset ascending (D5-09 canonical
  // order). Ambiguous/orphan entries use the stored hint position; confident
  // entries use the resolved position. Falls back to a large offset so
  // unresolved entries appear at the end if their position is null.
  const sorted = useMemo(
    () =>
      [...highlights].sort((a, b) => {
        const aStart =
          a.resolvedPosition?.start ?? a.record.position.start ?? Number.MAX_SAFE_INTEGER;
        const bStart =
          b.resolvedPosition?.start ?? b.record.position.start ?? Number.MAX_SAFE_INTEGER;
        return aStart - bStart;
      }),
    [highlights],
  );

  // Sync the `open` prop with the underlying <dialog> state (VERBATIM from
  // SettingsPanel L42-79 — Pitfall 1 + WebKit quirk).
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal();
      // Explicit focus on first focusable control (WebKit quirk — does not
      // auto-focus modal-dialog controls).
      const first =
        dlg.querySelector<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ) ?? dlg;
      first.focus();
    } else if (!open && dlg.open) {
      dlg.close();
      // Restore focus HERE as well as in the close listener below. WebKit
      // dispatches the `close` event synchronously inside close(), and this
      // effect runs after the listener effect's cleanup has detached the
      // handler — so a ×-button/scrim close could skip the restore entirely
      // and drop focus to <body> (article-notes e2e, webkit-only failure).
      // Chromium queues the event as a task, which is why the listener path
      // passed there. The listener keeps its own restore for the UA-initiated
      // cancel path (Esc closes the dialog without App flipping `open`).
      restoreFocusAfterClose();
    }
  }, [open, restoreFocusAfterClose]);

  // Register the `close` event listener (with cleanup). Restore focus to the
  // captured trigger (Pitfall 1).
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      onClose();
      restoreFocusAfterClose();
    };
    // A click whose target IS the dialog element itself is the dimmed
    // ::backdrop (padding: 0 + the .annotations-drawer-inner wrapper mean
    // the dialog border box == the visible sheet, so clicks on visible
    // content always target descendants). Route it through the SAME
    // onClose path as the × / Esc controls — App's open-prop flip owns
    // every close (never dlg.close() here; the 09-06 wedge lesson).
    const handleScrimClick = (e: MouseEvent) => {
      if (e.target === dlg && !editingArticleNote) onClose();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("click", handleScrimClick);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("click", handleScrimClick);
    };
  }, [onClose, editingArticleNote, restoreFocusAfterClose]);

  useEffect(() => {
    if (!open) return;
    const fitViewport = () => {
      const dialog = ref.current;
      if (!dialog) return;
      const zoom =
        effectiveZoom() * (Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
      dialog.style.maxHeight = `${(window.visualViewport?.height ?? window.innerHeight) / zoom - 16}px`;
      dialog.style.maxWidth = `${Math.min(420, (window.visualViewport?.width ?? window.innerWidth) / zoom - 16)}px`;
    };
    fitViewport();
    window.addEventListener("resize", fitViewport);
    window.visualViewport?.addEventListener("resize", fitViewport);
    return () => {
      window.removeEventListener("resize", fitViewport);
      window.visualViewport?.removeEventListener("resize", fitViewport);
    };
  }, [open]);

  // Issue #103 — built from the highlights alone (see actionsRef above):
  // a re-render that changes nothing the rows show reuses this element, so
  // React skips the whole list.
  const entryList = useMemo(
    () => (
      <ol className="drawer-list">
        {sorted.map((h) => {
          // Plan 19-02 (D19-10): excerpts derive from the FIRST FRAGMENT
          // of the stored quote via the shared pure helper — per-surface
          // caps unchanged (visible 120 / jump aria 60). Honesty rule: no
          // ellipsis on a complete single-fragment highlight.
          const excerpt = firstFragmentExcerpt(h.record.quote.exact, EXCERPT_MAX_CHARS);
          const ariaExcerpt = firstFragmentExcerpt(h.record.quote.exact, 60);
          const noteText = h.note?.text ?? "";
          const isUnresolved = h.status === "ambiguous" || h.status === "orphan";
          const flagText =
            h.status === "ambiguous"
              ? "Couldn't find a unique match"
              : h.status === "orphan"
                ? "Couldn't relocate this highlight"
                : null;
          // D5-04 explanatory body under the flag (UI-SPEC §Interaction
          // 30). Ambiguous: the passage may have changed; the reader can
          // still read the excerpt below or delete the highlight. Orphan
          // shares the same body — the flag text already distinguishes
          // the kind. Edit is disabled because the underlying anchor is
          // uncertain; Delete stays enabled (D5-04 — "delete is always
          // available").
          const unresolvedBody = isUnresolved
            ? "The passage may have changed. You can still read the highlighted text below or delete this highlight."
            : null;

          // Build the aria-label for the jump button (UI-SPEC §Copywriting).
          const ariaLabel = isUnresolved
            ? `Go to highlight: ${ariaExcerpt}. This highlight can't be located, so jumping is disabled.`
            : `Go to highlight: ${ariaExcerpt}${
                hasNoteContent(noteText) ? `; ${truncate(noteText, 60)}` : ""
              }`;

          return (
            <li key={h.record.id} className="drawer-item" data-highlight-id={h.record.id}>
              <button
                type="button"
                className="drawer-entry"
                aria-label={ariaLabel}
                disabled={isUnresolved}
                onClick={() => {
                  if (!isUnresolved) {
                    actionsRef.current.onNavigate(h.record.id);
                  }
                }}
              >
                <span className="drawer-entry-excerpt">{excerpt}</span>
                {flagText && <span className="drawer-entry-flag">{flagText}</span>}
                {unresolvedBody && <span className="drawer-entry-body">{unresolvedBody}</span>}
                {!flagText && hasNoteContent(noteText) && (
                  <span className="drawer-entry-note">{truncate(noteText, NOTE_MAX_CHARS)}</span>
                )}
              </button>
              <span className="drawer-entry-actions">
                {/* Issue #89 — the curation cluster rides the shared .btn
                  vocabulary (the .review-row-action register); the bare
                  .drawer-entry-action class stays as the e2e locator
                  hook. Delete hints its consequence on hover (the
                  shared destructive-hover rule in app.css). */}
                <ActionButton
                  label="Edit note"
                  icon={<EditIcon />}
                  className="drawer-entry-action"
                  onActivate={(event) => {
                    // Safari pointer clicks do not focus buttons by default.
                    // Capture this list action before opening the modal.
                    event.currentTarget.focus();
                    actionsRef.current.onEditNote(h.record.id);
                  }}
                  disabled={isUnresolved}
                />
                <ActionButton
                  label="Delete"
                  icon={<TrashIcon />}
                  className="drawer-entry-action drawer-entry-action-delete"
                  onActivate={(event) => {
                    event.currentTarget.focus();
                    actionsRef.current.onDelete(h.record.id);
                  }}
                />
              </span>
            </li>
          );
        })}
      </ol>
    ),
    [sorted],
  );

  const countFormatter = new Intl.NumberFormat(navigator.language);

  return (
    <dialog
      onCancel={(event) => {
        if (editingArticleNote) event.preventDefault();
      }}
      ref={ref}
      className="annotations-drawer"
      aria-labelledby="annotations-drawer-title"
    >
      <div className="annotations-drawer-inner">
        <div className="annotations-drawer-header" inert={editingArticleNote}>
          <h2 id="annotations-drawer-title">
            Highlights and notes
            {sorted.length > 0 && (
              <span className="annotations-drawer-count">
                {countFormatter.format(sorted.length)}
              </span>
            )}
          </h2>
          {/* Plan 13-10 (G5) — the relocated per-article Export button
              (09-05 D9-06/PORT-03). Reuses the generic .article-export-
              highlights quiet-button tokens; .annotations-drawer-export is
              the drawer-scoped hook. Disabled while a download is in
              flight; the result announces through ArticleView's
              visually-hidden live region (the handler stays there). */}
          {/* Issue #76 (decision #72) — the drawer's review entry: an
              anchor (native link semantics — the row-link precedent) to the
              URL-scoped review, gated at ≥ 1 highlight. Activation navigates
              (a real history push); the view swap unmounts the drawer.
              Issue #210 — the link names the destination ("Review
              annotations"): the scoped review defaults to All, so it
              surfaces this article's article notes alongside its highlights. */}
          {/* One header row: title, the two article-scoped actions as
              compact icon squares (named on hover, focus, and hold — the
              shared ActionButton), then close at the inline end. */}
          <div className="annotations-drawer-actions">
            {sorted.length > 0 && reviewHref !== undefined && (
              <ActionButton
                compact
                align="end"
                label="Review annotations"
                icon={<ReviewListIcon />}
                className="annotations-drawer-review"
                href={reviewHref}
              />
            )}
            <ActionButton
              compact
              align="end"
              label="Export highlights"
              icon={<DownloadIcon />}
              className="article-export-highlights annotations-drawer-export"
              onActivate={onExportHighlights}
              disabled={exportingHighlights}
            />
            <button
              type="button"
              className="btn btn-icon annotations-drawer-close"
              disabled={editingArticleNote}
              aria-label="Close highlights and notes"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {open && (
          <ArticleNotes
            key={articleId}
            articleId={articleId}
            onEditingChange={setEditingArticleNote}
          />
        )}

        <div inert={editingArticleNote}>
          {sorted.length === 0 ? (
            /* The no-content state (issue #98 — the ONE anatomy: outline-level
             title, here h3 in the drawer, + one sentence; no icons/buttons).
             Renders through the ONE StatusRegion primitive with the
             drawer's own class so the card geometry stays drawer-scoped. */
            <StatusRegion className="drawer-empty">
              <h3>No highlights yet</h3>
              <p>
                Select any text in the article to highlight it. You can add a note to any highlight,
                and come back here to find them.
              </p>
            </StatusRegion>
          ) : (
            entryList
          )}
        </div>
      </div>
    </dialog>
  );
}
