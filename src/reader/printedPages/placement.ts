// src/reader/printedPages/placement.ts
// Issue #234 (ADR 0027) — the pure rules that connect a printed page to the
// article's text. Nothing here is ever approximate where it touches a
// highlight: a selection is matched back to the text exactly and uniquely,
// or refused; an existing highlight is drawn where its exact words occur
// once on its page, or listed as not shown there.
//
// Keeping the reader's place is coarser by nature (a page, not a word), and
// uses the per-block page numbers recorded at ingest (ingestionMeta
// .blockPages, issue #234 slice 1). Positions on the page stay out of the
// text model: the page's own text comes from the PDF, here, at read time.
import { findAllOccurrences } from "../../annotations/resolution";
import {
  articleGraphemeIndex,
  blockNormalizedText,
  graphemeClusters,
  normalizeRunText,
} from "../../content/normalizeText";
import { keptSpans, type Span } from "../../annotations/skips";
import type { CanonicalArticle } from "../../content/types";

// ── The page's own text ──────────────────────────────────────────────────

/** One piece of a page's text as the PDF lays it out (a pdf.js text item). */
export interface PageTextPiece {
  readonly str: string;
  readonly hasEOL?: boolean;
}

/**
 * A page's text in the article's comparison form — ASCII whitespace
 * collapsed to one space, line ends joined as ingest joins them (a trailing
 * hyphen before a lowercase start dehyphenates; anything else is one space)
 * — with, for every character, the piece and character it came from (-1 for
 * a joining space).
 */
export interface PageText {
  readonly text: string;
  readonly pieceOf: readonly number[];
  readonly charOf: readonly number[];
}

const ASCII_WS = /[\t\n\f\r ]/;

export function buildPageText(pieces: readonly PageTextPiece[]): PageText {
  let text = "";
  const pieceOf: number[] = [];
  const charOf: number[] = [];
  // The whitespace waiting to become one space: where it sits in a piece
  // (char -1 for a line end), or null.
  let pending: { piece: number; char: number } | null = null;
  let atLineEnd = false;
  pieces.forEach((piece, p) => {
    for (let c = 0; c < piece.str.length; c++) {
      const ch = piece.str[c]!;
      if (ASCII_WS.test(ch)) {
        if (pending === null || pending.char < 0) pending = { piece: p, char: c };
        continue;
      }
      if (atLineEnd && text.endsWith("-") && /[a-z]/.test(ch)) {
        // The server's joinLines: "exam-" + "ple" → "example".
        text = text.slice(0, -1);
        pieceOf.pop();
        charOf.pop();
      } else if (pending !== null && text.length > 0) {
        text += " ";
        pieceOf.push(pending.char < 0 ? p : pending.piece);
        charOf.push(pending.char);
      }
      pending = null;
      atLineEnd = false;
      text += ch;
      pieceOf.push(p);
      charOf.push(c);
    }
    if (piece.hasEOL) {
      pending = { piece: p, char: -1 };
      atLineEnd = true;
    }
  });
  return { text, pieceOf, charOf };
}

/** The index in `page.text` of the first character at or after character
 * `char` of piece `piece` (text.length past the end). */
export function textIndexAt(page: PageText, piece: number, char: number): number {
  for (let i = 0; i < page.text.length; i++) {
    const p = page.pieceOf[i]!;
    if (p > piece) return i;
    if (p === piece && page.charOf[i]! >= char) return i;
  }
  return page.text.length;
}

/** Where `needle` occurs exactly once in `haystack`, else null. */
export function findUnique(haystack: string, needle: string): number | null {
  if (needle.length === 0) return null;
  const first = haystack.indexOf(needle);
  if (first === -1) return null;
  return haystack.indexOf(needle, first + 1) === -1 ? first : null;
}

/** For each piece, the [start, end) character ranges a text range covers
 * (joining spaces belong to no piece). */
export function pieceRanges(
  page: PageText,
  start: number,
  end: number,
): Map<number, [number, number][]> {
  const out = new Map<number, [number, number][]>();
  for (let i = start; i < end; i++) {
    const c = page.charOf[i]!;
    if (c < 0) continue;
    const p = page.pieceOf[i]!;
    const ranges = out.get(p) ?? [];
    const last = ranges[ranges.length - 1];
    if (last && last[1] === c) last[1] = c + 1;
    else ranges.push([c, c + 1]);
    out.set(p, ranges);
  }
  return out;
}

// ── Blocks and pages ─────────────────────────────────────────────────────

/**
 * The page each block of the article being read starts on, or null when
 * the article has no page evidence (added before ingest recorded it — it
 * gains page numbers only through reprocessing, ADR 0027).
 *
 * `blockPages` belongs to the stored article; corrections (ADR 0014) may
 * have hidden, split, merged or retyped blocks in `shown`. Untouched blocks
 * keep their identity; a changed block is found by its opening words, in
 * order; a block found nowhere takes the page of the block before it.
 */
export function shownBlockPages(
  shown: CanonicalArticle,
  stored: CanonicalArticle,
  blockPages: readonly number[] | undefined,
): readonly number[] | null {
  if (!blockPages || blockPages.length !== stored.blocks.length) return null;
  if (shown.blocks === stored.blocks) return blockPages;
  const byIdentity = new Map(stored.blocks.map((block, i) => [block, i]));
  const storedText = stored.blocks.map(blockNormalizedText);
  const pages: number[] = [];
  let cursor = 0;
  for (const block of shown.blocks) {
    let at = byIdentity.get(block);
    if (at === undefined) {
      const opening = blockNormalizedText(block).slice(0, 60);
      if (opening.length > 0) {
        for (let i = cursor; i < storedText.length; i++) {
          if (storedText[i]!.includes(opening)) {
            at = i;
            break;
          }
        }
      }
    }
    if (at !== undefined) cursor = at;
    pages.push(at !== undefined ? blockPages[at]! : (pages[pages.length - 1] ?? blockPages[0]!));
  }
  return pages;
}

