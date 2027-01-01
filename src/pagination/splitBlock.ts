// src/pagination/splitBlock.ts
// Per-kind fragmentation policy (D4-02) + inline-run splitting primitive
// (D4-01 booklike splitting, Pitfall 4 — marks preserved across splits).
//
// Pure domain logic — operates on the Block model (src/content/types) and
// the D-05 grapheme substrate (src/content/normalizeText). NO React, NO
// DOM reads. The orchestrator (src/pagination/fragment.ts) consumes these
// helpers; the fragment renderer (Plan 03) consumes splitParagraphRuns to
// slice blocks at render time.
//
// D4-02 atomic/splitting classification:
//   atomic    = figure + footnote-reference
//               + unsupported  (move whole to the next page if it doesn't fit)
//   splitting = paragraph + heading + blockquote + bulleted-list + numbered-list
//               + code-block (may be split at a line boundary when the page
//               boundary falls inside the block; a code block splits only
//               between its SOURCE lines — issue #214)
//
// BlockKind (src/measurement/engine.ts:63-72) is the canonical union of
// the 9 block-kind string literals. We import it as the canonical
// reference — NEVER maintain a parallel declaration (Pitfall: parallel
// union drifts; TS would let a missing case pass at compile time).
// Block["kind"] from src/content/schema.ts has STRUCTURALLY IDENTICAL
// literals; the type assertion below enforces this at compile time so a
// future schema change cannot drift silently.
//
// Pattern F: every switch is exhaustive with NO default branch. TS flags
// a missing case at compile time, and the lint gate
// (scripts/check-pagination-no-default.mjs, wired into `npm run lint`)
// mechanically rejects any `default:` clause under src/pagination/ (issue
// #255 — previously this file claimed ESLint already verified it; it did
// not, and a reviewer caught a default branch by hand).

import type { BlockKind } from "../measurement/engine";
import type { Block, CanonicalArticle, InlineRun } from "../content/types";
import type { SplitDecision } from "./types";
import { footnoteBodyAsBlock } from "../content/footnoteBody";
import { embedCardParagraphs, embedCardSlice, type EmbedCard } from "../content/embedCard";
import {
  BLOCK_SEPARATOR,
  blockNormalizedText,
  buildRawToNormMap,
  graphemeClusters,
  normalizeRunText,
  runSeparators,
} from "../content/normalizeText";

// Compile-time guarantee: Block.kind literals match BlockKind exactly. If
// either union drifts (a kind added to one but not the other), this line
// fails to compile — surfacing the divergence at the type-check step
// rather than letting a missing switch case pass silently.
type _AssertBlockKindMatchesCanonical = Block["kind"] extends BlockKind
  ? BlockKind extends Block["kind"]
    ? true
    : never
  : never;
const _blockKindAssertion: _AssertBlockKindMatchesCanonical = true;
void _blockKindAssertion;

/**
 * The block's raw concatenated text — the DOM textContent projection.
 *
 * Spike 0007 F2 reconciliation: there is ONE text coordinate (the D-05
 * normalized text, blockNormalizedText). This helper exists ONLY as the raw
 * counterpart the pagination engine needs to convert DOM line-box char
 * offsets (UTF-16 ordinals over the rendered text nodes, which concatenate
 * run texts verbatim with no separators and no whitespace collapsing) into
 * D-05 grapheme ordinals via the shared buildRawToNormMap bridge.
 *
 * Mirrors the DOM structure the renderer emits: leaf runs contribute their
 * text verbatim; container children/items concatenate with NOTHING between
 * them (adjacent elements contribute no text nodes). Code-block source is
 * verbatim (raw == norm there by contract). Figures project alt + caption —
 * unused in practice (figures are D4-02 atomic and never split).
 */
export function blockRawText(block: Block): string {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return block.content.map((r) => r.text).join("");
    case "blockquote":
      return childrenRawText(block.children);
    case "bulleted-list":
    case "numbered-list":
      return itemsRawText(block.items);
    case "figure": {
      const captionText = block.caption.map((r) => r.text).join("");
      return [block.alt, captionText].filter(Boolean).join(BLOCK_SEPARATOR);
    }
    case "code-block":
      return block.source;
    case "footnote-reference":
      return block.marker;
    case "unsupported":
      return block.plainDescription;
    case "embed-card":
      // Issue #84 — the card's READING TEXT only: what its
      // [data-embed-card-text] wrapper renders (the line-box and capture
      // surface), never the chrome around it.
      return embedCardParagraphs(block)
        .map((runs) => runs.map((r) => r.text).join(""))
        .join("");
  }
}

/** Raw child text, with no DOM text nodes between adjacent blocks. */
function childrenRawText(children: Block[]): string {
  return children.map(blockRawText).join("");
}

/** Raw list-item text follows the same separator-free DOM projection. */
function itemsRawText(items: { content: Block[] }[]): string {
  return items.map((item) => childrenRawText(item.content)).join("");
}

