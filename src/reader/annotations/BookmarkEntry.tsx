// src/reader/annotations/BookmarkEntry.tsx
// One bookmark in Highlights and notes: the words that open its block, and
// its note. The entry goes to the place; Edit and Delete sit at its end.
import { memo } from "react";
import { BookmarkIcon, EditIcon, JumpToArticleIcon, TrashIcon } from "../../ui/icons";
import { bookmarkExcerpt, type ResolvedBookmark } from "./bookmarks";
import { HereDivider, Runs } from "./HighlightEntry";

const ARIA_EXCERPT_CHARS = 60;

export interface BookmarkEntryActions {
  onGoToBookmark: (b: ResolvedBookmark) => void;
  onEditBookmark: (b: ResolvedBookmark) => void;
  onDeleteBookmark: (b: ResolvedBookmark) => void;
}

export const BookmarkEntry = memo(function BookmarkEntry({
  bookmark: b,
  local,
  here,
  query,
  actionsRef,
}: {
  bookmark: ResolvedBookmark;
  /** False for another chapter's: it is edited and deleted there. */
  local: boolean;
  here: "before" | "after" | null;
  query: string;
  actionsRef: React.RefObject<BookmarkEntryActions>;
}) {
  const place = bookmarkExcerpt(b.record);
  const note = b.record.note.trim();
  const unplaced = local && b.stop === null;
  const short =
    place.length > ARIA_EXCERPT_CHARS ? `${place.slice(0, ARIA_EXCERPT_CHARS)}…` : place;
  return (
    <li
      className="hn-entry drawer-item"
      data-bookmark-id={b.record.id}
      data-local={local ? "" : undefined}
      data-here={here ?? undefined}
    >
      {here === "before" && <HereDivider />}
      <div className="hn-entry-body">
        <button
          type="button"
          className="hn-jump drawer-entry"
          aria-label={
            unplaced
              ? `Bookmark: ${short}. This place can't be located, so going to it is disabled.`
              : `Go to bookmark: ${short}${note !== "" ? `; note: ${note.slice(0, ARIA_EXCERPT_CHARS)}` : ""}`
          }
          aria-keyshortcuts={local && !unplaced ? "D Delete" : undefined}
          disabled={unplaced}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            actionsRef.current.onGoToBookmark(b);
          }}
        >
          <span className="hn-bookmark-glyph">
            <BookmarkIcon />
          </span>
          <span className="hn-text">
            <span className="hn-place">
              <Runs text={place} query={query} />
            </span>
            {unplaced && (
              <span className="hn-flag">
                Couldn't find this place again. The text may have changed.
              </span>
            )}
            {note !== "" && (
              <span className="hn-note">
                <Runs text={note} query={query} />
              </span>
            )}
          </span>
          {!unplaced && <JumpToArticleIcon className="hn-go" />}
        </button>
        {local && (
          <div className="hn-actions">
            <button
              type="button"
              className="hn-action hn-open"
              aria-label={`Edit bookmark: ${short}`}
              title="Edit"
              onClick={(event) => {
                event.currentTarget.focus();
                actionsRef.current.onEditBookmark(b);
              }}
            >
              <EditIcon />
            </button>
            {unplaced && (
              <button
                type="button"
                className="hn-action"
                aria-label={`Delete bookmark: ${short}`}
                title="Delete"
                onClick={() => actionsRef.current.onDeleteBookmark(b)}
              >
                <TrashIcon />
              </button>
            )}
          </div>
        )}
      </div>
      {here === "after" && <HereDivider />}
    </li>
  );
});
