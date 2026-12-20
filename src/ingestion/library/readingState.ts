// src/ingestion/library/readingState.ts
// Plan 14-01 Task 1 — PURE reading-state policy (D14-20: ONE derivation
// owned by ONE module). Computes unread | in-progress | finished for
// standalone articles AND books from EXISTING rows — zero new measurement,
// zero React usage, zero Dexie queries of its own (the store-seam
// discipline this file mirrors from bookProgress.ts: components own the
// reads, this module owns the algebra). Views, counts, hairlines, the
// strip, LibraryRow, and BookRow all consume THIS module so counts cannot
// disagree with membership (D14-23/D14-24 structural agreement).
//
// Policy edges pinned by the 12-row truth table
// (tests/unit/library/reading-state.test.ts):
//   - Issue #240 (supersedes D14-18's "any location means started"):
//     opening is not reading. An unfinished reading is in progress only
//     once real reading has happened — its saved position has moved past
//     the opening (graphemeOffset > 0) OR it has accrued at least
//     IN_PROGRESS_MINIMUM_SECONDS of Time read (CONTEXT.md "In progress").
//     The open that follows adding a reading saves offset 0 and leaves it
//     unread. A book is in progress once any of its chapters is in
//     progress or finished.
//   - D14-19: book finished ⇔ ALL admitted chapters individually at/above
//     the threshold (D12-03; issue #206 made deriveBookProgress a text
//     ratio, so finishedness no longer reads it). A book with 39 of 40
//     chapters done is honestly in-progress; there is no second book-level
//     threshold to round up with.
//   - D14-21: a book whose chapter row is missing (unknown text length)
//     can never read finished — it stays honestly in-progress.
//
// Issue #246 — finished now delegates to content/completion's shared
// target algebra, including correction arbitration. Without corrections
// the truth table above is unchanged. Location remains the ONLY passage
// position and, with Time read, still decides unread vs in-progress for
// unfinished targets; corrections never manufacture or erase a resume
// position, so a reading marked unfinished stays unread unless real
// reading happened.
//
// Issue #259 (CONTEXT.md "Mark unread") — the Time read input is the time
// that COUNTS TOWARD in progress: a visit begun before the reading was last
// marked unread counts only in reading stats, never here
// (countsTowardInProgress / inProgressSecondsByArticle below). Callers pass
// snapshot.inProgressSecondsByArticleId, never the stats total.
import type {
  Book,
  CompletionRecord,
  LocationRecord,
  ReadingSessionRecord,
} from "../../content/schema";
import {
  articleCompletionFinished,
  completionTargetKey,
  entryFinished,
} from "../../content/completion";

const NO_COMPLETIONS: ReadonlyMap<string, CompletionRecord> = new Map();
const NO_TIME_READ: ReadonlyMap<string, number> = new Map();

/**
 * Issue #240 — the Time read (seconds) at which an unfinished reading counts
 * as in progress even while its saved position is still at the opening
 * (e.g. a reader on a long first page who has not turned it yet).
 */
export const IN_PROGRESS_MINIMUM_SECONDS = 30;

/** Issue #242 — did a reading's Time read just reach the in-progress
 * threshold? True only for the step that crosses it (before below, after at
 * or above), so a caller reacts once, never on every later save. */
export function crossesInProgressTime(secondsBefore: number, secondsAfter: number): boolean {
  return secondsBefore < IN_PROGRESS_MINIMUM_SECONDS && secondsAfter >= IN_PROGRESS_MINIMUM_SECONDS;
}

/** Issue #259 — does a visit's Time read count toward in progress? Not when
 * the visit began before the reading was last marked unread (Mark unread
 * gives that time up for in-progress purposes; reading stats keep it). */
export function countsTowardInProgress(
  session: Pick<ReadingSessionRecord, "startedAt">,
  markedUnreadAt: string | undefined,
): boolean {
  return markedUnreadAt === undefined || session.startedAt >= markedUnreadAt;
}

