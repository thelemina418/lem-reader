// src/reader/annotations/HighlightEntry.tsx
// One highlight in Highlights and notes (CONTEXT.md): the passage as plain
// text with a small slot-colored marker, its note and its annotation tags.
// The entry itself goes to the passage; Copy and Edit sit at its end.
//
// Pitfall 8: every quote, note and tag renders as React text. NEVER raw HTML.
import { memo } from "react";
import { hasNoteContent } from "../../annotations/noteText";
import { quoteText } from "../../annotations/skips";
import { customHighlightTint, type HighlightTintBases } from "../../settings/highlightTint";
import { CheckIcon, CopyIcon, EditIcon, JumpToArticleIcon, TrashIcon } from "../../ui/icons";
import type { ResolvedHighlight } from "./useAnnotationState";
import { matchRuns, quoteDisplay } from "./highlightsAndNotesModel";

const ARIA_EXCERPT_CHARS = 60;

/** Issue #234 (ADR 0027) — a highlight Printed pages can't draw exactly. */
export const NOT_SHOWN_ON_PRINTED_PAGE = "Not shown on the printed page";

export function isUnplaced(h: ResolvedHighlight): boolean {
  return h.status === "ambiguous" || h.status === "orphan";
}

export function Runs({ text, query }: { text: string; query: string }) {
  return (
    <>
      {matchRuns(text, query).map((run, i) =>
        run.match ? (
          <mark key={i} className="hn-match">
            {run.text}
          </mark>
        ) : (
          run.text
        ),
      )}
    </>
  );
}

/** A highlight's color for a small mark: a class for a named color, or the
 *  derived tint of a custom one. */
export function markColor(
  h: ResolvedHighlight,
  bases?: HighlightTintBases,
): { className: string; style?: React.CSSProperties } {
  const tint = customHighlightTint(h.record.customColor, bases);
  return tint === undefined
    ? { className: `hn-color-${h.record.color ?? "default"}` }
    : { className: "", style: { "--hn-color": tint } as React.CSSProperties };
}

export interface HighlightEntryActions {
  onGo: (h: ResolvedHighlight) => void;
  onOpen: (h: ResolvedHighlight) => void;
  onDelete: (h: ResolvedHighlight) => void;
  onCopy: (h: ResolvedHighlight, format: "plain" | "markdown") => void;
  onMenu: (h: ResolvedHighlight, at: { x: number; y: number }, opener: HTMLElement) => void;
}

interface HighlightEntryProps {
  highlight: ResolvedHighlight;
  /** False for another chapter's highlight: it can be read, copied and gone
   *  to, and is edited or deleted in its own chapter. */
  local: boolean;
  /** 1-based number of the slot it looks like; null when none. */
  slotNumber: number | null;
  /** "You are here" sits just before (or, for the last entry, after) it. */
  here: "before" | "after" | null;
  query: string;
  current: boolean;
  onPage: boolean;
  /** Issue #234 — Printed pages are up and this highlight isn't drawn. */
  notShownOnPrintedPage: boolean;
  /** What the last copy of this entry came to, for a moment. */
  copyResult: string | null;
  tintBases?: HighlightTintBases;
  actionsRef: React.RefObject<HighlightEntryActions>;
}

