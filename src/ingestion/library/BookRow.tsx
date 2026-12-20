// src/ingestion/library/BookRow.tsx
// Plan 12-05 Task 1 — the expandable book row (D12-01 + D12-06 + D12-11).
// ONE top-level `<li class="book-row">` per Book; chapter articles render as
// SUB-ROWS inside the controlled disclosure region, never as top-level
// library rows (the 08-05 `.library-list > li` direct-child lesson — e2e row
// counts keep working because sub-rows are nested, not siblings).
//
// Native disclosure semantics (T-12-15): a REAL `<button>` carrying
// aria-expanded + aria-controls toggles a region whose id matches. Issue
// #201 — that button is the metaline's labelled "Book · N chapters" text
// with the chevron alongside (the old icon-only chevron went unfound).
// Row-click does NOT toggle — two gestures, two targets (12-RESEARCH
// Pattern 7 L316: the row's primary action is Resume/open; the toggle owns
// disclosure).
//
// Issue #67 (locked IA, variant A) — the book row adopts the ONE row
// anatomy (LibraryRow's): a MAIN column (title → metaline → tags →
// progress/Finished → disclosure) plus the right-aligned action cluster
// (issue #245: the Reading details pencil and the book's ⋯ actions —
// issue #221: the book's Reading details edit its tags, title, author and
// date). The TITLE is
// the resume affordance: it links to the D12-07 last-read chapter while
// one exists, else to the first declared chapter (an unread book's title
// opens the book at its start; D12-06 numbering shows in the metaline).
// The old standalone "Resume" text link and the in-region "Remove book"
// text button are superseded by the title link and the ⋯ menu's Remove
// (BookRemoveConfirm still gates the sole removeBook call site — Task 2
// wires the dialog; BookRow itself only fires the onRemove callback).
//
// Expanded region: the chapter sub-list (LibraryRow anatomy one heading
// level below the book's title) and the D12-11 skip disclosure when skippedChapterCount > 0. The book's
// tags (D12-04 — they live on the BOOK record) show read-only on the row,
// as article rows' do; they are edited in the book's Reading details
// (issue #221).
//
// Chapter ordering is the planner's partial-import-tolerant resolution:
// chapterArticleIds order first (rows missing from the record simply don't
// render), then any live rows extra to the record appended in load order.
//
// Issue #3 — the row consumes the ONE LibrarySnapshot: per-chapter totals
// read snapshot.totalsByArticleId (the ONE grapheme-total fold) and
// per-chapter hairlines read snapshot.latestLocationByArticleId (the ONE
// latest-location fold). Issue #8 — the book-progress derivations take that
// same precomputed fold; no consumer folds the raw rows, no local fold
// copies remain.
import { useMemo, useState } from "react";
import type { Book, CanonicalArticle } from "../../content/schema";
import {
  bookGraphemeTotal,
  chapterOrdinal,
  deriveBookProgress,
  orderedLiveChapters,
  resolveResumeChapterId,
} from "./bookProgress";
import { bookReadingState } from "./readingState";
import { completionTargetKey } from "../../content/completion";
import { LibraryRow } from "./LibraryRow";
import { effectiveBookAuthor, effectiveBookTitle } from "./effectiveMetadata";
import { RowProgress, RowTags } from "./RowAnatomy";
import type { LibrarySnapshot } from "./librarySnapshot";
import { EditIcon } from "../../ui/icons";
import { BookActions } from "./BookActions";
import { estimatedReadingTimeLabel } from "./readingStats";
// Issue #163 — the D12-11 skip sentence's ONE copy home (the quiet-save
// confirmation appends the SAME pair this row renders durably).
import { skippedChaptersCopy } from "../ingestCopy";

interface BookRowProps {
  /** The Book record (its chapterArticleIds are the ordered TOC). */
  book: Book;
  /** The book's chapter articles (live rows, any order — BookRow orders). */
  chapters: CanonicalArticle[];
  /** The ONE library read model (Issue #3) — locations, the latest-location
   * fold, and the grapheme-total fold this row's derivations consume. */
  snapshot: LibrarySnapshot;
  /** Remove-book trigger — LibraryView routes it to BookRemoveConfirm. */
  onRemove: () => void;
  /** Reprocess-book trigger (#64) — LibraryView routes it to
   * ReprocessBookDialog. */
  onReprocess?: () => void;
  /** Issue #221 — open the book's Reading details; the button is the
   *  opener focus returns to. */
  onEdit?: (opener: HTMLElement) => void;
  /** Issue #246 — Add to list for the whole book (the ⋯ menu's item). */
  onAddToList?: (opener: HTMLElement) => void;
  /** Issue #259 — Mark unread (the ⋯ menu's item); undefined while the
   * book is unread. */
  onMarkUnread?: () => Promise<void>;
  /** The book title's heading level (default h2); its chapter sub-rows sit
   * one level below. The library passes 3 or 4 (issue #241 — under its
   * section h2, or under a group h3). */
  headingLevel?: 2 | 3 | 4;
}