/** The body block holding an article-global offset (the last block for an
 * offset in the footnotes). */
export function blockAtOffset(article: CanonicalArticle, offset: number): number {
  const starts = articleGraphemeIndex(article).blockStartOffsets;
  const blocks = article.blocks.length;
  if (blocks === 0) return 0;
  let lo = 0;
  let hi = blocks - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The page the reader is on at a text offset. */
export function pageAtOffset(
  article: CanonicalArticle,
  pages: readonly number[],
  offset: number,
): number {
  return pages[blockAtOffset(article, offset)] ?? pages[0] ?? 1;
}

/** The text offset that stands for a page: the first block that starts on
 * it, else (a page wholly inside one block) the last block that started
 * before it, else the first block. */
export function offsetForPage(
  article: CanonicalArticle,
  pages: readonly number[],
  page: number,
): number {
  const starts = articleGraphemeIndex(article).blockStartOffsets;
  let before = -1;
  for (let b = 0; b < pages.length; b++) {
    if (pages[b] === page) return starts[b]!;
    if (pages[b]! < page) before = b;
  }
  return starts[Math.max(0, before)] ?? 0;
}

/** The pages a chapter's text spans: from its first block's page to its
 * last block's (a page shared by two chapters appears in both). */
export function pageSpan(pages: readonly number[]): { first: number; last: number } | null {
  if (pages.length === 0) return null;
  return { first: Math.min(...pages), last: Math.max(...pages) };
}

// ── Highlights ───────────────────────────────────────────────────────────

/** An article-global highlight range in one body block. */
export interface TextTarget {
  readonly blockIndex: number;
  readonly start: number;
  readonly end: number;
}

/** The blocks a printed page's text can belong to: those that start on it,
 * and those that started on the page before (a paragraph carrying over). */
export function blocksForPage(pages: readonly number[], page: number): number[] {
  const out: number[] = [];
  pages.forEach((p, b) => {
    if (p === page || p === page - 1) out.push(b);
  });
  return out;
}

/**
 * matchSelection — a selection made in a printed page's text, matched back
 * to the article's text: the selected words must occur exactly once across
 * the blocks that page can hold, inside one block. Anything else — words
 * corrections hid, a passage across two blocks, words that occur twice — is
 * null, and the highlight is refused (never placed approximately).
 */
export function matchSelection(
  article: CanonicalArticle,
  candidateBlocks: readonly number[],
  selected: string,
): TextTarget | null {
  const needleText = normalizeRunText(selected);
  if (needleText.length === 0) return null;
  const needle = graphemeClusters(needleText, article.lang);
  const index = articleGraphemeIndex(article);
  let found: TextTarget | null = null;
  for (const b of candidateBlocks) {
    const start = index.blockStartOffsets[b];
    const length = index.perBlockLengths[b];
    if (start === undefined || length === undefined) continue;
    const hits = findAllOccurrences(index.clusters.slice(start, start + length), needle);
    for (const hit of hits) {
      if (found !== null) return null;
      found = { blockIndex: b, start: start + hit, end: start + hit + needle.length };
    }
  }
  return found;
}

/** The article's own text over a highlight's range. */
export function textOfRange(article: CanonicalArticle, start: number, end: number): string {
  return articleGraphemeIndex(article).clusters.slice(start, end).join("");
}

/**
 * placeOnPage — where a highlight's exact words sit on its printed page:
 * the page its passage starts on, or the next one when the passage's
 * paragraph began on the page before. Its words must occur exactly once on
 * that page; otherwise it is not shown there.
 */
export function placeOnPage(
  pageTexts: ReadonlyMap<number, PageText>,
  startPage: number,
  words: string,
): { page: number; start: number; end: number } | null {
  const needle = normalizeRunText(words);
  if (needle.length === 0) return null;
  for (const page of [startPage, startPage + 1]) {
    const text = pageTexts.get(page);
    if (!text) return null;
    if (!text.text.includes(needle)) continue;
    // Present but more than once: which one is the reader's is unknown.
    const at = findUnique(text.text, needle);
    return at === null ? null : { page, start: at, end: at + needle.length };
  }
  return null;
}

/**
 * A placed highlight's kept stretches on its page, in the page's text. The
 * page and the article agree on every character but the spaces, so a skipped
 * section is found by counting the characters before it.
 */
export function keptOnPage(
  page: PageText,
  where: { readonly start: number; readonly end: number },
  article: CanonicalArticle,
  passage: Span,
  skips: readonly Span[],
): { start: number; end: number }[] {
  if (skips.length === 0) return [{ start: where.start, end: where.end }];
  const inked = (from: number, to: number) =>
    textOfRange(article, from, to).replace(/\s/g, "").length;
  // The page index just past the `count`th character of the placement.
  const past = (count: number) => {
    let i = where.start;
    for (let seen = 0; i < where.end && seen < count; i++) {
      if (!/\s/.test(page.text[i]!)) seen++;
    }
    return i;
  };
  return keptSpans(passage, skips).map((span) => {
    let start = past(inked(passage.start, span.start));
    while (start < where.end && /\s/.test(page.text[start]!)) start++;
    return { start, end: past(inked(passage.start, span.end)) };
  });
}
