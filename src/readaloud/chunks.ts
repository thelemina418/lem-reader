// src/readaloud/chunks.ts
// Issue #40 — sentence-chunked utterances over the D-05 substrate (spike 0009
// F2 + F5). ONE pure function turns a canonical article into the ordered
// utterance queue: each chunk carries the utterance text AND the canonical
// article-global grapheme range it covers, plus the UTF-16 → grapheme map the
// engine uses to translate boundary charIndexes (spike 0009 F5 — charIndex is
// ephemeral UTF-16 into the utterance's own text; canonical grapheme offsets
// are the only durable currency).
//
// Issue #43 — the spoken channel follows the document honestly (acceptance
// flow O7): a link's TEXT is spoken (hrefs never enter the D-05 substrate),
// code-block and unsupported blocks are skipped SILENTLY (the marker visibly
// hops the gap), a figure is skipped but its caption reads, and footnote
// bodies read at document end. The rules live HERE, not in normalizeText —
// the D-05 substrate is the persistence contract (locations, highlights,
// pagination all address it) and must never shift; the spoken channel is a
// lens over it. Chunks also carry their SkipUnits — the sentence/paragraph
// ordinals the #43 transport skip controls ride.
//
// Pure domain logic — no DOM, no speech APIs, no React. jsdom-safe.

import type { Block, CanonicalArticle } from "../content/types";
import {
  articleGraphemeIndex,
  footnoteRows,
  graphemeClusters,
  inlineText,
  mainTextLength,
} from "../content/normalizeText";
import { footnoteReferenceSpans } from "../content/footnoteReferences";

/** The skip units (issue #43): sentenceIndex — the ordinal of a chunk's
 * sentence across the whole speakable stream (all pieces of one over-budget
 * sentence share it); paragraphIndex — the ordinal of the speakable paragraph
 * unit (top-level body block or footnote body) the chunk starts in. Both
 * count ONLY speakable units — skipped blocks (code/unsupported/figure
 * media) produce no unit, so a skip lands on the next speakable text and the
 * marker visibly hops the gap. */
export interface SkipUnits {
  sentenceIndex: number;
  paragraphIndex: number;
}

/** One sentence-sized utterance. startGrapheme is inclusive, endGrapheme
 * exclusive, both canonical article-global grapheme offsets (D-05). */
export interface SpeechChunk {
  text: string;
  startGrapheme: number;
  endGrapheme: number;
  /**
   * Map from UTF-16 code-unit index within `text` → grapheme ordinal within
   * the chunk (canonical = startGrapheme + ordinal). Length text.length + 1;
   * the trailing entry is the past-the-end ordinal so an end-exclusive
   * charIndex maps cleanly. Built with the article's own locale so the
   * segmentation matches the D-05 substrate.
   */
  utf16ToGrapheme: readonly number[];
  /** The skip units the #43 transport controls ride (see SkipUnits). */
  units: SkipUnits;
}

/**
 * Safety budget per utterance (graphemes). Sentence segmentation alone can
 * produce pathological "sentences" (un-punctuated run-on transcripts); the
 * spec's own ceiling is 32,767 characters and Chrome's Google voices cut long
 * utterances at ~14 s (spike 0009 §2.3). 250 graphemes is several normal
 * sentences' worth of headroom under both.
 */
export const MAX_CHUNK_GRAPHEMES = 250;

/**
 * Chunk the article's SPOKEN channel into sentence-sized utterances.
 *
 * - The spoken channel is the D-05 normalized text minus what read-aloud
 *   skips silently (O7): code-block sources, unsupported-block disclosures,
 *   and figure media (alt) — figures contribute their caption only. Footnote
 *   bodies stay at document end (the substrate's own ordering).
 * - Sentence boundaries come from Intl.Segmenter (sentence granularity, the
 *   article's own lang) over each speakable range separately, so sentences
 *   align with document blocks.
 * - Whitespace-only segments are skipped — nothing to speak, nothing to
 *   track.
 * - Segments over MAX_CHUNK_GRAPHEMES are split at whitespace-cluster
 *   boundaries (hard cut only if a window has no whitespace — a run-on
 *   unbroken span).
 *
 * Offsets stay canonical end-to-end: a chunk's [startGrapheme, endGrapheme)
 * range is exact against the article's cluster array regardless of splitting
 * or skipping (the skipped ranges simply belong to no chunk — progress and
 * the marker hop across them without losing ground).
 */
