// src/annotations/adjust.ts
// Issue #258 — Highlight adjusting (CONTEXT.md): the pure rules for moving an
// existing highlight's two ends. No DOM, no React, no side effects.
//
// Every value is an article-global D-05 grapheme offset over the READING
// article (the same substrate capture.ts and the stored position use), so a
// hidden block — absent from the reading substrate — can never join an
// adjusted extent.
//
// The rules (the "same rules as a new highlight", capture.ts):
//   - one region: the main text, or the one note the highlight lies in
//     (issue #65 — a highlight never spans regions);
//   - each end lies in eligible text (D5-07: never in an unsupported block —
//     the endpoint rule creation applies; interior blocks are not walked);
//   - highlights touch but never overlap (D5-13, overlap.ts): an end stops at
//     a neighboring highlight's edge — no merging;
//   - the two ends never come closer than one word: an extent always holds
//     at least one whole word.
//
// A word is a maximal run of non-whitespace grapheme clusters (the
// isWhitespaceCluster set — the separators normalizeText collapses), so
// punctuation stays with its word: predictable stops, one per word.
import type { CanonicalArticle } from "../content/types";
import type { HighlightRecord } from "../content/schema";
import {
  articleGraphemeIndex,
  deriveQuoteSelector,
  footnoteRowAt,
  isWhitespaceCluster,
  mainTextLength,
} from "../content/normalizeText";
import type { TextPositionSelector } from "../content/normalizeText";
import { textStamp } from "../content/sameText";
import { keptSpans, storedSkips } from "./skips";

/** Which end of the highlight a handle moves. */
export type AdjustEnd = "start" | "end";

/** A keyboard step: a word (default) or a single character (modifier). */
export type AdjustUnit = "word" | "character";

/**
 * The span an adjusted highlight may occupy: its region, narrowed to the gap
 * between its neighbors. Computed once when adjusting begins — the extent
 * only ever moves inside this gap, so the bounds never change mid-session.
 */
export interface AdjustLimits {
  /** Lowest offset the start may take (inclusive). */
  readonly lower: number;
  /** Highest offset the end may take (inclusive, end-exclusive coordinate). */
  readonly upper: number;
}

function isSpace(clusters: readonly string[], i: number): boolean {
  const c = clusters[i];
  return c === undefined || isWhitespaceCluster(c);
}

/** The block a main-text cluster belongs to, or -1 in the notes region or a
 * separator. Binary search over the per-article block start offsets. */
function blockIndexAt(article: CanonicalArticle, offset: number): number {
  const { blockStartOffsets, perBlockLengths } = articleGraphemeIndex(article);
  let lo = 0;
  let hi = article.blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = blockStartOffsets[mid]!;
    if (offset < start) hi = mid - 1;
    else if (offset >= start + perBlockLengths[mid]!) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** D5-07 at one cluster: notes are eligible text; in the main text, the
 * cluster's block must not be unsupported content (capture.ts
 * isEligibleBlock — the one ineligible kind). */
function isEligibleCluster(article: CanonicalArticle, offset: number): boolean {
  if (offset >= mainTextLength(article)) return true;
  const block = article.blocks[blockIndexAt(article, offset)];
  return block !== undefined && block.kind !== "unsupported";
}

/**
 * The bounds an adjusted `position` may move within: its region (the main
 * text, or its note's row), narrowed to the nearest neighboring highlight on
 * each side. `others` are the other highlights' rendered ranges (the
 * adjusted highlight itself excluded); one that already overlaps `position`
 * (unreachable under D5-13) is ignored rather than collapsing the gap.
 */
export function adjustLimits(
  article: CanonicalArticle,
  position: TextPositionSelector,
  others: readonly TextPositionSelector[],
): AdjustLimits {
  const row = footnoteRowAt(article, position.start);
  let lower = row ? row.start : 0;
  let upper = row ? row.start + row.length : mainTextLength(article);
  for (const other of others) {
    if (other.end <= position.start) lower = Math.max(lower, other.end);
    else if (other.start >= position.end) upper = Math.min(upper, other.start);
  }
  return { lower, upper };
}

