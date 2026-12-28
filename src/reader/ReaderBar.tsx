// src/reader/ReaderBar.tsx
// Issue #212 — the reader bar (CONTEXT.md "Reader bar"): the band at the
// top of the reading view. It holds the way back, the reading's title with
// Reading details beside it (the pencil), and the reading tools — Contents,
// Highlights and notes, read-aloud, the Correction view toggle (opt-in),
// the reading-mode toggle, Add to list (issue #246) and Full page. Reading
// tools live with the
// reading; the Settings gear stays where it lives everywhere else, in the
// app's header — the bar carries its own gear only in Full-page reading,
// where the header has left.
//
// Its look is the reader's choice (Settings → Appearance → Reader bar):
// "page" (the default) sets the bar on the reading area's own ground in the
// paper voice, the title and the tools aligned with the text column (the
// title at its start edge, the tools at its end edge); "band" keeps the
// enamel board of the app's header with the tools at the window's end.
//
// Geometry: one 48px row (--reader-bar-size), sticky under the app header,
// so it never moves while reading. Its height is part of every reader budget
// (--top-chrome-h in app.css): the paginated page height, the progress
// ribbon's seat, the page indicator and the scrolling reading line all
// clear it, and nothing about the bar changes with the page. In Full-page
// reading it leaves the budgets and floats over the page, shown on reveal
// with the way out and the page-turn controls.
//
// Narrow bars (below 640px) keep the phone overflow of the band before it:
// Contents, Highlights and notes, the "More reading tools" disclosure and the
// reading mode stay in the row beside the back arrow and the
// pencil (the title steps out below 480px, where the row has no room left
// for it); read-aloud, the Correction view toggle, Add to list and Full page
// fold into a
// board-voiced panel under the bar, each named beside its icon. From 640px
// up the overflow wrapper is display:contents and every tool sits inline.
//
// On a band the bar speaks the board voice of the app's header (DESIGN.md:
// enamel boards own all chrome): the same icon-button treatment, the lit
// brass for pressed or open tools, and the lit metal focus ring. On the
// page it speaks the paper voice: ink-soft glyphs, the accent for pressed or
// open tools, the paper focus ring.

import { useEffect, useId, useRef, useState } from "react";
import { useSettings } from "../settings/SettingsContext";
import { BackToLibrary } from "./BackToLibrary";
import { ModeToggle } from "./ModeToggle";
import { CorrectionViewToggle } from "./CorrectionViewToggle";
import { readerBarLook } from "./readerBarLook";
import {
  ContentsIcon,
  PrintedPagesIcon,
  EditIcon,
  FullPageIcon,
  GearIcon,
  ListAddIcon,
  MoreIcon,
  ReadAloudIcon,
  HighlighterIcon,
} from "../ui/icons";

export type ReadAloudEntry = "hidden" | "idle" | "active";

interface ReaderBarProps {
  /** The reading's effective title (reader override ?? canonical). */
  title: string;
  /** App's in-app navigation flag (BackToLibrary's history choice). */
  hasAppHistory: boolean;
  /** Reading details: the pencil's aria-expanded, and its toggle. */
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** Contents: the trigger's aria-expanded (no popup hint — the panel is a
   * non-modal popover, never a dialog), and its toggle. */
  tocOpen: boolean;
  onToggleToc: () => void;
  /** Highlights and notes: the drawer's open state, its toggle, and the
   * count shown as a badge and spoken in the name. */
  drawerOpen: boolean;
  /** ADR 0025 — true while Highlights and notes would dock in the margin
   *  (a non-modal region, so the button announces no dialog). */
  annotationsDock?: boolean;
  onToggleAnnotations: () => void;
  annotationCount: number;
  /** The reading-mode toggle (ArticleView's anchor-capturing path, shared
   * with the M shortcut). */
  onToggleMode: () => void;
  /** Spec #68 / issue #70 — the Correction view: up or not, and the ONE
   * enter/leave path the C shortcut shares. */
  correctionViewActive: boolean;
  onToggleCorrectionView: () => void;
  /** Issue #234 (ADR 0027) — Printed pages, offered while they are on for
   * this PDF: up or not, and the enter/leave path. Absent otherwise. */
  printedPages?: { active: boolean; onToggle: () => void };
  /** "hidden" when read-aloud is off or speech is unavailable; "idle" /
   * "active" drive aria-pressed. */
  readAloudEntry: ReadAloudEntry;
  onToggleReadAloud: () => void;
  /** Issue #195 — enter Full-page reading (the F shortcut's path). The
   * button hides while the mode is on: the ✕ beside it is the way out. */
  onToggleFullPage: () => void;
  /** Settings (Full-page reading only — the header's gear is the one seat
   * otherwise): the gear's aria-expanded, and the opener. */
  settingsOpen: boolean;
  onOpenSettings: () => void;
  /** Issue #246 — Add to list: the dialog's open state, and its opener. */
  addToListOpen?: boolean;
  onAddToList?: () => void;
}