/**
 * Classify a block as atomic or splitting per D4-02.
 *
 * Exhaustive switch over `block.kind` — NO default (Pattern F). The case
 * set covers all 9 BlockKind literals; TS narrows the return type so the
 * caller can branch on `decision.kind` without a fallback path.
 *
 * The atomic set (figure, footnote-reference, unsupported) NEVER splits:
 * if the block does not fit on the current page, the orchestrator moves it
 * whole to the next page (subject to the 85% oversize fallback per PAGE-04).
 *
 * The splitting set (paragraph, heading, blockquote, bulleted-list,
 * numbered-list, code-block) carries a split decision; the orchestrator chooses the
 * actual split offset using line boxes + widow rules. (Container kinds —
 * blockquote, bulleted-list, numbered-list — split recursively in Plan
 * 03's fragment renderer; the engine produces the source ranges, the
 * renderer slices the model.) Headings prefer whole-page placement in the
 * orchestrator, but can continue when they cannot fit (#296).
 *
 * Issue #214: a top-level code block splits like a paragraph, but only
 * between source lines (blockSliceBoundary rounds every other offset to a
 * line start), keeping SPLIT_WIDOW_LINES lines on each side. A code block
 * NESTED in a quotation or list stays whole: container slicing treats it
 * as an atomic descendant, exactly as before.
 */
export function classifyBlock(block: Block): SplitDecision {
  switch (block.kind) {
    case "figure":
    case "footnote-reference":
    case "unsupported":
      return { kind: "atomic" };
    case "embed-card":
      // Spec #81 / issue #84: a card is kept whole like a figure, but a post
      // with two or more reading paragraphs may split BETWEEN them when it
      // is taller than a page (the orchestrator keeps a card that fits
      // whole). Paragraphs never split inside a card (blockSliceBoundary).
      return embedCardReadingBlocks(block).length >= 2 ? { kind: "split" } : { kind: "atomic" };
    case "heading":
    case "paragraph":
    case "blockquote":
    case "bulleted-list":
    case "numbered-list":
    case "code-block":
      return { kind: "split" };
  }
}

// ── Code-block source lines (issue #214) ─────────────────────────────────
// A code block's D-05 stream is its verbatim source (raw == norm), so one
// cached grapheme index serves projection, raw rebasing, offset conversion
// and the legal-cut rule. A legal cut is a LINE START: offset 0 or the
// grapheme right after a newline. The <pre> never wraps (overflow-x: auto),
// so every rendered line box is one source line.
interface CodeLines {
  lang: string;
  /** Grapheme boundary → UTF-16 boundary, including the exclusive end. */
  utf16: number[];
  /** Grapheme ordinals that start a source line, ascending; always has 0. */
  lineStarts: number[];
  /** The longest source line, in graphemes (its unsplittable extent). */
  longestLine: number;
}
type CodeBlock = Extract<Block, { kind: "code-block" }>;
const codeLinesCache = new WeakMap<CodeBlock, CodeLines>();

function codeLines(block: CodeBlock, lang: string): CodeLines {
  const hit = codeLinesCache.get(block);
  if (hit && hit.lang === lang) return hit;
  const clusters = graphemeClusters(block.source, lang);
  const utf16 = [0];
  const lineStarts = [0];
  let longestLine = 0;
  for (const [i, cluster] of clusters.entries()) {
    utf16.push(utf16.at(-1)! + cluster.length);
    // "\r\n" is one grapheme cluster; it ends a line like "\n".
    if (cluster.endsWith("\n")) {
      longestLine = Math.max(longestLine, i + 1 - lineStarts.at(-1)!);
      if (i + 1 < clusters.length) lineStarts.push(i + 1);
    }
  }
  longestLine = Math.max(longestLine, clusters.length - lineStarts.at(-1)!);
  const value = { lang, utf16, lineStarts, longestLine };
  codeLinesCache.set(block, value);
  return value;
}