/** Is `offset` a place the start can rest, in `unit` terms? */
function isStartStop(clusters: readonly string[], offset: number, unit: AdjustUnit): boolean {
  if (isSpace(clusters, offset)) return false;
  return unit === "character" || isSpace(clusters, offset - 1);
}

/** Is `offset` a place the end can rest, in `unit` terms? */
function isEndStop(clusters: readonly string[], offset: number, unit: AdjustUnit): boolean {
  if (isSpace(clusters, offset - 1)) return false;
  return unit === "character" || isSpace(clusters, offset);
}

/** The closest the end may come: the end of the first whole word starting
 * at or after `start` — an extent always holds at least one whole word. */
function minEndFor(clusters: readonly string[], start: number, upper: number): number {
  let s = start;
  while (s < upper && !isStartStop(clusters, s, "word")) s++;
  let e = s + 1;
  while (e < upper && !isEndStop(clusters, e, "word")) e++;
  return e;
}

/** The furthest the start may go: the start of the last whole word ending at
 * or before `end`. */
function maxStartFor(clusters: readonly string[], end: number, lower: number): number {
  let e = end;
  while (e > lower && !isEndStop(clusters, e, "word")) e--;
  let s = e - 1;
  while (s > lower && !isStartStop(clusters, s, "word")) s--;
  return s;
}

function isValid(
  article: CanonicalArticle,
  extent: TextPositionSelector,
  limits: AdjustLimits,
  end: AdjustEnd,
  offset: number,
  unit: AdjustUnit,
): boolean {
  const { clusters } = articleGraphemeIndex(article);
  if (offset < limits.lower || offset > limits.upper) return false;
  if (end === "start") {
    return (
      isStartStop(clusters, offset, unit) &&
      offset <= maxStartFor(clusters, extent.end, limits.lower) &&
      isEligibleCluster(article, offset)
    );
  }
  return (
    isEndStop(clusters, offset, unit) &&
    offset >= minEndFor(clusters, extent.start, limits.upper) &&
    isEligibleCluster(article, offset - 1)
  );
}

function withEnd(extent: TextPositionSelector, end: AdjustEnd, offset: number) {
  return end === "start"
    ? { start: offset, end: extent.end }
    : { start: extent.start, end: offset };
}

/**
 * Move one end a word (or a character) forward (+1) or back (-1). Stops at
 * the limits, the one-word minimum, and ineligible text; when no valid stop
 * lies that way the extent is returned unchanged (the same object).
 */
export function stepEnd(
  article: CanonicalArticle,
  extent: TextPositionSelector,
  limits: AdjustLimits,
  end: AdjustEnd,
  direction: 1 | -1,
  unit: AdjustUnit,
): TextPositionSelector {
  const from = extent[end];
  for (let o = from + direction; o >= limits.lower && o <= limits.upper; o += direction) {
    if (isValid(article, extent, limits, end, o, unit)) return withEnd(extent, end, o);
  }
  return extent;
}

/**
 * Place one end at `offset` (a drag), snapped to words: the start to the
 * beginning of the word at or after the point, the end to the end of the
 * word at or before it. A point past a limit, inside the one-word minimum or
 * on ineligible text settles on the nearest valid stop back toward the end's
 * current place — which is always valid, so the walk always ends.
 */
