// src/ingestion/library/bookProgress.ts
// Plan 12-05 Task 1 — PURE book-level derivations over existing
// LocationRecords (D12-03 + D12-07). ZERO new measurement: every input is a
// persisted Book row plus the CALLER-FOLDED latest-location map and a
// caller-supplied text-length lookup. This module has NO React usage and
// NO Dexie queries of its own — components own the reads (the store-seam
// discipline), this module owns the algebra.
//
// Issue #8 — the functions take the ONE precomputed latest-location fold
// (snapshot.latestLocationByArticleId — readingPosition's
// latestLocationByArticle applied once per LibrarySnapshot load) instead of
// re-folding raw rows per call. No consumer folds twice: the snapshot owns
// the fold, this module owns the book algebra over it.
//
// FINISHED_THRESHOLD's predicate (isFinishedOffset) comes from
// ../../reader/readingPosition — Issue #2's ONE pure home for the
// completion policy (the former upward import from ./ContinueReadingStrip
// is retired; a policy module never imports from a UI component). The fold
// moved there verbatim so the savedAt-tie discipline lives beside the
// threshold it feeds, and the chapter finished check below CALLS
// isFinishedOffset instead of forking the threshold algebra — every
// finished decision in the app reads ONE predicate (behavior-identical for
// every nonzero total; the opened-zero-length 0/0 edge now AGREES with
// articleReadingState: not finished).
//
// Contracts (12-05-PLAN.md §must_haves truths):
//   - deriveBookProgress (D12-03, redefined by issue #206): book progress
//     as text read — the finished chapters' grapheme lengths plus the
//     position in the resume chapter, over the book's grapheme length
//     (bookTextProgress, the algebra the reader's indicator shares). A
//     chapter whose text length is UNKNOWN (partial import) adds nothing.
//     0 when the chapter list is empty. (It was a chapters-finished count
//     before #206; finishedness itself lives in content/completion.)
//   - resolveResumeChapterId (D12-07): the chapter id (within
//     chapterArticleIds) whose LocationRecord has the MAX savedAt —
//     last-read wins, even mid-chapter or re-skimmed earlier. null when no
//     chapter has a location.
//   - chapterOrdinal (D12-06): the 1-based position of a chapter within
//     chapterArticleIds — the "Chapter N" source; callers render "of M" with
//     chapterArticleIds.length.
//
// The latest-per-article fold (readingPosition's latestLocationByArticle,
// carried in the snapshot) is the ONE fold the strip and LibraryView read
// too (max savedAt per articleId — D8-10 "recently-read = opened").
// LocationRecords are keyed [articleId+revision], so a chapter read across
// revisions carries several rows; the latest-savedAt row is the live truth
// for BOTH the finished check and the resume pick.
import type { Book, CanonicalArticle, LocationRecord } from "../../content/schema";
import { inNotesOffset, isFinishedOffset } from "../../reader/readingPosition";

/**
 * bookTextProgress (issue #206, CONTEXT.md "Book progress") — how much of a
 * book's text has been read, in [0, 1]: the grapheme lengths of the
 * finished chapters plus the position in the current chapter, over the
 * whole book's grapheme length. Measured in text, never in pages, so it
 * does not change with type size. The ONE algebra the library (via
 * deriveBookProgress) and the reader's page indicator both run, so the
 * figure is the same everywhere.
 *
 * - A chapter is finished on the same predicate as everywhere else
 *   (isFinishedOffset, never from inside its notes — spec #66); it counts
 *   its whole length.
 * - The current chapter, when unfinished, counts its position (clamped to
 *   its length — a position in its notes reads as the main text's end).
 * - Every other chapter counts nothing, even when opened: progress is the
 *   finished chapters plus the current place, not every glance.
 * - A chapter whose length is unknown (partial import) adds nothing to
 *   either side: there is no text to measure.
 *
 * @param chapterIds        The book's ordered chapter ids (the denominator).
 * @param offsetOf          A chapter's latest grapheme offset, undefined
 *                          when it was never opened. The reader passes its
 *                          live position for the open chapter.
 * @param textLengthOf      A chapter's main-text grapheme total (the
 *                          snapshot's totalsByArticleId), undefined when
 *                          unknown.
 * @param currentChapterId  The chapter being read (the open chapter in the
 *                          reader, the resume chapter in the library), or
 *                          null.
 * @returns 0 when the book has no measurable text.
 */
export function bookTextProgress(
  chapterIds: readonly string[],
  offsetOf: (articleId: string) => number | undefined,
  textLengthOf: (articleId: string) => number | undefined,
  currentChapterId: string | null,
): number {
  let read = 0;
  let total = 0;
  for (const chapterId of chapterIds) {
    const len = textLengthOf(chapterId);
    if (len === undefined) continue;
    total += len;
    const offset = offsetOf(chapterId);
    if (offset === undefined) continue; // never opened
    if (!inNotesOffset(offset, len) && isFinishedOffset(offset, len)) {
      read += len;
    } else if (chapterId === currentChapterId) {
      read += Math.min(len, Math.max(0, offset));
    }
  }
  return total === 0 ? 0 : Math.min(1, read / total);
}

