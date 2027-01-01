// src/ingestion/library/BookActions.tsx
// Issue #207 — a shelf tile's book actions: one quiet button that discloses
// the actions for the whole book (Chapters → the book page, Reading
// details, Reprocess, Add to list…, Mark unread, Remove). Issue #259 —
// Mark unread (CONTEXT.md) is offered while the book is begun, confirmed in
// place inside the panel (ReadingStateMenuItems). Issue #239 — the panel is the shared
// OverflowMenu (src/ui/OverflowMenu.tsx): it floats over the shelf below
// the button instead of opening in flow, so opening it never pushes the
// library down. Tab moves through the actions, Escape closes and returns
// focus to the button.
//
// Each action's accessible name starts with its visible word and ends with
// the book's title (label-in-name), so a shelf of books never reads as a
// run of identical "Remove" buttons.
//
// Choosing Reading details, Reprocess or Remove closes the panel and puts
// focus back on the button BEFORE the dialog opens (OverflowMenu's choose),
// so the dialog's focus return lands on a control that still exists.
import { OverflowMenu } from "../../ui/OverflowMenu";
import { ReadingStateMenuItems } from "./ReadingStateMenuItems";

interface BookActionsProps {
  bookId: string;
  title: string;
  onReprocess?: () => void;
  onRemove: () => void;
  /** Issue #221 — open the book's Reading details; the actions button is
   *  the opener focus returns to. */
  onEdit?: (opener: HTMLElement) => void;
  /** Issue #246 — open Add to list for the whole book; the actions button
   *  is the opener focus returns to. */
  onAddToList?: (opener: HTMLElement) => void;
  /** Issue #259 — Mark unread for the whole book; undefined while the
   *  book is unread. */
  onMarkUnread?: () => Promise<void>;
}

export function BookActions({
  bookId,
  title,
  onReprocess,
  onRemove,
  onEdit,
  onAddToList,
  onMarkUnread,
}: BookActionsProps) {
  return (
    <OverflowMenu
      label={`Book actions for ${title}`}
      className="book-actions"
      triggerClassName="book-actions-toggle"
      menuClassName="book-actions-list"
    >
      {({ choose }) => (
        <>
          <li>
            <a className="btn overflow-menu-item book-actions-item" href={`#/book/${bookId}`}>
              Chapters <span className="visually-hidden">of {title}</span>
            </a>
          </li>
          {onEdit && (
            <li>
              <button
                type="button"
                className="btn overflow-menu-item book-actions-item book-actions-details"
                aria-haspopup="dialog"
                onClick={() => choose(onEdit)}
              >
                Reading details <span className="visually-hidden">for {title}</span>
              </button>
            </li>
          )}
          {onReprocess && (
            <li>
              <button
                type="button"
                className="btn overflow-menu-item book-actions-item"
                onClick={() => choose(onReprocess)}
              >
                Reprocess <span className="visually-hidden">{title}</span>
              </button>
            </li>
          )}
          {onAddToList && (
            <li>
              <button
                type="button"
                className="btn overflow-menu-item book-actions-item book-actions-add-to-list"
                aria-haspopup="dialog"
                onClick={() => choose(onAddToList)}
              >
                Add to list… <span className="visually-hidden">{title}</span>
              </button>
            </li>
          )}
          {onMarkUnread && (
            <ReadingStateMenuItems title={title} book onMarkUnread={onMarkUnread} choose={choose} />
          )}
          <li>
            <button
              type="button"
              className="btn overflow-menu-item overflow-menu-item-destructive book-actions-item book-actions-remove"
              onClick={() => choose(onRemove)}
            >
              Remove <span className="visually-hidden">{title} from library</span>
            </button>
          </li>
        </>
      )}
    </OverflowMenu>
  );
}
