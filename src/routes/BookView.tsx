// src/routes/BookView.tsx
// Issue #207 (CONTEXT.md "Book page") — the page for one book at
// #/book/<id>, opened from a shelf tile's book actions (Chapters). It shows
// the book's large cover, its title and author, its book progress, its
// chapters (each with its own progress — the library's chapter rows, which
// resume at the reader's place in that chapter), and the book's actions.
// Reading resumes from the cover on the shelf; this page is where the
// reader looks after the book as a whole — its Reading details (issue
// #221: tags, title, author, date) open from the book's actions here.
//
// Honest page states through the ONE StatusRegion: loading, a book that is
// not (or no longer) in the library — with a way back — and a failed load.
// Focus lands on the h1 once per in-app arrival (the collections page
// discipline); the document title names the book.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../content/schema";
import { completionTargetKey } from "../content/completion";
import { BookCover, type CoverKind } from "../ingestion/library/BookCover";
import { BookRemoveConfirm } from "../ingestion/library/BookRemoveConfirm";
import { LibraryRow } from "../ingestion/library/LibraryRow";
import { ReprocessBookDialog } from "../ingestion/library/ReprocessBookDialog";
import { ReadingDetailsDialog } from "../ingestion/library/ReadingDetailsDialog";
import { RowProgress, RowTags } from "../ingestion/library/RowAnatomy";
import { summarizeBook } from "../ingestion/library/bookSummary";
import { effectiveBookAuthor, effectiveBookTitle } from "../ingestion/library/effectiveMetadata";
import { invalidateLibrarySnapshot } from "../ingestion/library/librarySnapshot";
import { setDocumentTitle } from "../ingestion/library/pageMeta";
import { useLibrarySnapshot } from "../ingestion/library/useLibrarySnapshot";
import { LoadingAnnouncement } from "../ui/loading/LoadingAnnouncement";
import { LoadingCard } from "../ui/loading/LoadingCard";
import { useLoadingCard } from "../ui/loading/useLoadingCard";
import { skippedChaptersCopy } from "../ingestion/ingestCopy";
import {
  deletedBookWork,
  findCollectionsReferencingWork,
} from "../persistence/collectionReferenceCleanup";
import { StatusRegion } from "../ui/StatusRegion";

interface BookViewProps {
  bookId: string;
  hasAppHistory: boolean;
}

interface RemoveTarget {
  affectedCollections: string[];
  collectionsCheckFailed: boolean;
}

