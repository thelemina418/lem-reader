// src/reader/loading/loadingLabel.ts
// Issue #205 — what the reader's loading card says. A book chapter names
// itself by its place in the book and its title ("Opening Chapter 4: The
// Long Field"); everything else keeps the article route's long-standing
// "Opening article…" (pinned by tests). Screen readers hear the shorter
// form once ("Opening Chapter 4").
import type { Book, CanonicalArticle } from "../../content/schema";
import { chapterOrdinal } from "../../ingestion/library/bookProgress";
import { effectiveTitle } from "../../ingestion/library/effectiveMetadata";

export const OPENING_ARTICLE = "Opening article…";

export interface LoadingLabel {
  /** The card's visible line. */
  text: string;
  /** The one polite announcement. */
  announcement: string;
}

/** The slice of the library snapshot the label reads. */
export interface LoadingLabelLibrary {
  books: readonly Book[];
  chaptersByBook: ReadonlyMap<string, readonly CanonicalArticle[]>;
}

const PLAIN: LoadingLabel = { text: OPENING_ARTICLE, announcement: OPENING_ARTICLE };

/**
 * A title that already opens with its own chapter number ("Chapter 4. The
 * Long Field", "CHAPTER 4 — The Long Field") would read the number twice
 * after "Opening Chapter 4:" — drop that lead-in. A title that is only the
 * lead-in leaves nothing to add.
 */
export function chapterTitleRest(title: string, ordinal: number): string {
  const lead = new RegExp(`^\\s*chapter\\s+${ordinal}(?![0-9])\\s*[.:\\-–—]?\\s*`, "iu");
  return title.replace(lead, "").trim();
}

/**
 * The loading line for the article being opened. `library` is null while
 * the library snapshot is still loading (the chapter cannot be named yet).
 */
export function loadingLabel(articleId: string, library: LoadingLabelLibrary | null): LoadingLabel {
  if (library === null) return PLAIN;
  const book = library.books.find((b) => b.chapterArticleIds.includes(articleId));
  if (!book) return PLAIN;
  const ordinal = chapterOrdinal(book, articleId);
  if (ordinal === 0) return PLAIN;
  const chapter = library.chaptersByBook.get(book.id)?.find((c) => c.id === articleId);
  const announcement = `Opening Chapter ${ordinal}`;
  const rest = chapter ? chapterTitleRest(effectiveTitle(chapter), ordinal) : "";
  return { text: rest.length > 0 ? `${announcement}: ${rest}` : announcement, announcement };
}
