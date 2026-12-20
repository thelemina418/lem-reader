// src/ingestion/library/Shelf.tsx
// Issue #207 (CONTEXT.md "Shelf") — the library's wrapping rows of book
// covers, in the Books section (issue #241 — the section owns the heading),
// in Covers mode. The books arrive already filtered and ordered by the
// library (the view's membership, search, tag, and the Books section's
// order), so the shelf never sorts on its own. Under a grouped order the
// section shows one shelf per group.
//
// Each tile is one book: its cover and title are ONE link that resumes
// reading (the last-read chapter, else the first — the book row's resume
// rule), with the title, author and book progress always set as text below
// the cover, and the book actions button (Chapters → the book page,
// Reading details, Reprocess, Remove). The grid wraps and never scrolls sideways:
// covers keep the reader's chosen width (issue #244 — the --shelf-cover custom
// property, from the Books section's Cover size slider) while it fits; up to
// the default size a narrow shelf keeps two shrinking columns, then one
// (app.css).
import type { CSSProperties } from "react";
import type { Book, ShelfCoverSize } from "../../content/schema";
import { BookActions } from "./BookActions";
import { BookCover } from "./BookCover";
import { effectiveBookAuthor, effectiveBookTitle } from "./effectiveMetadata";
import { summarizeBook } from "./bookSummary";
import type { LibrarySnapshot } from "./librarySnapshot";
import { RowProgress } from "./RowAnatomy";
import { DEFAULT_SHELF_COVER_SIZE, shelfCoverWidth } from "./shelfCoverSize";

/** The tiles' title level: h3 under the section's h2, h4 under a group
 * heading. */
type ShelfHeadingLevel = 3 | 4;

interface ShelfProps {
  books: readonly Book[];
  headingLevel?: ShelfHeadingLevel;
  /** Issue #244 — the covers' size step. */
  coverSize?: ShelfCoverSize;
  snapshot: LibrarySnapshot;
  onReprocess: (book: Book) => void;
  onRemove: (book: Book) => void;
  /** Issue #221 — open the book's Reading details; the opener gets focus
   *  back on close. */
  onEdit?: (book: Book, opener: HTMLElement) => void;
  /** Issue #246 — Add to list for the whole book. */
  onAddToList?: (book: Book, opener: HTMLElement) => void;
  /** Issue #259 — the book's Mark unread write, or undefined while the
   *  book is unread (the item is offered only for a begun reading). */
  markUnreadFor?: (book: Book) => (() => Promise<void>) | undefined;
}

export function Shelf({
  books,
  headingLevel = 3,
  coverSize = DEFAULT_SHELF_COVER_SIZE,
  snapshot,
  onReprocess,
  onRemove,
  onEdit,
  onAddToList,
  markUnreadFor,
}: ShelfProps) {
  if (books.length === 0) return null;
  const style = { "--shelf-cover": shelfCoverWidth(coverSize) } as CSSProperties;
  return (
    <div className="shelf" style={style}>
      <ul className="shelf-grid">
        {books.map((book) => (
          <ShelfTile
            key={book.id}
            book={book}
            headingLevel={headingLevel}
            snapshot={snapshot}
            onReprocess={() => onReprocess(book)}
            onRemove={() => onRemove(book)}
            onEdit={onEdit ? (opener) => onEdit(book, opener) : undefined}
            onAddToList={onAddToList ? (opener) => onAddToList(book, opener) : undefined}
            onMarkUnread={markUnreadFor?.(book)}
          />
        ))}
      </ul>
    </div>
  );
}

interface ShelfTileProps {
  book: Book;
  headingLevel?: ShelfHeadingLevel;
  snapshot: LibrarySnapshot;
  onReprocess?: () => void;
  onRemove: () => void;
  onEdit?: (opener: HTMLElement) => void;
  onAddToList?: (opener: HTMLElement) => void;
  onMarkUnread?: () => Promise<void>;
}

export function ShelfTile({
  book,
  headingLevel = 3,
  snapshot,
  onReprocess,
  onRemove,
  onEdit,
  onAddToList,
  onMarkUnread,
}: ShelfTileProps) {
  const Title = headingLevel === 3 ? "h3" : "h4";
  const summary = summarizeBook(book, snapshot.chaptersByBook.get(book.id) ?? [], snapshot);
  const titleId = `shelf-title-${book.id}`;
  const title = effectiveBookTitle(book);
  const author = effectiveBookAuthor(book);
  const face = (
    <>
      <BookCover book={book} />
      <Title id={titleId} className="shelf-title">
        {title}
      </Title>
    </>
  );
  return (
    <li className="shelf-tile">
      <article className="shelf-book" aria-labelledby={titleId}>
        {summary.resumeTargetId !== null ? (
          <a className="shelf-link" href={`#/article/${summary.resumeTargetId}`}>
            {face}
          </a>
        ) : (
          // No live chapter: nothing to open — an honest unlinked face.
          <div className="shelf-link shelf-link-inert">{face}</div>
        )}
        <div className="shelf-meta">
          <div className="shelf-meta-text">
            {author !== undefined && <p className="meta shelf-author">{author}</p>}
            <RowProgress finished={summary.isFinished} progress={summary.progress} />
          </div>
          <BookActions
            bookId={book.id}
            title={title}
            onReprocess={onReprocess}
            onRemove={onRemove}
            onEdit={onEdit}
            onAddToList={onAddToList}
            onMarkUnread={onMarkUnread}
          />
        </div>
      </article>
    </li>
  );
}