/** Index of the last line start ≤ offset. */
function codeLineAt(lines: CodeLines, offset: number): number {
  let lo = 0;
  let hi = lines.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lines.lineStarts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Issue #214 — a line box's charOffset for a code line can address the
 * PREVIOUS line's terminating newline (engines differ on which line a
 * newline's rect sits on). A code offset sitting on a newline that is not
 * itself a line start therefore means the line after it. Identity for
 * every other kind and offset.
 */
export function snapCodeLineStart(block: Block, offset: number, lang: string): number {
  if (block.kind !== "code-block") return offset;
  const lines = codeLines(block, lang);
  const total = lines.utf16.length - 1;
  if (offset <= 0 || offset >= total) return offset;
  if (lines.lineStarts[codeLineAt(lines, offset)] === offset) return offset;
  const next = lines.lineStarts[codeLineAt(lines, offset) + 1] ?? total;
  return next === offset + 1 ? next : offset;
}

/**
 * The D-05 stream length of an inline-run array: the grapheme count of the
 * block's normalized text contribution (normalizeRunText per run, empties
 * dropped, non-empty runs joined with " " — the inlineText join rule).
 *
 * Grapheme clusters never span the inserted single-space separator, so the
 * count is the sum of per-contribution cluster counts plus one separator per
 * adjacent contribution pair — identical to segmenting the joined string.
 *
 * Spike 0007 F2 reconciliation: this — NOT the raw per-run sum — is the
 * length sliceRunsForHighlights clamps intersections against and the
 * pagination engine emits endGrapheme against. One coordinate everywhere:
 * highlight positions (stored D-05 offsets), split points, and run slicing
 * now address the same stream, so marks stay aligned across wrap and reflow.
 */
export function inlineStreamGraphemeLength(runs: readonly InlineRun[], lang: string): number {
  const separators = runSeparators(runs);
  let len = 0;
  runs.forEach((run, i) => {
    const normLen = runClusters(run, lang).norm.length;
    if (normLen > 0) len += normLen + separators[i]!;
  });
  return len;
}

// ── Per-run cluster cache (issue #233) ──────────────────────────────────
// A giant-prose block's run text can be hundreds of thousands of graphemes;
// pagination + projection slice it PER PAGE. Canonical article runs are
// immutable once parsed, so each run object's raw/norm cluster arrays (and
// the shared raw↔norm bridge map) are computed once and reused — the same
// WeakMap-with-article-object discipline as articleGraphemeIndex. Without
// this, every page render re-segmented the whole run (O(block) per turn).
interface RunClusters {
  lang: string;
  /** graphemeClusters(run.text) — the DOM raw stream. */
  raw: string[];
  /** graphemeClusters(normalizeRunText(run.text)) — the D-05 contribution. */
  norm: string[];
  /** Raw grapheme boundary → UTF-16 boundary, including the exclusive end. */
  rawUtf16: number[];
  /** The shared buildRawToNormMap bridge over (raw, norm). */
  map: number[];
}

const runClusterCache = new WeakMap<InlineRun, RunClusters>();

function runClusters(run: InlineRun, lang: string): RunClusters {
  const hit = runClusterCache.get(run);
  if (hit && hit.lang === lang) return hit;
  const norm = normalizeRunText(run.text);
  const rawClusters = graphemeClusters(run.text, lang);
  const normClusters = graphemeClusters(norm, lang);
  const rawUtf16 = [0];
  for (const cluster of rawClusters) {
    rawUtf16.push(rawUtf16.at(-1)! + cluster.length);
  }
  const value: RunClusters = {
    lang,
    raw: rawClusters,
    norm: normClusters,
    rawUtf16,
    map: buildRawToNormMap(rawClusters, normClusters),
  };
  runClusterCache.set(run, value);
  return value;
}

/**
 * Per run, the separator graphemes that FOLLOW its contribution in the
 * stream — the join before the next contributing run (runSeparators — the
 * ONE join rule; spec #66 glues a Footnote reference with no source
 * whitespace), or 1 past the last one (the walks' historical cursor
 * convention, kept byte-stable). Cursor walks advance by this, so a
 * whitespace-only run's cursor is always the next contribution's start.
 */
function separatorsAfter(runs: readonly InlineRun[]): number[] {
  const before = runSeparators(runs);
  const after = new Array<number>(runs.length).fill(1);
  let next = 1;
  for (let i = runs.length - 1; i >= 0; i--) {
    after[i] = next;
    if (normalizeRunText(runs[i]!.text).length > 0) next = before[i]!;
  }
  return after;
}

/**
 * Split an inline-run array at an intra-block D-05 grapheme offset,
 * preserving every inline mark (link/code/strong/em) on BOTH slices per
 * Pitfall 4.
 *
 * Spike 0007 F2 reconciliation — the walk consumes the D-05 STREAM, the same
 * coordinate every other consumer addresses: each run contributes its
 * normalized text (normalizeRunText), empty contributions drop out, and
 * adjacent contributions are joined by a single " " separator (the
 * inlineText rule — the whitespace-neutral join that makes slicing stable
 * across wrap and reflow). The `before` slice covers stream graphemes
 * [0, splitAtGrapheme); `after` covers [splitAtGrapheme, total).
 *
 * Faithfulness rules:
 *   - Every emitted piece carries RAW run text, and before+after
 *     concatenate to EXACTLY the input run texts (no character is dropped
 *     or normalized away) — the rendered text union of any slice set is
 *     the input's rendered text, so selection/capture/screen-reader output
 *     never loses whitespace at a split.
 *   - A run cut inside (or at the end of) its contribution is sliced at
 *     the RAW cluster position the shared raw↔norm map
 *     (buildRawToNormMap) indicates for the intra-stream offset — boundary whitespace rides with the piece
 *     it lexically belongs to — and both pieces carry the run's marks
 *     verbatim (Pitfall 4).
 *   - Whitespace-only runs have no stream presence; they ride with BEFORE
 *     when the cut is at/past the next contribution's start, AFTER
 *     otherwise — so rendered text is never dropped.
 *
 * Either slice may be empty (splitAtGrapheme <= 0 → before = [];
 * splitAtGrapheme >= total → after = []). Empty-text pieces are omitted to
 * keep the runs schema-valid (InlineRun.text must be non-empty).
 *
 * The D-05 round-trip integrity depends on this: the slices' normalized
 * streams concatenate to the input's normalized stream, and marks survive
 * so a sliced link still renders as an anchor on each side.
 *
 * @param runs             InlineRun[] (typically ParagraphBlock.content).
 * @param splitAtGrapheme  Intra-block D-05 grapheme offset where the split lands.
 * @param lang             BCP-47 locale for Intl.Segmenter grapheme walking.
 */
/** The raw-cluster cut position for the intra-run norm offset `k` — the
 * ONE boundary rule (first raw cluster whose bridge maps to/past `k`),
 * shared by the partition primitive and the engine's slice-prefix rebase
 * (issue #233) so the two can never drift. */
function rawCutForNormOffset(clusters: RunClusters, k: number): number {
  let lo = 0;
  let hi = clusters.raw.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (clusters.map[mid]! < k) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** One raw UTF-16 cut rule for partitioning, projection, and line-box rebase.
 * A whitespace-only run belongs before a cut at its cursor (including equality).
 * No discarded prefix or suffix is materialized to resolve a boundary. */
function runRawCut(clusters: RunClusters, cursor: number, offset: number): number {
  const rawLength = clusters.rawUtf16.at(-1)!;
  if (clusters.norm.length === 0) return offset >= cursor ? rawLength : 0;
  if (offset <= cursor) return 0;
  if (offset > cursor + clusters.norm.length) return rawLength;
  return clusters.rawUtf16[rawCutForNormOffset(clusters, offset - cursor)]!;
}

export function splitParagraphRuns(
  runs: readonly InlineRun[],
  splitAtGrapheme: number,
  lang: string,
): { before: InlineRun[]; after: InlineRun[] } {
  const before: InlineRun[] = [];
  const after: InlineRun[] = [];
  const joins = separatorsAfter(runs);
  let cursor = 0;
  runs.forEach((run, i) => {
    const clusters = runClusters(run, lang);
    const cut = runRawCut(clusters, cursor, splitAtGrapheme);
    if (cut > 0) before.push({ text: run.text.slice(0, cut), marks: run.marks });
    if (cut < run.text.length) after.push({ text: run.text.slice(cut), marks: run.marks });
    if (clusters.norm.length > 0) cursor += clusters.norm.length + joins[i]!;
  });
  return { before, after };
}

/**
 * The paragraph's InlineRun[] slice for the intra-block [startGrapheme,
 * endGrapheme) D-05 range — the ONE block-projection primitive shared by
 * the paginated fragment renderer (page entries) and the windowed
 * measurement projection (issue #233's bounded window heads/tails).
 *
 * Resolve BOTH boundaries against the original runs' cached raw↔norm
 * bridge, then materialize only the requested raw interval. In particular,
 * never build a [0, end) intermediate run: late pages would re-segment that
 * discarded prefix on every render. Marks stay attached to their source
 * run; edge separator graphemes render in no piece.
 *
 * Callers only invoke this for kinds with a split semantic (paragraphs for
 * issue #233); whole-range calls return the source runs unchanged.
 */
export function splitInlineBlock(
  block: Block,
  startGrapheme: number,
  endGrapheme: number,
  lang: string,
): Block {
  const inlineBlock = block as Extract<Block, { kind: "paragraph" | "heading" }>;
  const originalLen = inlineStreamGraphemeLength(inlineBlock.content, lang);
  if (startGrapheme <= 0 && endGrapheme >= originalLen) return block;
  const content: InlineRun[] = [];
  const joins = separatorsAfter(inlineBlock.content);
  let cursor = 0;
  inlineBlock.content.forEach((run, i) => {
    const clusters = runClusters(run, lang);
    // At source boundaries retain leading/trailing raw whitespace just as
    // a whole block does; internal cuts share the partition rule.
    const start = startGrapheme <= 0 ? 0 : runRawCut(clusters, cursor, startGrapheme);
    const end =
      endGrapheme >= originalLen ? run.text.length : runRawCut(clusters, cursor, endGrapheme);
    if (end > start) {
      content.push(
        start === 0 && end === run.text.length
          ? run
          : { text: run.text.slice(start, end), marks: run.marks },
      );
    }
    if (clusters.norm.length > 0) cursor += clusters.norm.length + joins[i]!;
  });
  return { ...inlineBlock, content };
}

/**
 * The UTF-16 raw prefix a projection rendered away for the intra-block
 * D-05 window starting at `startGrapheme`: the raw position where
 * {@link splitParagraphRuns}(runs, startGrapheme).after begins in the
 * concatenated raw run text. Walks the SAME per-run clusters and cut rule
 * the partition primitive uses (cached — issue #233), so the pagination
 * engine can rebase slice-local line-box charOffsets onto whole-block raw
 * coordinates with byte-identical cuts and no whole-block re-segmentation.
 *
 * Whitespace-only runs ride exactly per the partition rule (before when
 * the cut sits at/past the next contribution's start, after otherwise), so
 * the prefix always matches the rendered slice's first raw character.
 */
export function rawPrefixUtf16ForNormOffset(
  runs: readonly InlineRun[],
  startGrapheme: number,
  lang: string,
): number {
  const joins = separatorsAfter(runs);
  let prefix = 0;
  let cursor = 0;
  for (const [i, run] of runs.entries()) {
    const clusters = runClusters(run, lang);
    const cut = runRawCut(clusters, cursor, startGrapheme);
    prefix += cut;
    if (cut < run.text.length) return prefix;
    if (clusters.norm.length > 0) cursor += clusters.norm.length + joins[i]!;
  }
  return prefix;
}

/**
 * Convert a whole-block RAW UTF-16 offset (the concatenated run text — the
 * coordinate the rebased line-box charOffsets address) into a D-05 norm
 * grapheme ordinal, walking per-run cached clusters (issue #233 — never a
 * whole-block re-segmentation). Mirrors charOffsetToGrapheme over the
 * concatenation followed by the shared raw↔norm bridge: cluster ordinals
 * at run boundaries and separator graphemes resolve identically, and
 * end-of-text returns the norm length (the exclusive-end convention).
 */
export function charOffsetToNormGrapheme(
  runs: readonly InlineRun[],
  charOffset: number,
  lang: string,
): number {
  const joins = separatorsAfter(runs);
  let rawStart = 0;
  let normStart = 0;
  let normEnd = 0;
  for (const [i, run] of runs.entries()) {
    const clusters = runClusters(run, lang);
    const rawLen = run.text.length;
    if (charOffset < rawStart + rawLen || run === runs.at(-1)) {
      // A trailing whitespace-only run contributes neither text nor another
      // canonical separator. Its exclusive end is the last contribution's end.
      if (run === runs.at(-1) && clusters.norm.length === 0) return normEnd;
      const local = charOffset - rawStart;
      let lo = 0;
      let hi = clusters.raw.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (clusters.rawUtf16[mid + 1]! <= local) lo = mid + 1;
        else hi = mid;
      }
      return normStart + clusters.map[lo]!;
    }
    rawStart += rawLen;
    if (clusters.norm.length > 0) {
      normStart += clusters.norm.length + joins[i]!; // the run join separator
      normEnd = normStart - joins[i]!;
    }
  }
  // Past the end of text — the exclusive-end convention.
  return normEnd;
}

// ── Container projection (issue #234) ───────────────────────────────────
// The ONE block-projection primitive for EVERY split-semantic kind at an
// intra-block D-05 range — the container twin of splitInlineBlock. Every
// consumer projects through resolveBlockSlice: the paginated fragment
// renderer's page entries, and the windowed measurement projection's
// boundary blocks (issue #234 admits giant lists/quotations to windows).
// A continuation slice keeps its kind (a quotation stays a quotation, a
// list stays a list), slices boundary children/items recursively, and —
// for numbered lists — OPENS AT THE FIRST RENDERED ITEM'S ORIGINAL ORDINAL:
// a continuation window that cuts into item k renders item k first, so the
// slice's <ol start> is the source start plus the items the cut skipped.
// Whole-range projections return the source block unchanged.

/** One immutable source index for projection, raw rebasing, and legal cuts.
 * List entries are item-shaped blockquotes, so lists and quotations share
 * the same extent walk without duplicating item/child boundary arithmetic. */
interface SourceExtent {
  block: Block;
  index: number;
  start: number;
  end: number;
  rawStart: number;
  rawEnd: number;
}
interface BlockSourceIndex {
  lang: string;
  length: number;
  rawLength: number;
  children: SourceExtent[];
  maxAtomicLength: number;
}
const sourceIndexCache = new WeakMap<Block, BlockSourceIndex>();

function sourceIndex(block: Block, lang: string): BlockSourceIndex {
  const hit = sourceIndexCache.get(block);
  if (hit && hit.lang === lang) return hit;
  const children: SourceExtent[] = [];
  let length = 0;
  let rawLength = 0;
  let maxAtomicLength = 0;
  if (
    block.kind === "blockquote" ||
    block.kind === "bulleted-list" ||
    block.kind === "numbered-list" ||
    (block.kind === "embed-card" && classifyBlock(block).kind === "split")
  ) {
    const blocks: Block[] =
      block.kind === "blockquote"
        ? block.children
        : block.kind === "embed-card"
          ? embedCardReadingBlocks(block)
          : block.items.map((item) => ({ kind: "blockquote", children: item.content }));
    for (const [index, child] of blocks.entries()) {
      const childIndex = sourceIndex(child, lang);
      if (index > 0) length += BLOCK_SEPARATOR.length;
      children.push({
        block: child,
        index,
        start: length,
        end: length + childIndex.length,
        rawStart: rawLength,
        rawEnd: rawLength + childIndex.rawLength,
      });
      length += childIndex.length;
      rawLength += childIndex.rawLength;
      maxAtomicLength = Math.max(
        maxAtomicLength,
        // A card's paragraphs never split (issue #84), and a nested code
        // block stays whole (issue #214): each is atomic here.
        block.kind === "embed-card" || child.kind === "code-block"
          ? childIndex.length
          : childIndex.maxAtomicLength,
      );
    }
  } else {
    length =
      block.kind === "paragraph" || block.kind === "heading"
        ? inlineStreamGraphemeLength(block.content, lang)
        : graphemeClusters(blockNormalizedText(block), lang).length;
    rawLength = blockRawText(block).length;
    if (classifyBlock(block).kind === "atomic") maxAtomicLength = length;
    // Issue #214 — a code block splits only between source lines, so its
    // longest line is the extent no cut can enter.
    if (block.kind === "code-block") maxAtomicLength = codeLines(block, lang).longestLine;
  }
  const value = { lang, length, rawLength, children, maxAtomicLength };
  sourceIndexCache.set(block, value);
  return value;
}

/** Binary lookup skips discarded prefixes even in lists with many items. */
function firstExtent(index: BlockSourceIndex, offset: number, raw = false): number {
  let lo = 0;
  let hi = index.children.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const extent = index.children[mid]!;
    if ((raw ? extent.rawEnd : extent.end) < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Half-open ownership, including zero-text images: a zero-length child
 * belongs to the slice starting at its anchor, or the final slice when its
 * anchor is the parent's exclusive end. Shared by projection and rebasing. */
function* sliceExtents(
  index: BlockSourceIndex,
  start: number,
  end: number,
): Generator<SourceExtent> {
  for (let i = firstExtent(index, start); i < index.children.length; i++) {
    const extent = index.children[i]!;
    if (extent.start > end) break;
    const overlaps = extent.end > start && extent.start < end;
    const zeroOwned =
      extent.start === extent.end &&
      extent.start >= start &&
      (extent.start < end || (end >= index.length && extent.start === index.length));
    if (overlaps || zeroOwned) yield extent;
  }
}

/** Round a candidate cursor out of an atomic descendant. Never silently
 * split a figure, nested code block, reference, or disclosure; a top-level
 * code block rounds to a source-line start (issue #214). */
export function blockSliceBoundary(
  block: Block,
  offset: number,
  lang: string,
  direction: "before" | "after" = "before",
): number {
  const index = sourceIndex(block, lang);
  if (offset <= 0 || offset >= index.length || block.kind === "paragraph") return offset;
  if (block.kind === "code-block") {
    const lines = codeLines(block, lang);
    const line = codeLineAt(lines, offset);
    const start = lines.lineStarts[line]!;
    if (start === offset || direction === "before") return start;
    return lines.lineStarts[line + 1] ?? index.length;
  }
  if (classifyBlock(block).kind === "atomic") return direction === "before" ? 0 : index.length;
  if (block.kind === "embed-card") {
    // Issue #84 — a card splits only BETWEEN its reading paragraphs.
    for (let i = firstExtent(index, offset); i < index.children.length; i++) {
      const extent = index.children[i]!;
      if (extent.start >= offset) break;
      if (extent.end === offset) return offset; // a cut right after a paragraph
      if (extent.end > offset) {
        return direction === "before"
          ? extent.start
          : Math.min(index.length, extent.end + BLOCK_SEPARATOR.length);
      }
    }
    return offset;
  }
  for (let i = firstExtent(index, offset); i < index.children.length; i++) {
    const extent = index.children[i]!;
    if (extent.start >= offset) break;
    if (extent.end > offset) {
      // A nested code block stays whole (issue #214 splits top-level code
      // only): round out of it like any atomic descendant.
      if (extent.block.kind === "code-block") {
        return direction === "before" ? extent.start : extent.end;
      }
      return (
        extent.start + blockSliceBoundary(extent.block, offset - extent.start, lang, direction)
      );
    }
  }
  return offset;
}

export function hasOversizedAtomicDescendant(
  block: Block,
  capacity: number,
  lang: string,
): boolean {
  return sourceIndex(block, lang).maxAtomicLength > capacity;
}

/** Cached leaf bridge for non-run atomic text. Container conversion uses
 * extents and the existing per-run bridge, never whole-container strings. */
const atomicCoordinateCache = new WeakMap<
  Block,
  { lang: string; utf16: number[]; map: number[] }
>();

// ── Footnote-body slicing view (issue #235) ────────────────────────────
// A one-paragraph footnote body is a pure InlineRun[] stream — exactly a
// paragraph's content shape; a multi-paragraph body (issue #59) is a
// container of paragraphs (src/content/footnoteBody.ts). This cached VIEW lets the ONE slicing/classification
// machinery (classifyBlock, blockSliceBoundary, blockCharOffsetToNorm-
// Grapheme, resolveBlockSlice, blockRawPrefixUtf16) address a footnote row
// without a fork: the view is a slicing coordinate over footnote content,
// never a canonical block, and is never stored into article.blocks (the
// source descriptor carries footnoteIndex explicitly instead).
const footnoteViewCache = new WeakMap<
  CanonicalArticle["footnotes"][number],
  { lang: string; block: Block }
>();

export function footnoteBodyBlock(
  footnote: CanonicalArticle["footnotes"][number],
  lang: string,
): Block {
  const hit = footnoteViewCache.get(footnote);
  if (hit && hit.lang === lang) return hit.block;
  const block: Block = footnoteBodyAsBlock(footnote);
  footnoteViewCache.set(footnote, { lang, block });
  return block;
}

export function blockCharOffsetToNormGrapheme(
  block: Block,
  offset: number,
  lang: string,
  /** False inside a container: a nested code block stays whole (#214). */
  snapCodeLine = true,
): number {
  if (block.kind === "paragraph" || block.kind === "heading") {
    return charOffsetToNormGrapheme(block.content, offset, lang);
  }
  if (block.kind === "code-block") {
    // Issue #214 — verbatim source (raw == norm): the grapheme holding the
    // UTF-16 offset, snapped off a previous line's newline.
    const { utf16 } = codeLines(block, lang);
    if (offset >= utf16.at(-1)!) return utf16.length - 1;
    let lo = 0;
    let hi = utf16.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (utf16[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return snapCodeLine ? snapCodeLineStart(block, lo, lang) : lo;
  }
  const index = sourceIndex(block, lang);
  if (offset >= index.rawLength) return index.length;
  if (classifyBlock(block).kind === "split") {
    for (let i = firstExtent(index, offset, true); i < index.children.length; i++) {
      const extent = index.children[i]!;
      if (extent.rawEnd > offset) {
        return (
          extent.start +
          blockCharOffsetToNormGrapheme(extent.block, offset - extent.rawStart, lang, false)
        );
      }
    }
    return index.length;
  }
  let bridge = atomicCoordinateCache.get(block);
  if (!bridge || bridge.lang !== lang) {
    const raw = graphemeClusters(blockRawText(block), lang);
    const utf16 = [0];
    for (const cluster of raw) utf16.push(utf16.at(-1)! + cluster.length);
    bridge = {
      lang,
      utf16,
      map: buildRawToNormMap(raw, graphemeClusters(blockNormalizedText(block), lang)),
    };
    atomicCoordinateCache.set(block, bridge);
  }
  let lo = 0;
  let hi = bridge.utf16.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bridge.utf16[mid + 1]! <= offset) lo = mid + 1;
    else hi = mid;
  }
  return bridge.map[lo]!;
}

export function resolveBlockSlice(
  block: Block,
  startGrapheme: number,
  endGrapheme: number,
  lang: string,
): Block {
  // D4-02 atomic set — never splits. The engine always emits whole-block
  // ranges for these. Defensive: if an atomic block ever arrived with a
  // sub-range (engine bug or future schema drift), render it whole — never
  // partially. Atomic blocks have no D4-01 split semantic.
  if (
    block.kind === "figure" ||
    block.kind === "footnote-reference" ||
    block.kind === "unsupported" ||
    (block.kind === "embed-card" && classifyBlock(block).kind === "atomic")
  ) {
    return block;
  }

  const blockLen = sourceIndex(block, lang).length;
  const isWhole = startGrapheme === 0 && endGrapheme === blockLen;
  if (isWhole) return block;

  if (block.kind === "code-block") {
    // Issue #214 — a code slice is its verbatim source lines (whitespace and
    // newlines kept exactly); the engine cuts only at line starts, so the
    // slice never opens with a stray newline.
    const { utf16 } = codeLines(block, lang);
    const start = Math.max(0, Math.min(startGrapheme, blockLen));
    const end = Math.max(start, Math.min(endGrapheme, blockLen));
    if (start === 0 && end === blockLen) return block;
    return { ...block, source: block.source.slice(utf16[start], utf16[end]) };
  }

  // INTRA-BLOCK sub-range — D4-01 booklike splitting (#296 adds headings).
  if (block.kind === "paragraph" || block.kind === "heading") {
    // The ONE shared inline projection primitive (splitBlock.ts) — the
    // same slicing the windowed measurement projection uses, never a fork.
    return splitInlineBlock(block, startGrapheme, endGrapheme, lang);
  }
  if (block.kind === "blockquote") {
    return {
      kind: "blockquote",
      children: projectChildren(block, startGrapheme, endGrapheme, lang),
    };
  }
  if (block.kind === "embed-card") return sliceEmbedCard(block, startGrapheme, endGrapheme, lang);
  // bulleted-list + numbered-list share an items[] shape.
  return sliceList(block, startGrapheme, endGrapheme, lang);
}

/**
 * Slice a list's items at the intra-block range. Each item contributes its
 * content blocks plus BLOCK_SEPARATOR between items (and between content
 * blocks inside an item). The list kind is preserved on the constructed
 * slice; a numbered slice's `start` is the FIRST RENDERED ITEM's original
 * ordinal (issue #234 — numbering continues across continuations; a bulleted
 * list has no ordinal to continue).
 */
function sliceList(block: Block, startGrapheme: number, endGrapheme: number, lang: string): Block {
  const listBlock = block as
    Extract<Block, { kind: "bulleted-list" }> | Extract<Block, { kind: "numbered-list" }>;
  const slicedItems: { content: Block[] }[] = [];
  let firstIncludedItem: number | null = null;
  for (const extent of sliceExtents(sourceIndex(block, lang), startGrapheme, endGrapheme)) {
    firstIncludedItem ??= extent.index;
    slicedItems.push({
      content: projectChildren(
        extent.block,
        Math.max(0, startGrapheme - extent.start),
        Math.min(extent.end, endGrapheme) - extent.start,
        lang,
      ),
    });
  }
  if (listBlock.kind === "bulleted-list") {
    return { kind: "bulleted-list", items: slicedItems };
  }
  return {
    kind: "numbered-list",
    items: slicedItems,
    start: firstIncludedItem === null ? listBlock.start : listBlock.start + firstIncludedItem,
  };
}

/**
 * Recursive walker: slice a list of child blocks at the intra-parent range.
 * Children contribute their D-05 grapheme length plus BLOCK_SEPARATOR
 * between adjacent children. Whole children inside the range pass through
 * unchanged; the boundary child (if any) recurses via resolveBlockSlice so
 * the D4-01 paragraph slicer applies to nested paragraphs and nested
 * containers slice recursively.
 */
function projectChildren(block: Block, start: number, end: number, lang: string): Block[] {
  return Array.from(sliceExtents(sourceIndex(block, lang), start, end), (extent) =>
    resolveBlockSlice(
      extent.block,
      Math.max(0, start - extent.start),
      Math.min(extent.end, end) - extent.start,
      lang,
    ),
  );
}

// ── Raw-prefix rebase (issue #234) ──────────────────────────────────────
// The container twin of rawPrefixUtf16ForNormOffset: the raw UTF-16 length
// a projection of [startGrapheme, ·) renders away, so the pagination engine
// can rebase slice-local line-box charOffsets onto whole-block raw
// coordinates (the issue #233 rebase rule, generalized to containers).
// Mirrors resolveBlockSlice EXACTLY — fully omitted children contribute
// their whole raw text, boundary children recurse (paragraphs through the
// shared per-run partition rule), and atomic children render whole (they
// omit nothing). Every consumer of both functions must see one cut rule.

export function blockRawPrefixUtf16(block: Block, startGrapheme: number, lang: string): number {
  if (startGrapheme <= 0) return 0;
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return rawPrefixUtf16ForNormOffset(block.content, startGrapheme, lang);
    case "blockquote":
    case "bulleted-list":
    case "numbered-list":
    case "embed-card": {
      if (block.kind === "embed-card" && classifyBlock(block).kind === "atomic") return 0;
      const index = sourceIndex(block, lang);
      for (const extent of sliceExtents(index, startGrapheme, Infinity)) {
        return (
          extent.rawStart +
          blockRawPrefixUtf16(extent.block, Math.max(0, startGrapheme - extent.start), lang)
        );
      }
      return index.rawLength;
    }
    case "code-block": {
      // Issue #214 — raw == norm: the UTF-16 length of the omitted lines.
      const { utf16 } = codeLines(block, lang);
      return utf16[Math.min(startGrapheme, utf16.length - 1)]!;
    }
    case "figure":
    case "footnote-reference":
    case "unsupported":
      // Atomic kinds never slice — resolveBlockSlice renders them whole, so
      // a projection of an atomic block renders away nothing.
      return 0;
  }
}

// ── Embed cards (spec #81 / issue #84) ──────────────────────────────────
// A long post card paginates as a container of its reading paragraphs
// (title, then post text) — the same extents, raw bridge and rebase the
// quotation uses — except that its paragraphs never split (the boundary
// rule above) and its chrome is outside the text it measures.

const readingBlocksCache = new WeakMap<EmbedCard, { blocks: Block[]; paragraphIndex: number[] }>();

/** The card's reading paragraphs as paragraph blocks (cached per card, so
 * the per-child source-index cache holds), with each one's index in
 * embedCardParagraphs. Whitespace-only paragraphs are skipped, matching the
 * text stream's join. */
function embedCardReading(card: EmbedCard): { blocks: Block[]; paragraphIndex: number[] } {
  let hit = readingBlocksCache.get(card);
  if (hit === undefined) {
    hit = { blocks: [], paragraphIndex: [] };
    for (const [i, content] of embedCardParagraphs(card).entries()) {
      if (!content.some((r) => r.text.trim().length > 0)) continue;
      hit.blocks.push({ kind: "paragraph", content });
      hit.paragraphIndex.push(i);
    }
    readingBlocksCache.set(card, hit);
  }
  return hit;
}

function embedCardReadingBlocks(card: EmbedCard): Block[] {
  return embedCardReading(card).blocks;
}

/** The slice of a split card holding the reading paragraphs that overlap
 * [start, end); the header stays with the first part and the open link
 * with the last (embedCardSlice records which chrome the slice carries). */
function sliceEmbedCard(card: EmbedCard, start: number, end: number, lang: string): Block {
  const { paragraphIndex } = embedCardReading(card);
  const extents = Array.from(sliceExtents(sourceIndex(card, lang), start, end));
  if (extents.length === 0) return embedCardSlice(card, 0, 0);
  const first = extents[0]!.index;
  const last = extents[extents.length - 1]!.index;
  // Whole-paragraph slices: the first part starts at paragraph 0 (keeping
  // the header), the last runs through the final paragraph (keeping the
  // link) — skipped empty paragraphs at either edge go with them.
  return embedCardSlice(
    card,
    first === 0 ? 0 : paragraphIndex[first]!,
    last === paragraphIndex.length - 1
      ? embedCardParagraphs(card).length
      : paragraphIndex[last]! + 1,
  );
}
