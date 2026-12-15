// src/ingestion/library/bookSummary.ts
// Issue #207 — what the shelf tile and the book page show about one book,
// derived over the ONE LibrarySnapshot through the same policy modules the
// book row uses (bookProgress.ts for book progress and the resume chapter,
// readingState.ts for finished), so a book reads the same in every view.
import type { Book, CanonicalArticle } from "../../content/schema";
import {
  bookGraphemeTotal,
  chapterOrdinal,
  deriveBookProgress,
  orderedLiveChapters,
  resolveResumeChapterId,
} from "./bookProgress";
import { bookReadingState } from "./readingState";
import { estimatedReadingTimeLabel } from "./readingStats";
import type { LibrarySnapshot } from "./librarySnapshot";

export interface BookSummary {
  /** Book progress in [0, 1] (CONTEXT.md "Book progress"). */
  progress: number;
  isFinished: boolean;
  /** The chapter reading resumes in: the last-read chapter while one
   * exists, else the first live chapter; null when no chapter is live. */
  resumeTargetId: string | null;
  /** True once the reader has a place in the book (it has been opened). */
  started: boolean;
  /** "Chapter N of M" numbering while mid-book, else null. */
  ordinal: number | null;
  chapterCount: number;
  /** The live chapters in the book's declared order (extras appended). */
  orderedChapters: CanonicalArticle[];
  estimatedReadingTime: string | undefined;
}

export function summarizeBook(
  book: Book,
  chapters: readonly CanonicalArticle[],
  snapshot: LibrarySnapshot,
): BookSummary {
  const totalOf = (id: string) => snapshot.totalsByArticleId.get(id);
  const progress = deriveBookProgress(book, snapshot.latestLocationByArticleId, totalOf);
  const resumeChapterId = resolveResumeChapterId(book, snapshot.latestLocationByArticleId);
  const orderedChapters = orderedLiveChapters(book, [...chapters]);
  const isFinished =
    bookReadingState(
      book,
      snapshot.latestLocationByArticleId,
      totalOf,
      snapshot.completionByTargetKey,
    ) === "finished";
  const inProgress = progress > 0 && !isFinished;
  return {
    progress,
    isFinished,
    resumeTargetId: resumeChapterId ?? orderedChapters[0]?.id ?? null,
    started: resumeChapterId !== null,
    ordinal:
      inProgress && resumeChapterId !== null ? chapterOrdinal(book, resumeChapterId) || null : null,
    chapterCount: book.chapterArticleIds.length,
    orderedChapters,
    estimatedReadingTime: estimatedReadingTimeLabel(bookGraphemeTotal(orderedChapters, totalOf)),
  };
}