/** Issue #244 — an assignment's canonical grapheme range (the clip shape
 * the speech channel and the assignment windows share). */
export interface SpeechScope {
  start: number;
  end: number;
}

/**
 * Issue #58 — the CONTINUOUS speech scope for a session starting at
 * `startOffset`. The notes are reference material, not reading: a session
 * started in the main text stops at the main text's end; a session started
 * inside a note reads that note and stops at its end (a position between
 * rows — the separator — belongs to the note that follows it). An
 * assignment range (issue #244) still clips the result. Returns undefined
 * when nothing needs clipping (no notes, no assignment) — the whole article
 * speaks, byte-identical to before.
 */
export function speechScopeForStart(
  article: CanonicalArticle,
  startOffset: number,
  assignment?: SpeechScope,
): SpeechScope | undefined {
  const rows = footnoteRows(article);
  if (rows.length === 0) return assignment;
  const mainEnd = mainTextLength(article);
  let scope: SpeechScope = { start: 0, end: mainEnd };
  if (startOffset > mainEnd || (startOffset === mainEnd && mainEnd === 0)) {
    const row = rows.find((r) => startOffset < r.start + r.length) ?? rows.at(-1)!;
    scope = { start: row.start, end: row.start + row.length };
  }
  if (assignment === undefined) return scope;
  return {
    start: Math.max(scope.start, assignment.start),
    end: Math.min(scope.end, assignment.end),
  };
}

export function chunkArticleForSpeech(
  article: CanonicalArticle,
  scope?: SpeechScope,
): SpeechChunk[] {
  const index = articleGraphemeIndex(article);
  const clusters = index.clusters;
  if (clusters.length === 0) return [];

  const chunks: SpeechChunk[] = [];
  const segmenter = new Intl.Segmenter(article.lang, {
    granularity: "sentence",
  });
  const silent = silentMarkerClusters(article, clusters);
  let sentenceIndex = 0;
  for (const [paragraphIndex, fullRange] of speakableRanges(article, index).entries()) {
    // Issue #244 — a chapter assignment clips the speakable channel to its
    // canonical range: speech physically cannot cross the assigned chapter
    // end (a 250-grapheme chunk straddling the boundary would overshoot it).
    // The clip is a plain intersection; a range wholly outside the scope
    // contributes nothing (skipped ranges already spend no offsets).
    const range = scope
      ? {
          start: Math.max(fullRange.start, scope.start),
          end: Math.min(fullRange.end, scope.end),
        }
      : fullRange;
    if (range.end <= range.start) continue;
    // Segment the range's OWN text and map segment spans back to canonical
    // ordinals through the shared per-range UTF-16 → grapheme map — the same
    // discipline the per-block index builds (never segment a joined string
    // and split on separators).
    const rangeMap = buildUtf16ToGraphemeMap(clusters, range.start, range.end);
    for (const segment of segmenter.segment(clusters.slice(range.start, range.end).join(""))) {
      const localStart = rangeMap[segment.index];
      const localEnd = rangeMap[segment.index + segment.segment.length];
      if (localStart === undefined || localEnd === undefined) continue; // defensive
      let start = range.start + localStart;
      let end = range.start + localEnd;
      // Trim the segment's canonical range to its non-whitespace clusters:
      // sentence segments carry trailing (and leading) whitespace no
      // utterance needs to speak.
      while (start < end && isWhitespaceCluster(clusters[start]!)) start++;
      while (end > start && isWhitespaceCluster(clusters[end - 1]!)) end--;
      if (end <= start) continue; // whitespace-only segment
      pushChunksForRange(clusters, start, end, chunks, { sentenceIndex, paragraphIndex }, silent);
      sentenceIndex += 1;
    }
  }
  return chunks;
}

