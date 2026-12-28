// src/annotations/skips.ts
// Skipped sections (CONTEXT.md): stretches in the middle of a highlight that
// aren't part of it. The highlight stays ONE passage, with one range, one note
// and one place in every list; `record.skips` says which of its words are left
// out.
//
// Stored offsets are graphemes into `quote.exact`, not into the article: the
// passage is found again by those exact words, so the skips travel with them.
// A passage found only by its surroundings has other words inside, where the
// offsets would leave out the wrong ones; storedHighlight.ts therefore shows a
// highlight with skips only on an exact match.
//
// Pure: no DOM, no React.
import type { CanonicalArticle, HighlightRecord } from "../content/schema";
import {
  articleGraphemeIndex,
  graphemeClusters,
  isWhitespaceCluster,
} from "../content/normalizeText";
import type { TextPositionSelector } from "../content/normalizeText";

export type Span = TextPositionSelector;

/** What stands for the left-out words wherever the passage is written out. */
export const SKIP_MARK = " … ";

/** `within` minus `skips`, in order. Skips that fall outside are ignored. */
export function keptSpans(within: Span, skips: readonly Span[]): Span[] {
  const kept: Span[] = [];
  let from = within.start;
  for (const skip of skips) {
    if (skip.start <= from || skip.end >= within.end) continue;
    kept.push({ start: from, end: skip.start });
    from = skip.end;
  }
  kept.push({ start: from, end: within.end });
  return kept;
}

/** The record's skips as article offsets, for a passage starting at `start`. */
export function skipsAt(record: Pick<HighlightRecord, "skips">, start: number): Span[] {
  return (record.skips ?? []).map((s) => ({ start: start + s.start, end: start + s.end }));
}

/** A shown highlight's skipped sections, in article offsets: as the adjusting
 *  handles have them (`liveSkips`), else as stored. */
export function resolvedSkips(h: {
  record: Pick<HighlightRecord, "skips">;
  resolvedPosition: Span | null;
  liveSkips?: readonly Span[];
}): readonly Span[] {
  return h.liveSkips ?? (h.resolvedPosition ? skipsAt(h.record, h.resolvedPosition.start) : []);
}

/** Article offsets back to what is stored; undefined when there are none, so
 *  a highlight without skips keeps the row it always had. */
export function storedSkips(position: Span, skips: readonly Span[]): Span[] | undefined {
  if (skips.length === 0) return undefined;
  return skips.map((s) => ({ start: s.start - position.start, end: s.end - position.start }));
}

type Quoted = Pick<HighlightRecord, "quote" | "skips">;

/** The passage's kept stretches as text, each with where it starts in the
 *  stored quote (graphemes). One entry, the whole quote, without skips. */
export function quoteParts(record: Quoted): { text: string; span: Span }[] {
  const { exact } = record.quote;
  const clusters = record.skips?.length ? graphemeClusters(exact, "en") : null;
  if (clusters === null) return [{ text: exact, span: { start: 0, end: Infinity } }];
  return keptSpans({ start: 0, end: clusters.length }, record.skips!).map((span) => {
    let { start, end } = span;
    while (start < end && isWhitespaceCluster(clusters[start]!)) start++;
    while (end > start && isWhitespaceCluster(clusters[end - 1]!)) end--;
    return { text: clusters.slice(start, end).join(""), span: { start, end } };
  });
}

/** The stored quote with "…" where words were skipped. */
export function quoteText(record: Quoted): string {
  return quoteParts(record)
    .map((p) => p.text)
    .join(SKIP_MARK);
}

/** Which stretch of a highlight one drawn piece is. */
export interface HighlightPiece {
  /** Set on a skipped section: its place among the highlight's skips. */
  skip?: number;
  /** Set on every kept stretch after the first, which never carries the
   *  highlight's DOM id. */
  continuation?: true;
}

/**
 * One drawn highlight as the disjoint pieces the slicers cut: kept stretches
 * and the skipped sections between them. The spaces around a skipped section
 * are drawn with it, so the fill ends at the last kept word.
 */
export function splitAtSkips<T extends { position: Span }>(
  article: CanonicalArticle,
  entry: T,
  skips: readonly Span[],
): (T & HighlightPiece)[] {
  if (skips.length === 0) return [entry];
  const { clusters } = articleGraphemeIndex(article);
  const drawn = skips.map(({ start, end }) => {
    while (start - 1 > entry.position.start && isWhitespaceCluster(clusters[start - 1] ?? ""))
      start--;
    while (end + 1 < entry.position.end && isWhitespaceCluster(clusters[end] ?? "")) end++;
    return { start, end };
  });
  const kept = keptSpans(entry.position, drawn);
  const pieces: (T & HighlightPiece)[] = kept.map((position, i) =>
    i === 0 ? { ...entry, position } : { ...entry, position, continuation: true },
  );
  drawn.forEach((position, skip) => pieces.push({ ...entry, position, skip }));
  return pieces.sort((a, b) => a.position.start - b.position.start);
}
