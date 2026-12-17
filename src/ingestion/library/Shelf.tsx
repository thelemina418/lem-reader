// src/ingestion/library/Shelf.tsx
// Issue #207 (CONTEXT.md "Shelf") — the library's wrapping rows of book
// covers, above the article rows, in Covers mode. The books arrive already
// filtered and ordered by the library (the view's membership, search, tag,
// and the ONE library order), so the shelf never sorts on its own.
//
// Each tile is one book: its cover and title are ONE link that resumes
// reading (the last-read chapter, else the first — the book row's resume
// rule), with the title, author and book progress always set as text below
// the cover, and the book actions button (Chapters → the book page,
// Reading details, Reprocess, Remove). The grid wraps and never scrolls sideways: covers
// shrink to a minimum size, then the shelf drops to two columns, then one
// (container queries in app.css).
import type { Book } from "../../content/schema";
import { BookActions } from "./BookActions";
import { BookCover } from "./BookCover";
import { effectiveBookAuthor, effectiveBookTitle } from "./effectiveMetadata";
import { summarizeBook } from "./bookSummary";
import type { LibrarySnapshot } from "./librarySnapshot";
import { RowProgress } from "./RowAnatomy";

interface ShelfProps {
  books: readonly Book[];
  snapshot: LibrarySnapshot;
  onReprocess: (book: Book) => void;
  onRemove: (book: Book) => void;
  /** Issue #221 — open the book's Reading details; the opener gets focus
   *  back on close. */
  onEdit?: (book: Book, opener: HTMLElement) => void;
}

export function Shelf({ books, snapshot, onReprocess, onRemove, onEdit }: ShelfProps) {
  if (books.length === 0) return null;
  return (
    <section className="shelf" aria-labelledby="shelf-heading">
      <h2 id="shelf-heading" className="shelf-heading">
        Books
      </h2>
      <ul className="shelf-grid">
        {books.map((book) => (
          <ShelfTile
            key={book.id}
            book={book}
            snapshot={snapshot}
            onReprocess={() => onReprocess(book)}
            onRemove={() => onRemove(book)}
            onEdit={onEdit ? (opener) => onEdit(book, opener) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

interface ShelfTileProps {
  book: Book;
  snapshot: LibrarySnapshot;
  onReprocess?: () => void;
  onRemove: () => void;
  onEdit?: (opener: HTMLElement) => void;
}

export function ShelfTile({ book, snapshot, onReprocess, onRemove, onEdit }: ShelfTileProps) {
  const summary = summarizeBook(book, snapshot.chaptersByBook.get(book.id) ?? [], snapshot);
  const titleId = `shelf-title-${book.id}`;
  const title = effectiveBookTitle(book);
  const author = effectiveBookAuthor(book);
  const face = (
    <>
      <BookCover book={book} />
      <h3 id={titleId} className="shelf-title">
        {title}
      </h3>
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
          />
        </div>
      </article>
    </li>
  );
}