export function ReaderBar({
  title,
  hasAppHistory,
  detailsOpen,
  onToggleDetails,
  tocOpen,
  onToggleToc,
  drawerOpen,
  annotationsDock = false,
  onToggleAnnotations,
  annotationCount,
  onToggleMode,
  correctionViewActive,
  onToggleCorrectionView,
  printedPages,
  readAloudEntry,
  onToggleReadAloud,
  onToggleFullPage,
  settingsOpen,
  onOpenSettings,
  addToListOpen = false,
  onAddToList,
}: ReaderBarProps) {
  const { settings } = useSettings();
  // The narrow bar's overflow ("More reading tools"). Below 640px CSS shows
  // the disclosure and folds the tools into a panel under the bar; at 640px+
  // the wrapper is display:contents and this state is inert.
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsToggleRef = useRef<HTMLButtonElement>(null);
  const toolsPanelId = useId();
  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!toolsRef.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    const onHashChange = () => setToolsOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [toolsOpen]);
  // Entering or leaving the Correction view closes the panel AFTER the view
  // state lands: while the view is up its pressed toggle shows inline in
  // the narrow bar (the view's only exit besides C), so focus on it
  // survives; leaving folds it again and the route refocuses the
  // disclosure.
  useEffect(() => {
    setToolsOpen(false);
  }, [correctionViewActive]);
  // True only while the overflow is a real disclosure (the toggle renders
  // below 640px); at wider widths the tools are inline and nothing folds.
  const toolsFolded = () => toolsToggleRef.current?.offsetParent != null;
  // A tool that changes the page (read aloud, full page) closes the panel; focus stays in the bar on the disclosure, never on
  // <body>.
  const closeToolsToToggle = () => {
    if (!toolsFolded()) return;
    setToolsOpen(false);
    toolsToggleRef.current?.focus();
  };
  const formattedCount = new Intl.NumberFormat(navigator.language).format(annotationCount);
  return (
    <section
      className="reader-bar"
      aria-label="Reader bar"
      data-look={readerBarLook(settings.readerBarLook)}
    >
      {/* The way back's own box: on the page it is the margin beside the
          column, and its label folds to the arrow when that margin is too
          narrow to hold it (a container query, app.css). */}
      <div className="reader-bar-way-back">
        <BackToLibrary hasAppHistory={hasAppHistory} />
      </div>
      {/* The column: the title, the pencil and the tools. On the page it is
          the text column's own measure, centered as the text is, so the
          title starts and the tools end where the lines of text do. */}
      <div className="reader-bar-column">
        <div className="reader-bar-start">
          {/* The title as the bar's running head. aria-hidden: the article's
            h1 is the one heading and the screen-reader landing; this is its
            visual double, like the paginated title page. */}
          <p className="reader-bar-title" aria-hidden="true">
            {title}
          </p>
          {/* Reading details (CONTEXT.md) beside the title it edits: the
            article's tags and display details in one modal dialog
            (ArticleView mounts it). */}
          <button
            type="button"
            className="btn btn-icon details-trigger"
            onClick={(event) => {
              // The dialog restores focus to the button it captured on open;
              // WebKit does not focus a clicked button.
              event.currentTarget.focus();
              onToggleDetails();
            }}
            aria-label="Edit reading details"
            aria-haspopup="dialog"
            aria-expanded={detailsOpen}
          >
            <EditIcon />
          </button>
        </div>
        <div className="reader-bar-tools">
          <button
            type="button"
            className="btn btn-icon toc-trigger"
            onClick={onToggleToc}
            aria-label="Table of contents"
            aria-expanded={tocOpen}
          >
            <ContentsIcon />
          </button>
          <button
            type="button"
            className="btn btn-icon annotations-trigger"
            onClick={(event) => {
              // macOS WebKit does not move focus to a <button> on click: the
              // drawer's open-time trigger capture would read <body>, and its
              // close-time focus restore would land there.
              event.currentTarget.focus();
              onToggleAnnotations();
            }}
            aria-label={
              annotationCount > 0
                ? `Highlights and notes, ${formattedCount}`
                : "Highlights and notes"
            }
            aria-haspopup={annotationsDock ? undefined : "dialog"}
            aria-expanded={drawerOpen}
          >
            <HighlighterIcon />
            {annotationCount > 0 && (
              <span className="annotations-trigger-badge" aria-hidden="true">
                {formattedCount}
              </span>
            )}
          </button>
          {/*
          The folding tools share one wrapper. At 640px+ it is
          display:contents and the tools sit inline in DOM order. Below
          640px they fold behind a "More reading tools" disclosure: a plain
          disclosure button (aria-expanded + aria-controls, the Menu
          precedent — no ARIA menu roles; the tools stay ordinary buttons
          with their own pressed/expanded state). The panel drops under the
          bar, out of flow; Escape returns focus to the disclosure.
        */}
          <div
            ref={toolsRef}
            className="reader-bar-overflow"
            data-open={toolsOpen ? "true" : "false"}
            onKeyDown={(event) => {
              if (event.key === "Escape" && toolsOpen) {
                event.stopPropagation();
                setToolsOpen(false);
                toolsToggleRef.current?.focus();
              }
            }}
            onBlur={(event) => {
              if (!toolsOpen) return;
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || event.currentTarget.contains(next)) return;
              // Focus moving into a popover/dialog the panel opened keeps the
              // panel up for the focus return.
              if (next.closest("[popover], dialog")) return;
              setToolsOpen(false);
            }}
          >
            <button
              ref={toolsToggleRef}
              type="button"
              className="btn btn-icon reader-bar-overflow-toggle"
              aria-label="More reading tools"
              aria-expanded={toolsOpen}
              aria-controls={toolsPanelId}
              onClick={(event) => {
                event.currentTarget.focus();
                setToolsOpen((open) => !open);
              }}
            >
              <MoreIcon />
            </button>
            <div id={toolsPanelId} className="reader-bar-overflow-panel">
              {/* Read aloud: pressed while a session exists; pressing again
                stops it. The transport appears at the bottom only while a
                session runs. */}
              {readAloudEntry !== "hidden" && (
                <button
                  type="button"
                  className="btn btn-icon readaloud-trigger"
                  aria-label="Read aloud"
                  aria-pressed={readAloudEntry === "active"}
                  onClick={() => {
                    // No focus call: starting speech never moves focus (the
                    // read-aloud no-focus-movement rule).
                    onToggleReadAloud();
                    closeToolsToToggle();
                  }}
                >
                  <ReadAloudIcon />
                </button>
              )}
              {/* Spec #68 / issue #70 — opt-in (Settings → Reading →
                Corrections); always shown while the view is up, so the way
                out stays visible when the reader came in by C. While the
                view is up the mode toggle is disabled: the view is not a
                reading mode, and on narrow bars it steps out of the row for
                the pressed toggle (app.css). */}
              {((settings.showCorrectionButton ?? false) || correctionViewActive) && (
                <CorrectionViewToggle
                  active={correctionViewActive}
                  onToggle={onToggleCorrectionView}
                />
              )}
              {/* Issue #246 — Add to list: the reading being read (the
                chapter, when one is) joins a list. Folds with the other
                occasional tools on narrow bars. */}
              {onAddToList !== undefined && (
                <button
                  type="button"
                  className="btn btn-icon add-to-list-trigger"
                  aria-label="Add to list"
                  aria-haspopup="dialog"
                  aria-expanded={addToListOpen}
                  title="Add to list"
                  onClick={(event) => {
                    // WebKit does not focus a clicked button; the dialog
                    // returns focus to the control it captured on open.
                    event.currentTarget.focus();
                    onAddToList();
                  }}
                >
                  <ListAddIcon />
                </button>
              )}
              {/* Issue #195 — Full page (CONTEXT.md "Full-page reading"). It
                only enters: while the mode is on CSS hides it and the ✕
                that takes its place, F and Escape leave. */}
              <button
                type="button"
                className="btn btn-icon full-page-toggle"
                aria-label="Full page"
                aria-keyshortcuts="F"
                title="Full page: hide the header and fill the screen (F)"
                onClick={() => {
                  closeToolsToToggle();
                  onToggleFullPage();
                }}
              >
                <FullPageIcon />
              </button>
            </div>
          </div>
          {/* The reading mode closes the row at every width. The gear beside
            it renders only in Full-page reading (app.css): the app header,
            Settings' one seat on every surface, has left the screen there. */}
          {/* Issue #234 — Printed pages sit beside the reading mode they
            step out of, never folded away: pressed, it is the view's way
            back to the text. While they are up the mode toggle is disabled
            (they are not a reading mode). */}
          {printedPages && !correctionViewActive && (
            <button
              type="button"
              className="btn btn-icon printed-pages-toggle"
              aria-label="Printed pages"
              aria-pressed={printedPages.active}
              title={
                printedPages.active
                  ? "Printed pages: back to the text"
                  : "Printed pages: see this PDF as it was laid out"
              }
              onClick={(event) => {
                event.currentTarget.focus();
                printedPages.onToggle();
              }}
            >
              <PrintedPagesIcon />
            </button>
          )}
          <ModeToggle
            mode={settings.readingMode}
            onToggle={onToggleMode}
            disabled={correctionViewActive || printedPages?.active === true}
          />
          <button
            type="button"
            className="btn btn-icon gear-button reader-bar-settings"
            onClick={(event) => {
              event.currentTarget.focus();
              onOpenSettings();
            }}
            aria-label="Reading settings"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
          >
            <GearIcon />
          </button>
        </div>
      </div>
    </section>
  );
}
