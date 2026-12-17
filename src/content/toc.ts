// src/content/toc.ts
// Pure table-of-contents derivation over the canonical article (Phase 18,
// ORNT-04 foundation — Plan 18-01).
//
// ONE derivation point for every Phase 18 orientation surface (TocPanel,
// aria-current mapping, EPUB chapters): the TOC structure derives from the
// canonical article — and, issue #189, its resolved work structure when the
// author named its chapters — at render time and is NEVER persisted
// (Pitfall 9 — no Dexie writes, no schema changes this phase).
//
// REUSE, DO NOT FORK: entry destinations read articleGraphemeIndex(article)
// .blockStartOffsets — the SAME D-05 grapheme substrate that findScrollTarget
// (restore), pageStartGlobalOffset (pagination), and resolveQuoteSelector
// (annotations) speak. The lookup below is the identical O(1) prefix-sum read
// pageStartGlobalOffset performs (anchor.ts L63-77, startGrapheme = 0). Any
// forked offset math here would desync TOC jumps from every other offset
// consumer and silently break ORNT-03 same-offset equivalence.
//
// Semantic honesty (ORNT-04 / D18-09..D18-11):
//   - D18-09: a synthetic "Top of article" entry comes first (offset 0) —
//     it restores the retired start-from-top affordance and targets the
//     article h1, which is why its blockIndex is the -1 sentinel.
//   - D18-10: skipped heading levels (h2→h5) deepen nesting depth WITHOUT
//     inventing intermediate entries — the jump itself is the structural
//     signal; the renderer derives ul nesting from depth transitions.
//   - D18-11: duplicate heading texts pass through AS-IS — no "(2 of 2)"
//     suffixes, no parent prefixes; list position disambiguates.
//   - h1 is excluded (ArticleView renders the title from provenance — one
//     h1 per page); a headingless article without authored chapters
//     derives to exactly [Top] (D18-13 foundation).
//   - Issue #189: authored chapters (publisher-titled) become rows with
//     their headings nested one step beneath. Where a chapter's first
//     heading reads as its title the row stands for it and the heading is
//     not listed again (titles compare ignoring case, punctuation and
//     spacing — the triage decision, looser than the structure matcher's
//     key by design: it only decides whether to list a heading twice).
//
// Pure domain logic — no DOM, no React, no side effects. jsdom-safe to unit
// test with synthetic ArticleSchema.parse fixtures.

import type { CanonicalArticle } from "./types";
import type { StructureDestination, WorkStructure } from "./schema";
import { articleGraphemeIndex } from "./normalizeText";
import { chapterOpeningBlock } from "./structure";

/** A single derived TOC row. */
export interface TocEntry {
  /**
   * Heading text (content runs joined). Duplicates appear AS-IS — identical
   * headings are identical-text entries (D18-11).
   */
  text: string;
  /**
   * Article-global D-05 grapheme offset of the heading block's start — the
   * same currency as saved locations, highlights, and page anchors.
   */
  offset: number;
  /**
   * Top-level block index for [data-block-index] DOM resolution (the
   * destination-focus mechanism — no DOM ids are invented; schema carries
   * none). -1 ONLY on the synthetic Top entry: its destination is the
   * article h1, which is not a body block.
   */
  blockIndex: number;
  /** Source heading level, preserved verbatim — an h5 stays 5 (ORNT-04). */
  level: 2 | 3 | 4 | 5 | 6;
  /**
   * Nesting depth among entries (0 = shallowest). The Top entry is depth 0
   * and the first body entry is depth 0 among body entries; the renderer
   * derives ul nesting from depth transitions.
   */
  depth: number;
  /**
   * Issue #189 — present only on a chapter row: the work-structure chapter
   * destination id the row stands for. A chapter row's offset and
   * blockIndex are the chapter's start (choosing it is a heading jump to
   * that start); its text is the chapter's title.
   */
  chapterId?: string;
}

/** D18-09 copy for the synthetic first entry. */
const TOP_TEXT = "Top of article";

/**
 * Issue #181 — the Top entry's copy when the open article is a chapter of a
 * book (an EPUB chapter, or a chapter assignment). Top always means the
 * start of the OPEN article: it never leaves the chapter for the book's
 * beginning. The panel swaps the label; the derived entry is unchanged.
 */
export const TOP_OF_CHAPTER_TEXT = "Top of chapter";

/**
 * Derive the TOC structure from a canonical article.
 *
 * Emits the synthetic Top entry (offset 0), then exactly one entry per
 * h2-h6 heading block in document order, each carrying its article-global
 * D-05 grapheme offset from the per-article index's blockStartOffsets
 * prefix sums.
 *
 * Depth rule: a heading that is a direct child of its nearest shallower
 * ancestor (h2→h3) nests one level deeper than that ancestor; a SKIPPED
 * level (h2→h5) deepens by one extra nesting level so the list structure
 * carries the jump — with NO invented intermediate entries (D18-10). The
 * entry's `level` field carries the true source level verbatim (ORNT-04).
 */