/** Issue #259 — the Time read that counts toward in progress, seconds per
 * article id: the stats fold's sessions (orphans excluded the same way)
 * minus visits begun before the article's Mark unread stamp. */
export function inProgressSecondsByArticle(
  sessions: readonly ReadingSessionRecord[],
  knownArticleIds: ReadonlySet<string>,
  markedUnreadAtOf: (articleId: string) => string | undefined,
): Map<string, number> {
  const seconds = new Map<string, number>();
  for (const session of sessions) {
    if (!knownArticleIds.has(session.articleId)) continue;
    if (!countsTowardInProgress(session, markedUnreadAtOf(session.articleId))) continue;
    seconds.set(session.articleId, (seconds.get(session.articleId) ?? 0) + session.activeSeconds);
  }
  return seconds;
}

/** Issue #240 — has real reading happened? Moved past the opening, or
 * spent at least IN_PROGRESS_MINIMUM_SECONDS reading. */
function hasRealReading(location: LocationRecord | undefined, secondsRead: number): boolean {
  return (location?.graphemeOffset ?? 0) > 0 || secondsRead >= IN_PROGRESS_MINIMUM_SECONDS;
}

/** The library reading-state union (D14-18/D14-19 — the LIB-07 vocabulary). */
export type ReadingState = "unread" | "in-progress" | "finished";

/**
 * percentRead (issue #67 review) — the ONE in-progress percent label
 * derivation for every surface (rows, book rows, the continue-reading rail).
 * The 97 cap is display policy, not algebra: an unfinished record never
 * DISPLAYS 98–100% (a 98–99% ratio floors there but still reads
 * "in-progress"; showing ~100% while the Finished chip hasn't arrived reads
 * as stuck). 100% belongs to the Finished chip alone.
 */
export function percentRead(progress: number): number {
  return Math.min(97, Math.floor(progress * 100));
}

/**
 * articleReadingState (D14-18) — the ONE standalone-article derivation.
 *
 * Finished uses the same correction/location arbitration as collections.
 * With no correction the original threshold edges are preserved, including
 * opened-zero-length articles. A finished correction can stand without a
 * location. An unfinished article is in progress only once real reading has
 * happened (issue #240); otherwise — merely opened, or never opened — it is
 * unread.
 *
 * @param location    The article's latest LocationRecord (caller folds), or
 *                    undefined when the article was never opened.
 * @param total       The article's normalized-text grapheme total
 *                    (`graphemeClusters(normalizeText(article), lang).length`).
 * @param completion  The article's completion record, if any.
 * @param secondsRead The article's accrued Time read in seconds — pass
 *                    `snapshot.inProgressSecondsByArticleId.get(id) ?? 0`
 *                    (issue #259 — time since the last Mark unread).
 */
export function articleReadingState(
  location: LocationRecord | undefined,
  total: number,
  completion?: CompletionRecord,
  secondsRead = 0,
): ReadingState {
  if (articleCompletionFinished(location, total, completion)) return "finished";
  return hasRealReading(location, secondsRead) ? "in-progress" : "unread";
}

/**
 * bookReadingState (D14-19/D14-21) — the ONE book-level derivation. Wraps
 * shared target-completion algebra (book corrections and per-chapter
 * corrections included). If unfinished, the book is in progress once any
 * declared chapter is in progress or finished (issue #240 — the chapter
 * reads through the same article rule); otherwise unread. Without
 * corrections the original declared-chapter denominator and
 * missing-chapter-row behavior are preserved.
 *
 * @param book              The Book record (its ordered chapterArticleIds
 *                          are the denominator).
 * @param latestByArticleId THE latest-location fold (max savedAt per
 *                          articleId) — pass snapshot.latestLocationByArticleId,
 *                          never raw rows (Issue #8: the snapshot owns the
 *                          fold; consumers never re-fold).
 * @param textLengthOf      Lookup for a chapter's normalized-text grapheme
 *                          total. Returns undefined when the chapter article
 *                          row is absent (partial import) — such chapters
 *                          count as UNFINISHED, never as errors.
 * @param completions       THE completion fold (snapshot.completionByTargetKey).
 * @param timeReadByArticleId THE in-progress Time read fold, seconds per
 *                          article id (snapshot.inProgressSecondsByArticleId —
 *                          issue #259: time since each chapter's Mark unread).
 */
