// src/ingestion/library/BookActions.tsx
// Issue #207 — a shelf tile's book actions: one quiet button that discloses
// the actions for the whole book (Chapters → the book page, Reading
// details, Reprocess, Remove). A native disclosure (button + aria-expanded + aria-controls over
// a region that is always in the DOM), not an ARIA menu: Tab moves through
// the actions, Escape closes and returns focus to the button, and the panel
// opens IN FLOW inside the tile — no overlay, so nothing can scroll
// sideways or be clipped at narrow widths and high zoom.
//
// Each action's accessible name starts with its visible word and ends with
// the book's title (label-in-name), so a shelf of books never reads as a
// run of identical "Remove" buttons.
//
// Choosing Reading details, Reprocess or Remove closes the panel and puts focus back on the
// button BEFORE the dialog opens, so the dialog's focus return lands on a
// control that still exists.
import { useEffect, useId, useRef, useState } from "react";
import { MoreIcon } from "../../ui/icons";

interface BookActionsProps {
  bookId: string;
  title: string;
  onReprocess?: () => void;
  onRemove: () => void;
  /** Issue #221 — open the book's Reading details; the actions button is
   *  the opener focus returns to. */
  onEdit?: (opener: HTMLElement) => void;
}

export function BookActions({ bookId, title, onReprocess, onRemove, onEdit }: BookActionsProps) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Close when focus or a press lands outside (the disclosure stays a calm
  // in-tile panel, never a trap).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onFocus = (event: FocusEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  const choose = (action: () => void) => {
    toggleRef.current?.focus();
    setOpen(false);
    action();
  };

  return (
    <div
      className="book-actions"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          toggleRef.current?.focus();
        }
      }}
    >
      <button
        ref={toggleRef}
        type="button"
        className="btn btn-icon book-actions-toggle"
        aria-expanded={open}
        aria-controls={regionId}
        aria-label={`Book actions for ${title}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <MoreIcon />
      </button>
      <ul id={regionId} className="book-actions-list" hidden={!open}>
        <li>
          <a className="btn book-actions-item" href={`#/book/${bookId}`}>
            Chapters <span className="visually-hidden">of {title}</span>
          </a>
        </li>
        {onEdit && (
          <li>
            <button
              type="button"
              className="btn book-actions-item book-actions-details"
              aria-haspopup="dialog"
              onClick={() =>
                choose(() => {
                  if (toggleRef.current) onEdit(toggleRef.current);
                })
              }
            >
              Reading details <span className="visually-hidden">for {title}</span>
            </button>
          </li>
        )}
        {onReprocess && (
          <li>
            <button
              type="button"
              className="btn book-actions-item"
              onClick={() => choose(onReprocess)}
            >
              Reprocess <span className="visually-hidden">{title}</span>
            </button>
          </li>
        )}
        <li>
          <button
            type="button"
            className="btn book-actions-item book-actions-remove"
            onClick={() => choose(onRemove)}
          >
            Remove <span className="visually-hidden">{title} from library</span>
          </button>
        </li>
      </ul>
    </div>
  );
}