export function deriveToc(
  article: CanonicalArticle,
  structure: WorkStructure | null = null,
): TocEntry[] {
  const { blockStartOffsets } = articleGraphemeIndex(article);

  // D18-09: synthetic Top entry first. level 2 = shallowest body level so
  // the renderer treats it as a root sibling of the first body entry.
  const entries: TocEntry[] = [{ text: TOP_TEXT, offset: 0, blockIndex: -1, level: 2, depth: 0 }];

  // Issue #189: the author's own chapters, when the structure has them.
  const chapters = authoredChapters(article, structure, blockStartOffsets);
  let chapterIndex = -1;

  // Open-ancestor stack of {level, depth}: popped when a heading of
  // shallower-or-equal level arrives (18-RESEARCH Pattern 3 computeDepth).
  let stack: { level: number; depth: number }[] = [];
  // Depth of a heading with no open ancestor: 0 at the top level, 1 under
  // a chapter row.
  let baseDepth = 0;

  for (let blockIndex = 0; blockIndex < article.blocks.length; blockIndex++) {
    const block = article.blocks[blockIndex]!;
    // h1 is provenance-rendered by ArticleView — never a TOC entry.
    if (block.kind !== "heading" || block.level === 1) continue;
    // O(1) prefix-sum lookup — the same read pageStartGlobalOffset
    // performs (anchor.ts); never a manual grapheme accumulation loop.
    const offset = blockStartOffsets[blockIndex]!;
    const text = block.content.map((r) => r.text).join("");

    // Issue #189: entering a chapter (a heading at or past its start) emits
    // its row — including any chapters with no headings of their own that
    // the reader passes on the way — and starts a fresh ancestor chain one
    // step beneath it. Headings before the first chapter stay top-level.
    let entered: TocEntry | null = null;
    while (chapterIndex + 1 < chapters.length && chapters[chapterIndex + 1]!.offset <= offset) {
      chapterIndex++;
      entered = chapters[chapterIndex]!;
      entries.push(entered);
      stack = [];
      baseDepth = 1;
    }

    // The chapter's printed heading: when the first heading inside a chapter
    // reads as the chapter's title, the chapter row stands for it — it is
    // not listed again, and its subheadings nest beneath the row as they
    // would beneath the heading.
    if (entered !== null && sameTitle(entered.text, text)) {
      stack.push({ level: block.level, depth: 0 });
      continue;
    }

    while (stack.length > 0 && stack[stack.length - 1]!.level >= block.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    const depth =
      parent === undefined
        ? baseDepth
        : // A skipped level (level > parent.level + 1) deepens by one EXTRA
          // nesting level — the jump is the signal, never an invented entry.
          parent.depth + (block.level > parent.level + 1 ? 2 : 1);

    entries.push({ text, offset, blockIndex, level: block.level, depth });
    stack.push({ level: block.level, depth });
  }

  // Chapters past the last heading still get their rows.
  for (chapterIndex++; chapterIndex < chapters.length; chapterIndex++) {
    entries.push(chapters[chapterIndex]!);
  }

  return entries;
}

/**
 * Issue #189 — the chapters Contents lists as rows: the structure's
 * chapters when the author named them (publisher outline evidence or a PDF
 * outline). Chapters that are only the article's headings, and generated
 * reading parts, never add rows — those works keep their flat heading list.
 *
 * A row starts where the chapter opens. The first chapter's RANGE also owns
 * the work's leading text (it starts at offset 0), so its row starts at its
 * opening block instead — the headings before it stay top-level rows, never
 * folded into the chapter.
 */
function authoredChapters(
  article: CanonicalArticle,
  structure: WorkStructure | null,
  blockStartOffsets: readonly number[],
): TocEntry[] {
  if (structure === null) return [];
  const chapters = structure.destinations.filter((d) => d.kind === "chapter");
  if (!chapters.some((c) => c.titleSource === "publisher")) return [];
  return chapters.map((chapter: StructureDestination) => {
    // When the first chapter's opening cannot be found (no outline entry
    // and no heading that reads as its title), its row keeps the range
    // start: nothing honest says where the front matter ends.
    const opening =
      chapter.startOffset === 0 ? chapterOpeningBlock(article, chapter) : chapter.startBlock;
    const startBlock = opening ?? chapter.startBlock;
    return {
      text: chapter.title,
      // A chapter that starts inside a block (startGrapheme) keeps its exact
      // offset; marking the reader's place works in whole blocks, so its row
      // is marked from that block.
      offset:
        startBlock === chapter.startBlock ? chapter.startOffset : blockStartOffsets[startBlock]!,
      blockIndex: startBlock,
      level: 2,
      depth: 0,
      chapterId: chapter.id,
    };
  });
}

/** Titles compare as normalized text: case, punctuation and spacing aside. */
function sameTitle(a: string, b: string): boolean {
  const norm = (t: string) =>
    t
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/[\p{P}\s]+/gu, "");
  const key = norm(a);
  return key !== "" && key === norm(b);
}

/** The Top row's key (tocRowKey of the synthetic Top entry). */
export const TOP_ROW_KEY = "b:-1";

/**
 * A row's identity among the rows: a chapter row by its chapter, every other
 * row by its block (-1 is Top). A chapter row and a heading row can share a
 * block — a chapter whose title differs from the heading it opens on — so
 * the block alone is not enough.
 */
export function tocRowKey(entry: TocEntry): string {
  return entry.chapterId !== undefined ? `ch:${entry.chapterId}` : `b:${entry.blockIndex}`;
}

/**
 * Issue #189 — the one row that marks the reader's place, given the block
 * the reading position last reached among the rows' start blocks (null:
 * none yet — Top). It is the last row starting at or before that block: the
 * heading the reader is in, or — inside a chapter before its first nested
 * heading — that chapter's row. Where a chapter row and its nested heading
 * share a block, the heading (listed after) is the place.
 */
export function currentTocRowKey(entries: readonly TocEntry[], reached: number | null): string {
  let current = entries[0]!;
  if (reached !== null) {
    for (const entry of entries) {
      if (entry.blockIndex !== -1 && entry.blockIndex <= reached) current = entry;
    }
  }
  return tocRowKey(current);
}