export function bookReadingState(
  book: Book,
  latestByArticleId: ReadonlyMap<string, LocationRecord>,
  textLengthOf: (articleId: string) => number | undefined,
  completions: ReadonlyMap<string, CompletionRecord> = NO_COMPLETIONS,
  timeReadByArticleId: ReadonlyMap<string, number> = NO_TIME_READ,
): ReadingState {
  if (
    entryFinished(
      { kind: "book", bookId: book.id },
      {
        completionByKey: completions,
        latestLocationByArticleId: latestByArticleId,
        textLengthOf,
        chapterArticleIdsOf: () => book.chapterArticleIds,
      },
    )
  )
    return "finished";
  const begun = book.chapterArticleIds.some((id) => {
    const location = latestByArticleId.get(id);
    return (
      hasRealReading(location, timeReadByArticleId.get(id) ?? 0) ||
      articleCompletionFinished(
        location,
        textLengthOf(id),
        completions.get(completionTargetKey({ kind: "article", articleId: id })),
      )
    );
  });
  return begun ? "in-progress" : "unread";
}

/**
 * A standalone-article entry for countByState — the article id, its latest
 * (caller-folded) location, its normalized-text grapheme total, and its
 * Time read counting toward in progress in seconds (issue #240/#259; absent
 * reads as zero).
 */
export interface StandaloneArticleEntry {
  id: string;
  location?: LocationRecord;
  total: number;
  secondsRead?: number;
}

/**
 * countByState (D14-23/D14-24) — fold BOTH derivations into one tally so
 * counts CANNOT disagree with membership: each standalone article counts
 * once via articleReadingState; each book counts ONCE via bookReadingState
 * (matching D12-01 — chapters never count top-level).
 *
 * @param standalone        The standalone (non-chapter) article entries.
 * @param books             Every Book row.
 * @param latestByArticleId THE latest-location fold (max savedAt per
 *                          articleId) — pass snapshot.latestLocationByArticleId.
 * @param textLengthOf      Lookup for any article id's grapheme total
 *                          (chapters included); undefined when the row is
 *                          absent.
 * @param completions       THE completion fold (snapshot.completionByTargetKey).
 * @param timeReadByArticleId THE in-progress Time read fold (snapshot.inProgressSecondsByArticleId)
 *                          — the books' chapter input; standalone entries
 *                          carry their own secondsRead.
 */
export function countByState(
  standalone: StandaloneArticleEntry[],
  books: Book[],
  latestByArticleId: ReadonlyMap<string, LocationRecord>,
  textLengthOf: (articleId: string) => number | undefined,
  completions: ReadonlyMap<string, CompletionRecord> = NO_COMPLETIONS,
  timeReadByArticleId: ReadonlyMap<string, number> = NO_TIME_READ,
): Record<ReadingState, number> {
  const counts: Record<ReadingState, number> = {
    unread: 0,
    "in-progress": 0,
    finished: 0,
  };
  for (const entry of standalone) {
    counts[
      articleReadingState(
        entry.location,
        entry.total,
        completions.get(completionTargetKey({ kind: "article", articleId: entry.id })),
        entry.secondsRead ?? 0,
      )
    ] += 1;
  }
  for (const book of books) {
    counts[
      bookReadingState(book, latestByArticleId, textLengthOf, completions, timeReadByArticleId)
    ] += 1;
  }
  return counts;
}