/**
 * The spoken channel's paragraph units, in document order: the canonical
 * [start, end) grapheme ranges a read-aloud session may speak (O7).
 *
 * Speakable whole: headings, paragraphs, blockquotes, lists, and the visible
 * footnote-reference markers. Caption-only: figures (the media is skipped —
 * the caption is the figure's honest spoken text). Silent: code-block
 * sources, unsupported-block disclosures (they are visible disclosures on the
 * page, but speech skips them), and the block separators. Footnote bodies
 * follow at document end — the substrate's own ordering.
 */
function speakableRanges(
  article: CanonicalArticle,
  index: ReturnType<typeof articleGraphemeIndex>,
): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  article.blocks.forEach((block: Block, i: number) => {
    const start = index.blockStartOffsets[i]!;
    const len = index.perBlockLengths[i]!;
    if (len === 0) return;
    switch (block.kind) {
      case "heading":
      case "paragraph":
      case "blockquote":
      case "bulleted-list":
      case "numbered-list":
      case "embed-card": // spec #81: the stream holds only title + post text
        ranges.push({ start, end: start + len });
        break;
      case "footnote-reference":
        break; // issue #55 — a marker is never spoken (legacy block form)
      case "figure": {
        // O7 — the figure is skipped but its caption reads. The figure's
        // normalized contribution is `[alt, captionText].filter(Boolean)
        // .join("\n")`, so a non-empty caption always occupies the TAIL of
        // the contribution: its range is the last captionLen clusters.
        const captionLen = graphemeClusters(inlineText(block.caption), article.lang).length;
        if (captionLen > 0) ranges.push({ start: start + len - captionLen, end: start + len });
        break;
      }
      case "code-block":
      case "unsupported":
        break; // skipped silently — the marker hops the gap
    }
  });
  // Footnote bodies — document end, one speakable unit per non-empty body.
  // Issue #235: the canonical rows come from the substrate's ONE derivation
  // (footnoteRows — the offsets normalizeText itself produces). Empty bodies
  // are no rows (normalizeText filters them out of the join, so they spend
  // no separator); a row's [start, start+length) is exactly its speakable
  // span.
  for (const row of footnoteRows(article)) {
    ranges.push({ start: row.start, end: row.start + row.length });
  }
  return ranges;
}

/**
 * Push chunk(s) covering the canonical cluster range [from, to), splitting at
 * whitespace clusters when the range exceeds MAX_CHUNK_GRAPHEMES. Split
 * points prefer the whitespace cluster nearest the budget edge — the
 * separator whitespace belongs to neither piece (words stay whole, spoken
 * text never ends/starts with a dangling space); a whitespace-free window
 * hard-cuts at the budget (a run-on unbroken span). Every chunk pushed
 * carries the caller's sentence/paragraph skip indices.
 */
function pushChunksForRange(
  clusters: readonly string[],
  from: number,
  to: number,
  out: SpeechChunk[],
  units: SkipUnits,
  silent: ReadonlySet<number>,
): void {
  const push = (start: number, end: number) => {
    const chunk = buildChunk(clusters, start, end, units, silent);
    if (chunk.text.trim().length > 0) out.push(chunk); // a marker-only piece says nothing
  };
  let cursor = from;
  while (cursor < to) {
    const remaining = to - cursor;
    if (remaining <= MAX_CHUNK_GRAPHEMES) {
      push(cursor, to);
      return;
    }
    // Prefer a cut just after a whitespace cluster at or before the budget
    // edge, so the spoken piece does not end mid-word.
    const budgetEdge = cursor + MAX_CHUNK_GRAPHEMES;
    let cut = -1;
    for (let i = budgetEdge - 1; i > cursor; i--) {
      if (isWhitespaceCluster(clusters[i]!)) {
        cut = i; // the whitespace itself belongs to neither piece
        break;
      }
    }
    if (cut <= cursor) {
      // No whitespace in the window — hard cut at the budget edge.
      push(cursor, budgetEdge);
      cursor = budgetEdge;
    } else {
      push(cursor, cut);
      cursor = cut + 1; // skip the separator whitespace
    }
  }
}