export function BookView({ bookId, hasAppHistory }: BookViewProps) {
  const { status: loadStatus, snapshot } = useLibrarySnapshot();
  // The loading card (CONTEXT.md) while the book opens; once up it stays
  // its minimum time and the page reads as still loading under it.
  const loadingCardShown = useLoadingCard(loadStatus === "loading", "book", true) !== null;
  const status = loadingCardShown && loadStatus === "ready" ? "loading" : loadStatus;
  const book: Book | undefined = useMemo(
    () => snapshot.books.find((b) => b.id === bookId),
    [snapshot.books, bookId],
  );
  const missing = status === "ready" && book === undefined;
  const [coverKind, setCoverKind] = useState<CoverKind>("pending");
  const [reprocessOpen, setReprocessOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButtonRef = useRef<HTMLButtonElement>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  // Set while the confirmed removal navigates away, so the page never
  // flashes its not-found state for the book the reader just removed.
  const [leaving, setLeaving] = useState(false);

  const h1Ref = useRef<HTMLHeadingElement>(null);
  const focusedRef = useRef(false);
  useEffect(() => {
    setDocumentTitle(book !== undefined ? effectiveBookTitle(book) : "Book");
    if (hasAppHistory && !focusedRef.current && status !== "loading") {
      focusedRef.current = true;
      h1Ref.current?.focus();
    }
  }, [book, hasAppHistory, status]);

  const summary = useMemo(
    () =>
      book !== undefined
        ? summarizeBook(book, snapshot.chaptersByBook.get(book.id) ?? [], snapshot)
        : null,
    [book, snapshot],
  );

  const onCoverKind = useCallback((kind: CoverKind) => setCoverKind(kind), []);

  const openRemove = async (target: Book) => {
    const deleted = await deletedBookWork(target.id, target.chapterArticleIds);
    const found = await findCollectionsReferencingWork(deleted);
    setRemoveTarget({
      affectedCollections: found.ok
        ? found.collections.map((c) => c.name).sort((a, b) => a.localeCompare(b))
        : [],
      collectionsCheckFailed: !found.ok,
    });
  };

  const heading =
    book !== undefined ? effectiveBookTitle(book) : missing ? "Book not found" : "Book";
  const author = book !== undefined ? effectiveBookAuthor(book) : undefined;

  return (
    <main id="main" className="book-main">
      <a className="btn btn-quiet book-back" href="#/">
        Back to library
      </a>
      {/* The open's one announcement, made when the loading card appears. */}
      <LoadingAnnouncement text={loadingCardShown ? "Opening this book…" : null} />
      <StatusRegion>
        {status === "error" && (
          <>
            <h2>Couldn't open this book.</h2>
            <p>Reload the page to try again.</p>
          </>
        )}
      </StatusRegion>
      {missing && !leaving ? (
        <section className="book-missing" aria-labelledby="book-title">
          <h1 id="book-title" ref={h1Ref} tabIndex={-1}>
            {heading}
          </h1>
          <p>
            This book isn't in your library. It may have been removed. Everything you've saved is in
            your <a href="#/all">library</a>.
          </p>
        </section>
      ) : book !== undefined && summary !== null && status !== "loading" ? (
        <>
          <article className="book-page" aria-labelledby="book-title">
            <div className="book-page-cover">
              <BookCover book={book} size="large" onKindChange={onCoverKind} />
            </div>
            <div className="book-page-details">
              <h1 id="book-title" ref={h1Ref} tabIndex={-1}>
                {heading}
              </h1>
              {author !== undefined && <p className="book-page-author">{author}</p>}
              <div className="library-card-meta book-page-facts">
                <p className="meta">
                  {summary.chapterCount} {summary.chapterCount === 1 ? "chapter" : "chapters"}
                </p>
                {summary.estimatedReadingTime && (
                  <p className="meta">{summary.estimatedReadingTime}</p>
                )}
                {summary.ordinal !== null && (
                  <p className="meta">
                    Reading chapter {summary.ordinal} of {summary.chapterCount}
                  </p>
                )}
              </div>
              <RowProgress finished={summary.isFinished} progress={summary.progress} />
              <div className="book-page-actions">
                {summary.resumeTargetId !== null && (
                  <a className="btn btn-primary" href={`#/article/${summary.resumeTargetId}`}>
                    {summary.started ? "Continue reading" : "Start reading"}
                  </a>
                )}
                <button
                  ref={detailsButtonRef}
                  type="button"
                  className="btn btn-quiet book-page-details-action"
                  aria-haspopup="dialog"
                  onClick={() => setDetailsOpen(true)}
                >
                  Reading details
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-haspopup="dialog"
                  onClick={() => setReprocessOpen(true)}
                >
                  Reprocess
                </button>
                <button
                  type="button"
                  className="btn btn-destructive"
                  aria-haspopup="dialog"
                  onClick={() => void openRemove(book)}
                >
                  Remove book
                </button>
              </div>
              {coverKind === "typeset" && (
                <p className="meta book-page-hint">
                  Reprocess with the original file to show its cover.
                </p>
              )}
              {/* The book's tags, read-only: they are edited in its Reading
                  details (issue #221), like every reading's. */}
              <RowTags tags={book.tags ?? []} />
            </div>
          </article>
          <section className="book-page-chapters" aria-labelledby="book-chapters-heading">
            <h2 id="book-chapters-heading">Chapters</h2>
            <ol className="book-chapter-list">
              {summary.orderedChapters.map((chapter) => (
                <LibraryRow
                  key={chapter.id}
                  article={chapter}
                  headingLevel={3}
                  location={snapshot.latestLocationByArticleId.get(chapter.id)}
                  completion={snapshot.completionByTargetKey.get(
                    completionTargetKey({ kind: "article", articleId: chapter.id }),
                  )}
                  total={snapshot.totalsByArticleId.get(chapter.id) ?? 0}
                  highlightCount={snapshot.highlightCountByArticleId.get(chapter.id)}
                />
              ))}
            </ol>
            {book.skippedChapterCount > 0 && (
              <p className="meta book-skip-disclosure">
                {skippedChaptersCopy(book.skippedChapterCount)}
              </p>
            )}
          </section>
          <ReadingDetailsDialog
            open={detailsOpen}
            article={null}
            book={detailsOpen ? book : null}
            opener={detailsOpen ? detailsButtonRef.current : null}
            onSaved={() => {
              setDetailsOpen(false);
              invalidateLibrarySnapshot();
            }}
            onCancel={() => setDetailsOpen(false)}
          />
          <ReprocessBookDialog
            open={reprocessOpen}
            book={reprocessOpen ? book : null}
            onSaved={() => {
              setReprocessOpen(false);
              invalidateLibrarySnapshot();
            }}
            onCancel={() => setReprocessOpen(false)}
          />
          <BookRemoveConfirm
            open={removeTarget !== null}
            bookId={book.id}
            bookTitle={heading}
            chapterCount={book.chapterArticleIds.length}
            affectedCollectionNames={removeTarget?.affectedCollections ?? []}
            collectionsCheckFailed={removeTarget?.collectionsCheckFailed ?? false}
            onConfirm={() => {
              setRemoveTarget(null);
              setLeaving(true);
              window.location.hash = "#/";
              invalidateLibrarySnapshot();
            }}
            onCancel={() => setRemoveTarget(null)}
          />
        </>
      ) : (
        <>
          <h1 className="book-placeholder-title" ref={h1Ref} tabIndex={-1}>
            {heading}
          </h1>
          {loadingCardShown && <LoadingCard text="Opening this book…" />}
        </>
      )}
    </main>
  );
}
