// src/reader/annotations/bookmarks.ts
// Bookmarks (CONTEXT.md): the pure rules. A bookmark marks one text block (a
// stop, blockStepping.ts) by the words that open it, and is found again by
// those words, under the same rule as a highlight (storedHighlight.ts).
// No DOM, no React.
import { resolveStoredHighlight } from "../../annotations/storedHighlight";
import { isHiddenByCorrections } from "../../content/corrections/engine";
import {
  articleGraphemeIndex,
  deriveQuoteSelector,
  isWhitespaceCluster,
} from "../../content/normalizeText";
import { textStamp } from "../../content/sameText";
import type { BookmarkRecord } from "../../content/schema";
import type { CanonicalArticle } from "../../content/types";
import { stopAtOffset, stopModel, type BlockStop } from "../blockStepping";

/** How much of a block's opening a bookmark remembers. */
const OPENING_MAX = 160;

export interface ResolvedBookmark {
  record: BookmarkRecord;
  /** The block it marks; null when its words can't be found, or not once. */
  stop: BlockStop | null;
}

/** A new bookmark on `stop`. */
export function bookmarkFor(
  article: CanonicalArticle,
  stop: BlockStop,
  id: string,
  now: string,
): BookmarkRecord {
  const { clusters } = articleGraphemeIndex(article);
  let end = Math.min(stop.end, stop.start + OPENING_MAX);
  if (end < stop.end) {
    // End on a whole word, unless one word is longer than all of it.
    let cut = end;
    while (cut > stop.start && !isWhitespaceCluster(clusters[cut]!)) cut--;
    if (cut > stop.start) end = cut;
  }
  const position = { start: stop.start, end };
  return {
    schemaVersion: 1,
    id,
    articleId: article.id,
    ...textStamp(article),
    position,
    quote: deriveQuoteSelector(article, position),
    note: "",
    createdAt: now,
    updatedAt: now,
  };
}

/** Find a stored bookmark in the article as read; null while its block is
 *  hidden by a correction (it returns with the block, as a highlight does). */
export function resolveBookmark(
  article: CanonicalArticle,
  record: BookmarkRecord,
): ResolvedBookmark | null {
  const found = resolveStoredHighlight(article, record);
  if (typeof found !== "string") {
    return { record, stop: stopAtOffset(stopModel(article), found.start) };
  }
  if (found === "orphan" && isHiddenByCorrections(article, record.quote)) return null;
  return { record, stop: null };
}

/** Reading order; ones that couldn't be placed come last. */
export function resolveBookmarks(
  article: CanonicalArticle,
  records: readonly BookmarkRecord[],
): ResolvedBookmark[] {
  return records
    .flatMap((record) => resolveBookmark(article, record) ?? [])
    .sort(
      (a, b) =>
        (a.stop?.start ?? Number.MAX_SAFE_INTEGER) - (b.stop?.start ?? Number.MAX_SAFE_INTEGER) ||
        a.record.createdAt.localeCompare(b.record.createdAt),
    );
}

/** The bookmarked place in a few words. */
export function bookmarkExcerpt(record: BookmarkRecord): string {
  return record.quote.exact.replace(/\s+/g, " ").trim();
}