/**
 * deriveBookProgress (D12-03, issue #206) — the library's book progress in
 * [0, 1]: bookTextProgress over the latest saved locations, with the
 * D12-07 resume chapter (the last-read one) as the current chapter. The
 * reader's page indicator runs the same algebra over its live position, so
 * a book shows the same figure in both places.
 *
 * @param book              The Book record (its ordered chapterArticleIds).
 * @param latestByArticleId THE latest-location fold (max savedAt per
 *                          articleId) — pass snapshot.latestLocationByArticleId,
 *                          never raw rows (the snapshot already folded them).
 * @param textLengthOf      Lookup for a chapter's main-text grapheme total
 *                          (snapshot.totalsByArticleId). Undefined when the
 *                          chapter article row is absent (partial import) —
 *                          such chapters add nothing, never an error.
 * @returns 0 when the book declares no chapters or none is measurable.
 */
export function deriveBookProgress(
  book: Book,
  latestByArticleId: ReadonlyMap<string, LocationRecord>,
  textLengthOf: (articleId: string) => number | undefined,
): number {
  return bookTextProgress(
    book.chapterArticleIds,
    (articleId) => latestByArticleId.get(articleId)?.graphemeOffset,
    textLengthOf,
    resolveResumeChapterId(book, latestByArticleId),
  );
}

/**
 * resolveResumeChapterId (D12-07) — the chapter whose latest LocationRecord
 * has the max savedAt within the book. Last-read wins even when it is
 * mid-chapter or an EARLIER chapter re-skimmed later (the re-skim's savedAt
 * is newer — predictability beats read-in-order assumptions).
 *
 * @param latestByArticleId THE latest-location fold (max savedAt per
 *                          articleId) — pass snapshot.latestLocationByArticleId.
 * @returns The chapter article id, or null when no chapter of this book has
 *          any location (a fresh book — nothing to resume).
 */
export function resolveResumeChapterId(
  book: Book,
  latestByArticleId: ReadonlyMap<string, LocationRecord>,
): string | null {
  const chapterSet = new Set(book.chapterArticleIds);
  let bestId: string | null = null;
  let bestAt: string | null = null;
  for (const [articleId, loc] of latestByArticleId) {
    if (!chapterSet.has(articleId)) continue;
    if (bestAt === null || loc.savedAt > bestAt) {
      bestAt = loc.savedAt;
      bestId = articleId;
    }
  }
  return bestId;
}

/**
 * orderedLiveChapters — the partial-import-tolerant chapter ordering (ONE
 * definition shared by BookRow and the #242 collection entry resolution):
 * the book's declared TOC order first (missing rows silently absent), then
 * live rows extra to the record appended in load order. The caller supplies
 * the live chapter rows in ANY order; the returned array is the display
 * order.
 */
export function orderedLiveChapters(
  book: Book,
  live: readonly CanonicalArticle[],
): CanonicalArticle[] {
  const byId = new Map(live.map((c) => [c.id, c]));
  const ordered: CanonicalArticle[] = [];
  for (const chapterId of book.chapterArticleIds) {
    const row = byId.get(chapterId);
    if (row) ordered.push(row);
  }
  const declared = new Set(book.chapterArticleIds);
  for (const chapter of live) {
    if (!declared.has(chapter.id)) ordered.push(chapter);
  }
  return ordered;
}

/**
 * chapterOrdinal (D12-06) — the 1-based position of chapterId within the
 * book's ordered chapterArticleIds (the book's own TOC — publisher intent is
 * the unit of truth, so "Chapter 4" matches the printed TOC). Returns 0 for
 * an id outside the record (partial-import tolerance: callers skip the
 * "Chapter N of M" label rather than guess a position).
 */
export function chapterOrdinal(book: Book, chapterId: string): number {
  const index = book.chapterArticleIds.indexOf(chapterId);
  return index === -1 ? 0 : index + 1;
}

/**
 * bookGraphemeTotal — issue #40: the book's ONE estimated-reading-time
 * input, the sum of its live chapters' grapheme totals (read from the
 * snapshot's ONE totals fold). A chapter with no total contributes 0.
 */
export function bookGraphemeTotal(
  liveChapters: ReadonlyArray<{ readonly id: string }>,
  textLengthOf: (articleId: string) => number | undefined,
): number {
  let total = 0;
  for (const chapter of liveChapters) total += textLengthOf(chapter.id) ?? 0;
  return total;
}