export function BookRow({
  book,
  chapters,
  snapshot,
  onRemove,
  onReprocess,
  onEdit,
  onAddToList,
  onMarkUnread,
  headingLevel = 2,
}: BookRowProps) {
  const [open, setOpen] = useState(false);
  const Title = (["h2", "h3", "h4"] as const)[headingLevel - 2]!;

  // D12-03 book progress + D12-07 resume target — pure derivations, zero
  // new measurement (bookProgress.ts owns the algebra; the text-length
  // lookup reads the snapshot's ONE totals fold, the latest-location input
  // is the snapshot's ONE precomputed fold — Issue #8, never a re-fold).
  const progress = useMemo(
    () =>
      deriveBookProgress(book, snapshot.latestLocationByArticleId, (articleId) =>
        snapshot.totalsByArticleId.get(articleId),
      ),
    [book, snapshot],
  );
  const resumeChapterId = useMemo(
    () => resolveResumeChapterId(book, snapshot.latestLocationByArticleId),
    [book, snapshot.latestLocationByArticleId],
  );

  // Partial-import-tolerant ordering: ONE shared derivation (the
  // bookProgress module — the declared TOC first, live extras appended),
  // consumed verbatim by the #242 collection entry resolution too.
  const orderedChapters = useMemo(() => orderedLiveChapters(book, chapters), [book, chapters]);

  // Issue #40 — ONE estimated reading time for the whole book: the live
  // chapters' grapheme totals (the snapshot's ONE fold) summed, then the
  // shared fixed-pace conversion. Chapter sub-rows carry none of their own.
  const estimatedReadingTime = useMemo(
    () =>
      estimatedReadingTimeLabel(
        bookGraphemeTotal(orderedChapters, (articleId) =>
          snapshot.totalsByArticleId.get(articleId),
        ),
      ),
    [orderedChapters, snapshot.totalsByArticleId],
  );

  // D14-20 — the finished decision routes through the ONE policy module
  // (readingState.ts); the progress memo above stays untouched because
  // the hairline ratio still needs it.
  const isFinished =
    bookReadingState(
      book,
      snapshot.latestLocationByArticleId,
      (articleId) => snapshot.totalsByArticleId.get(articleId),
      snapshot.completionByTargetKey,
    ) === "finished";
  const chaptersRegionId = `chapters-${book.id}`;
  const chapterCount = book.chapterArticleIds.length;
  const chapterCountLabel = `Book · ${chapterCount} ${chapterCount === 1 ? "chapter" : "chapters"}`;

  // Issue #67 — the title's link target: the D12-07 resume chapter while
  // one exists, else the first declared chapter (an unread book opens at
  // its start). A book with zero live chapters renders an unlinked title
  // (honest — there is nothing to open).
  const titleTarget = resumeChapterId ?? orderedChapters[0]?.id ?? null;
  const inProgress = progress > 0 && !isFinished;
  // D12-06 numbering for the metaline (review fix — `number | null`, never a
  // 0 sentinel): null whenever the book isn't mid-book, so the metaline
  // guard below is the ONLY consumer of the sentinel and the derivation
  // can't silently read as "chapter 0".
  const ordinal: number | null =
    inProgress && resumeChapterId !== null ? chapterOrdinal(book, resumeChapterId) : null;

  const title = effectiveBookTitle(book);
  const author = effectiveBookAuthor(book);

  return (
    <li className="book-row">
      <article className="book-card">
        <div className="library-row-main">
          {/* Issue #67 — the title IS the resume link (aria-labelledby → the
              heading keeps the accessible name = the book title). Unlinked only
              when no chapter row is live. */}
          <Title id={`title-${book.id}`}>
            {titleTarget !== null ? (
              <a className="library-card-link" href={`#/article/${titleTarget}`}>
                {title}
              </a>
            ) : (
              title
            )}
          </Title>
          {/* Issue #67 — ONE metaline: kind+TOC size · authors · position.
              Issue #201 — the kind+TOC-size text IS the disclosure toggle
              (an icon-only chevron went unfound): a REAL <button> with
              aria-expanded + aria-controls, the chevron alongside its
              visible label. It sits BESIDE the line-clamped details (never
              inside — the clamp's overflow would clip its focus ring and
              44px target). Row-click never toggles (two gestures, two
              targets). */}
          <div className="book-row-metaline">
            <button
              type="button"
              className="btn btn-quiet book-toggle"
              aria-expanded={open}
              aria-controls={chaptersRegionId}
              // The name STARTS with the visible label (label-in-name) and
              // the book title completes it, so a list of books never
              // reads as a run of identical buttons.
              aria-label={`${chapterCountLabel} of ${title}`}
              onClick={() => setOpen((prev) => !prev)}
            >
              <span className="book-chevron" aria-hidden="true">
                ▸
              </span>
              <span>{chapterCountLabel}</span>
            </button>
            <div className="library-card-meta">
              {author !== undefined && <p className="meta">{author}</p>}
              {estimatedReadingTime && (
                <p className="meta library-row-estimate">{estimatedReadingTime}</p>
              )}
              {ordinal !== null && (
                <p className="meta">
                  Chapter {ordinal} of {chapterCount}
                </p>
              )}
            </div>
          </div>
          {/* D12-04 — book tags display on the row, read-only (issue #221:
              they are edited in the book's Reading details, as article
              rows' are) — the shared RowAnatomy piece. */}
          <RowTags tags={book.tags ?? []} />
          {/* D12-03 book progress block (issue #206: text read) — the
              shared RowAnatomy piece: hairline + % while in progress, the
              quiet Finished chip at 1, nothing while unread. */}
          <RowProgress finished={isFinished} progress={progress} />
          {/* The controlled disclosure region (always in the DOM so
              aria-controls resolves in both states; `hidden` collapses it). */}
          <div id={chaptersRegionId} className="book-chapters" hidden={!open}>
            <ul className="book-chapter-list">
              {orderedChapters.map((chapter) => (
                <LibraryRow
                  key={chapter.id}
                  article={chapter}
                  headingLevel={(headingLevel + 1) as 3 | 4 | 5}
                  location={snapshot.latestLocationByArticleId.get(chapter.id)}
                  completion={snapshot.completionByTargetKey.get(
                    completionTargetKey({ kind: "article", articleId: chapter.id }),
                  )}
                  total={snapshot.totalsByArticleId.get(chapter.id) ?? 0}
                  highlightCount={snapshot.highlightCountByArticleId.get(chapter.id)}
                />
              ))}
            </ul>
            {/* D12-11 — calm skip disclosure. Never silently missing, never
                silently broken; absent when nothing was skipped. The ONE
                copy home (ingestCopy.skippedChaptersCopy) keeps this row
                and the #163 quiet-save confirmation byte-identical by
                construction. */}
            {book.skippedChapterCount > 0 && (
              <p className="meta book-skip-disclosure">
                {skippedChaptersCopy(book.skippedChapterCount)}
              </p>
            )}
          </div>
        </div>
        {/* Issue #67 — the action cluster; issue #245 — the article row's
            arrangement: the Reading details pencil stays visible, and the
            book's secondary actions (Chapters, Reprocess, Remove) sit in
            the same ⋯ menu the shelf tile uses (BookActions). The
            BookRemoveConfirm gating stays: Remove fires the same onRemove
            callback, after the menu has returned focus to its button. */}
        <div className="library-row-actions">
          {/* Issue #221 — the book's Reading details, the article row's
              edit action twin (same pencil, same name pattern). The menu
              leaves it out: it is already one press away here. */}
          {onEdit && (
            <button
              type="button"
              className="btn btn-icon library-row-edit"
              aria-label={`Edit reading details for ${title}`}
              aria-haspopup="dialog"
              title="Edit reading details"
              onClick={(event) => onEdit(event.currentTarget)}
            >
              <EditIcon />
            </button>
          )}
          <BookActions
            bookId={book.id}
            title={title}
            onReprocess={onReprocess}
            onRemove={onRemove}
            onAddToList={onAddToList}
            onMarkUnread={onMarkUnread}
          />
        </div>
      </article>
    </li>
  );
}