export const HighlightEntry = memo(function HighlightEntry({
  highlight: h,
  local,
  slotNumber,
  here,
  query,
  current,
  onPage,
  notShownOnPrintedPage,
  copyResult,
  tintBases,
  actionsRef,
}: HighlightEntryProps) {
  const quote = quoteDisplay(quoteText(h.record));
  const noteText = (h.note?.text ?? "").trim();
  const hasNote = hasNoteContent(noteText);
  const tags = h.record.tags ?? [];
  const unplaced = isUnplaced(h);
  const color = markColor(h, tintBases);
  const ariaQuote =
    quote.length > ARIA_EXCERPT_CHARS ? `${quote.slice(0, ARIA_EXCERPT_CHARS)}…` : quote;
  const ariaLabel = unplaced
    ? `${ariaQuote}. This highlight can't be located, so going to it is disabled.`
    : `Go to highlight: ${ariaQuote}${hasNote ? `; note: ${noteText.slice(0, ARIA_EXCERPT_CHARS)}` : ""}${
        tags.length > 0 ? `; tags: ${tags.join(", ")}` : ""
      }${onPage ? "; on this page" : ""}${notShownOnPrintedPage ? `; ${NOT_SHOWN_ON_PRINTED_PAGE.toLowerCase()}` : ""}`;
  return (
    <li
      className="hn-entry drawer-item"
      data-highlight-id={h.record.id}
      data-local={local ? "" : undefined}
      data-on-page={onPage ? "" : undefined}
      aria-current={current ? "true" : undefined}
      data-here={here ?? undefined}
    >
      {here === "before" && <HereDivider />}
      {/* The right-click menu repeats the entry's own keys and buttons. */}
      <div
        className="hn-entry-body"
        onContextMenu={(event) => {
          event.preventDefault();
          const jump = event.currentTarget.querySelector<HTMLElement>(".hn-jump")!;
          // The keyboard's menu key has no pointer position: use the entry's.
          const rect = jump.getBoundingClientRect();
          const keyboard = event.clientX === 0 && event.clientY === 0;
          actionsRef.current.onMenu(
            h,
            keyboard
              ? { x: rect.left + 24, y: rect.top + 24 }
              : { x: event.clientX, y: event.clientY },
            jump,
          );
        }}
      >
        <button
          type="button"
          className="hn-jump drawer-entry"
          aria-label={ariaLabel}
          aria-keyshortcuts={local && !unplaced ? "C Shift+C D Delete" : "C Shift+C"}
          disabled={unplaced}
          onClick={(event) => {
            // WebKit does not focus a button on a mouse click; focus stays in
            // the list either way (ADR 0025), so arrows continue from here.
            event.currentTarget.focus({ preventScroll: true });
            actionsRef.current.onGo(h);
          }}
        >
          <span
            className={`hn-slot ${color.className}`}
            style={color.style}
            data-unplaced={unplaced ? "" : undefined}
          >
            {slotNumber}
          </span>
          <span className="hn-text">
            <span className="hn-quote">
              <Runs text={quote} query={query} />
            </span>
            {unplaced && (
              <span className="hn-flag">
                {h.status === "ambiguous"
                  ? "Couldn't find a unique match. The passage may have changed."
                  : "Couldn't relocate this highlight. The passage may have changed."}
              </span>
            )}
            {!unplaced && notShownOnPrintedPage && (
              <span className="hn-flag">{NOT_SHOWN_ON_PRINTED_PAGE}.</span>
            )}
            {hasNote && (
              <span className="hn-note">
                <Runs text={noteText} query={query} />
              </span>
            )}
            {(onPage || tags.length > 0) && (
              <span className="hn-meta">
                {onPage && <span className="hn-on-page">On this page</span>}
                {tags.map((tag) => (
                  <span key={tag} className="hn-tag">
                    <Runs text={tag} query={query} />
                  </span>
                ))}
              </span>
            )}
          </span>
          {!unplaced && <JumpToArticleIcon className="hn-go" />}
        </button>
        <div className="hn-actions">
          <button
            type="button"
            className="hn-action hn-copy"
            aria-label={`Copy highlight: ${ariaQuote}`}
            title="Copy (C)"
            onClick={(event) => {
              event.currentTarget.focus();
              actionsRef.current.onCopy(h, "plain");
            }}
          >
            {copyResult !== null && copyResult.startsWith("Copied") ? <CheckIcon /> : <CopyIcon />}
          </button>
          {unplaced ? (
            <button
              type="button"
              className="hn-action drawer-entry-action-delete"
              aria-label={`Delete highlight: ${ariaQuote}`}
              title="Delete"
              onClick={(event) => {
                event.currentTarget.focus();
                actionsRef.current.onDelete(h);
              }}
            >
              <TrashIcon />
            </button>
          ) : (
            local && (
              <button
                type="button"
                className="hn-action hn-open"
                aria-label={`Edit highlight: ${ariaQuote}`}
                title="Edit"
                onClick={(event) => {
                  // Safari pointer clicks do not focus buttons: capture it so
                  // the annotation panel returns here when it closes.
                  event.currentTarget.focus();
                  actionsRef.current.onOpen(h);
                }}
              >
                <EditIcon />
              </button>
            )
          )}
          {/* Decorative: the host announces the outcome. */}
          {copyResult !== null && (
            <span className="hn-copy-tip" aria-hidden="true">
              {copyResult}
            </span>
          )}
        </div>
      </div>
      {here === "after" && <HereDivider />}
    </li>
  );
});

export function HereDivider() {
  return (
    <div className="hn-here" role="separator" aria-label="You are here">
      <span className="hn-here-label" aria-hidden="true">
        You are here
      </span>
    </div>
  );
}