export function placeEnd(
  article: CanonicalArticle,
  extent: TextPositionSelector,
  limits: AdjustLimits,
  end: AdjustEnd,
  offset: number,
): TextPositionSelector {
  const { clusters } = articleGraphemeIndex(article);
  let target = Math.max(limits.lower, Math.min(limits.upper, offset));
  if (end === "start") {
    // Inside a word: back to its first letter; in a gap: on to the next word.
    if (!isSpace(clusters, target)) {
      while (target > limits.lower && !isSpace(clusters, target - 1)) target--;
    } else {
      while (target < limits.upper && isSpace(clusters, target)) target++;
    }
  } else if (!isSpace(clusters, target - 1)) {
    // Inside a word: on to its last letter; in a gap: back to the word before.
    while (target < limits.upper && !isSpace(clusters, target)) target++;
  } else {
    while (target > limits.lower && isSpace(clusters, target - 1)) target--;
  }
  const current = extent[end];
  if (target === current) return extent;
  const toward = Math.sign(current - target);
  for (let o = target; o !== current; o += toward) {
    if (isValid(article, extent, limits, end, o, "word")) return withEnd(extent, end, o);
  }
  return extent;
}

// ── Skipped sections (skips.ts) ──────────────────────────────────────────────

/** What a session shapes: the passage's ends, and the sections skipped in it. */
export interface AdjustPassage {
  readonly extent: TextPositionSelector;
  readonly skips: readonly TextPositionSelector[];
}

/** One handle: an end of the passage (`skip` null) or of a skipped section. */
export interface AdjustHandle {
  readonly skip: number | null;
  readonly end: AdjustEnd;
}

/** The span a handle belongs to and the bounds that span moves within. The
 * passage's own ends stop a word short of the nearest skipped section; a
 * skipped section keeps a whole word of the passage on either side of it. */
function handleFrame(
  article: CanonicalArticle,
  { extent, skips }: AdjustPassage,
  limits: AdjustLimits,
  handle: AdjustHandle,
): { span: TextPositionSelector; limits: AdjustLimits } {
  if (handle.skip === null) {
    const span =
      handle.end === "start"
        ? { start: extent.start, end: skips[0]?.start ?? extent.end }
        : { start: skips[skips.length - 1]?.end ?? extent.start, end: extent.end };
    return { span, limits };
  }
  const { clusters } = articleGraphemeIndex(article);
  const before = skips[handle.skip - 1]?.end ?? extent.start;
  const after = skips[handle.skip + 1]?.start ?? extent.end;
  return {
    span: skips[handle.skip]!,
    limits: {
      lower: minEndFor(clusters, before, after),
      upper: maxStartFor(clusters, after, before),
    },
  };
}

function withHandle(passage: AdjustPassage, handle: AdjustHandle, offset: number): AdjustPassage {
  if (handle.skip === null) {
    return { ...passage, extent: withEnd(passage.extent, handle.end, offset) };
  }
  return {
    ...passage,
    skips: passage.skips.map((s, i) => (i === handle.skip ? withEnd(s, handle.end, offset) : s)),
  };
}

/** `stepEnd` for any of the passage's handles; the same object when it can't
 * move that way. */
export function stepHandle(
  article: CanonicalArticle,
  passage: AdjustPassage,
  limits: AdjustLimits,
  handle: AdjustHandle,
  direction: 1 | -1,
  unit: AdjustUnit,
): AdjustPassage {
  const frame = handleFrame(article, passage, limits, handle);
  const next = stepEnd(article, frame.span, frame.limits, handle.end, direction, unit);
  return next === frame.span ? passage : withHandle(passage, handle, next[handle.end]);
}

/** `placeEnd` for any of the passage's handles. */
export function placeHandle(
  article: CanonicalArticle,
  passage: AdjustPassage,
  limits: AdjustLimits,
  handle: AdjustHandle,
  offset: number,
): AdjustPassage {
  const frame = handleFrame(article, passage, limits, handle);
  const next = placeEnd(article, frame.span, frame.limits, handle.end, offset);
  return next === frame.span ? passage : withHandle(passage, handle, next[handle.end]);
}

/** The whole words of a span, in order. */
function wordsIn(clusters: readonly string[], span: TextPositionSelector): TextPositionSelector[] {
  const words: TextPositionSelector[] = [];
  let start = -1;
  for (let i = span.start; i <= span.end; i++) {
    const inWord = i < span.end && !isSpace(clusters, i);
    if (inWord && start === -1) start = i;
    else if (!inWord && start !== -1) {
      words.push({ start, end: i });
      start = -1;
    }
  }
  return words;
}