function isWhitespaceCluster(cluster: string): boolean {
  return /^[\t\n\f\r ]+$/.test(cluster);
}

/**
 * Build the UTF-16 code-unit index → grapheme-ordinal map for the cluster
 * range [start, end): entry u is the ordinal of the cluster owning UTF-16
 * index u, and the trailing entry is the past-the-end ordinal so an
 * end-exclusive charIndex maps cleanly. The joined clusters ARE the text,
 * so the map's length is exactly text.length + 1. Shared by the per-range
 * maps and each per-chunk map.
 */
function buildUtf16ToGraphemeMap(
  clusters: readonly string[],
  start: number,
  end: number,
): number[] {
  let totalUnits = 0;
  for (let i = start; i < end; i++) totalUnits += clusters[i]!.length;
  const map = new Array<number>(totalUnits + 1);
  let u16 = 0;
  for (let g = 0; g < end - start; g++) {
    const len = clusters[start + g]!.length;
    for (let k = 0; k < len; k++) {
      map[u16 + k] = g;
    }
    u16 += len;
  }
  map[totalUnits] = end - start;
  return map;
}

/**
 * Issue #55 — the canonical clusters read-aloud never speaks: every Footnote
 * reference marker plus the one whitespace cluster before it (the run-join
 * space) — and the one after it when punctuation follows — so "The claim 1
 * is supported" is spoken "The claim is supported" and "Next † ." "Next.".
 * The clusters keep their place in the coordinate stream — chunks still
 * cover them, only the utterance text omits them.
 */
function silentMarkerClusters(
  article: CanonicalArticle,
  clusters: readonly string[],
): ReadonlySet<number> {
  const silent = new Set<number>();
  for (const span of footnoteReferenceSpans(article)) {
    for (let g = span.start; g < span.end; g++) silent.add(g);
    if (span.start > 0 && isWhitespaceCluster(clusters[span.start - 1]!))
      silent.add(span.start - 1);
    // "Next † ." — the run-join space before trailing punctuation goes too.
    const after = clusters[span.end];
    const next = clusters[span.end + 1];
    if (
      after !== undefined &&
      isWhitespaceCluster(after) &&
      next !== undefined &&
      !/^[\p{L}\p{N}\s]/u.test(next)
    ) {
      silent.add(span.end);
    }
  }
  return silent;
}

/** Build one chunk covering [start, end): the spoken text and its per-chunk
 * UTF-16 → chunk-grapheme map. The text is clusters[start..end) joined,
 * minus the silent marker clusters; the map still points every UTF-16 index
 * at its true chunk-local grapheme ordinal, so boundaries stay aligned. */
function buildChunk(
  clusters: readonly string[],
  start: number,
  end: number,
  units: SkipUnits,
  silent: ReadonlySet<number>,
): SpeechChunk {
  let hasSilent = false;
  for (let g = start; g < end && !hasSilent; g++) hasSilent = silent.has(g);
  if (!hasSilent) {
    const text = clusters.slice(start, end).join("");
    const utf16ToGrapheme = buildUtf16ToGraphemeMap(clusters, start, end);
    return { text, startGrapheme: start, endGrapheme: end, utf16ToGrapheme, units };
  }
  let text = "";
  const utf16ToGrapheme: number[] = [];
  for (let g = start; g < end; g++) {
    if (silent.has(g)) continue;
    const cluster = clusters[g]!;
    for (let k = 0; k < cluster.length; k++) utf16ToGrapheme.push(g - start);
    text += cluster;
  }
  utf16ToGrapheme.push(end - start);
  return { text, startGrapheme: start, endGrapheme: end, utf16ToGrapheme, units };
}