/**
 * Skip one word in the middle of the stretch the reader is working on (the
 * one beside `near`), or of the longest stretch when that one is too short; the new
 * section's handles then take it from there. Null when no stretch has a word
 * to spare: each side of a skipped section keeps one.
 */
export function addSkip(
  article: CanonicalArticle,
  passage: AdjustPassage,
  near: AdjustHandle,
): { passage: AdjustPassage; index: number } | null {
  const { clusters } = articleGraphemeIndex(article);
  const stretches = keptSpans(passage.extent, passage.skips).map((s) => wordsIn(clusters, s));
  const beside =
    near.skip === null
      ? near.end === "start"
        ? 0
        : stretches.length - 1
      : near.skip + (near.end === "end" ? 1 : 0);
  const order = stretches
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(b === beside) - Number(a === beside) || stretches[b]!.length - stretches[a]!.length,
    );
  for (const index of order) {
    const words = stretches[index]!;
    const middle = Math.floor(words.length / 2);
    const spare = words
      .slice(1, -1)
      .filter((w) => isEligibleCluster(article, w.start))
      .sort((a, b) => Math.abs(words.indexOf(a) - middle) - Math.abs(words.indexOf(b) - middle));
    if (spare[0] === undefined) continue;
    const skips = [...passage.skips];
    skips.splice(index, 0, spare[0]);
    return { passage: { ...passage, skips }, index };
  }
  return null;
}

/** Take a skipped section back into the passage. */
export function removeSkip(passage: AdjustPassage, index: number): AdjustPassage {
  return { ...passage, skips: passage.skips.filter((_, i) => i !== index) };
}

export function samePassage(a: AdjustPassage, b: AdjustPassage): boolean {
  const same = (x: TextPositionSelector, y: TextPositionSelector) =>
    x.start === y.start && x.end === y.end;
  return (
    same(a.extent, b.extent) &&
    a.skips.length === b.skips.length &&
    a.skips.every((s, i) => same(s, b.skips[i]!))
  );
}

/** The first and last word of an extent, for the screen-reader account of
 * where it now starts and ends. */
export function extentWords(
  article: CanonicalArticle,
  extent: TextPositionSelector,
): { first: string; last: string; text: string } {
  const { clusters } = articleGraphemeIndex(article);
  let firstEnd = extent.start;
  while (firstEnd < extent.end && !isSpace(clusters, firstEnd)) firstEnd++;
  let lastStart = extent.end;
  while (lastStart > extent.start && !isSpace(clusters, lastStart - 1)) lastStart--;
  return {
    first: clusters.slice(extent.start, firstEnd).join(""),
    last: clusters.slice(lastStart, extent.end).join(""),
    text: clusters.slice(extent.start, extent.end).join(""),
  };
}

/**
 * The same highlight over a new passage: id, note (keyed by the id), tags,
 * color, custom color and creation time are kept; only the selectors and the
 * skipped sections (`skips`, article offsets) change.
 * The position is in the reading article's coordinates, so the record is
 * restamped with that text (revision, fingerprint, text id) — the stamp says
 * which text the stored position is trusted against (storedHighlight.ts),
 * and the quote is derived afresh from the same text (D5-03).
 */
export function reextentRecord(
  article: CanonicalArticle,
  record: HighlightRecord,
  position: TextPositionSelector,
  skips: readonly TextPositionSelector[] = [],
): HighlightRecord {
  const { fingerprint: _fingerprint, textId: _textId, skips: _skips, ...rest } = record;
  void _fingerprint;
  void _textId;
  void _skips;
  const stored = storedSkips(position, skips);
  return {
    ...rest,
    ...textStamp(article),
    position: { start: position.start, end: position.end },
    quote: deriveQuoteSelector(article, position),
    ...(stored ? { skips: stored } : {}),
  };
}
