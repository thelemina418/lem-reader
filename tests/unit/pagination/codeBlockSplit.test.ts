// tests/unit/pagination/codeBlockSplit.test.ts
// Issue #214 — code blocks split between source lines like paragraphs,
// keeping at least SPLIT_WIDOW_LINES lines on each side, and a splittable
// code block no longer trips the oversized-block fallback. Figures stay
// whole. Nested code (inside a quotation or list) stays an atomic
// descendant. Pure engine tests over synthetic line boxes (jsdom is never
// layout truth — the boxes stand in for Range.getClientRects()).
import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import type { MeasurementResult, LineBox } from "../../../src/measurement/types";
import { DiagnosticBus } from "../../../src/measurement/diagnostics";
import { paginateDocument } from "../../../src/pagination/fragment";
import {
  blockCharOffsetToNormGrapheme,
  blockRawPrefixUtf16,
  blockSliceBoundary,
  classifyBlock,
  resolveBlockSlice,
} from "../../../src/pagination/splitBlock";
import { SPLIT_WIDOW_LINES } from "../../../src/pagination/widowRules";
import type { PageFragment } from "../../../src/pagination/types";

const LINE_PX = 20;

function article(blocks: unknown[]): CanonicalArticle {
  return ArticleSchema.parse({
    id: "code-split-test",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Code split",
      retrievedAt: "2026-12-15T00:00:00Z",
      originalHtmlHash: "code-split-test",
    },
    blocks,
  });
}

/** `count` source lines, each "line NN" — 8 UTF-16 units with its newline. */
function codeSource(count: number): string {
  return Array.from({ length: count }, (_, n) => `line ${String(n).padStart(2, "0")}`).join("\n");
}

/** One line box per source line (the <pre> never wraps). `atNewline`
 * reports each later line at the previous line's newline instead — the
 * engine-dependent placement the snap absorbs. */
function codeLineBoxes(source: string, atNewline = false): LineBox[] {
  const boxes: LineBox[] = [];
  let offset = 0;
  source.split("\n").forEach((line, i) => {
    boxes.push({
      charOffset: i === 0 ? 0 : atNewline ? offset - 1 : offset,
      topPx: i * LINE_PX,
      bottomPx: (i + 1) * LINE_PX,
    });
    offset += line.length + 1;
  });
  return boxes;
}

function uniformLineBoxes(textLength: number, charsPerLine: number): LineBox[] {
  const count = Math.max(1, Math.ceil(textLength / charsPerLine));
  return Array.from({ length: count }, (_, i) => ({
    charOffset: i * charsPerLine,
    topPx: i * LINE_PX,
    bottomPx: (i + 1) * LINE_PX,
  }));
}

function measurement(
  rows: Array<{ kind: string; heightPx: number; lineBoxes?: LineBox[] }>,
): MeasurementResult {
  return {
    schemaVersion: 2,
    constraints: {
      font: "serif",
      size: 18,
      measure: 64,
      spacing: "comfortable",
      viewportWidthPx: 800,
      lang: "en",
    },
    blocks: rows.map((r) => ({
      kind: r.kind,
      heightPx: r.heightPx,
      lineCount: r.lineBoxes?.length ?? 1,
      lineBoxes: r.lineBoxes ?? [],
    })) as MeasurementResult["blocks"],
    computedAt: "2026-12-15T00:00:00.000Z",
  };
}

function paginate(a: CanonicalArticle, m: MeasurementResult, pageHeight: number) {
  const events: { reason?: string }[] = [];
  const bus = new DiagnosticBus();
  bus.subscribe((e) => events.push(e as { reason?: string }));
  const result = paginateDocument({
    article: a,
    measurement: m,
    pageContentBoxHeightPx: pageHeight,
    diagnostics: bus,
    signal: new AbortController().signal,
  });
  return { result, events };
}

/** Every entry of block `blockIndex`, in page order. */
function entriesOf(pages: PageFragment[], blockIndex: number) {
  return pages.flatMap((p) => p.blocks.filter((e) => e.blockIndex === blockIndex));
}

/** Number of source lines a code slice [start, end) renders. */
function linesIn(source: string, start: number, end: number): number {
  return source.slice(start, end).replace(/\n$/, "").split("\n").length;
}

describe("issue #214 — code blocks split between lines", () => {
  it("classifies a code block as splitting and a figure as atomic", () => {
    expect(classifyBlock({ kind: "code-block", source: "a\nb" })).toEqual({ kind: "split" });
    expect(classifyBlock({ kind: "figure", alt: "x", caption: [] } as Block)).toEqual({
      kind: "atomic",
    });
  });

  it("splits a code block taller than the remaining space at a line boundary, ≥2 lines each side", () => {
    const source = codeSource(10);
    const a = article([
      { kind: "paragraph", content: [{ text: "a".repeat(200), marks: [] }] },
      { kind: "code-block", source },
    ]);
    // Page 200px: the paragraph takes 100px, leaving 100px; the code is 200px.
    const { result, events } = paginate(
      a,
      measurement([
        { kind: "paragraph", heightPx: 100, lineBoxes: uniformLineBoxes(200, 40) },
        { kind: "code-block", heightPx: 200, lineBoxes: codeLineBoxes(source) },
      ]),
      200,
    );
    expect(result.status).toBe("ok");
    expect(events).toHaveLength(0);
    const code = entriesOf(result.pages, 1);
    expect(code).toHaveLength(2);
    const [before, after] = code;
    // The page-1 slice shares the page with the paragraph — no gap.
    expect(result.pages[0]!.blocks.map((e) => e.blockIndex)).toEqual([0, 1]);
    expect(before!.startGrapheme).toBe(0);
    expect(after!.startGrapheme).toBe(before!.endGrapheme);
    expect(after!.endGrapheme).toBe(source.length);
    // The cut is a line start.
    expect(source[before!.endGrapheme - 1]).toBe("\n");
    expect(linesIn(source, before!.startGrapheme, before!.endGrapheme)).toBeGreaterThanOrEqual(
      SPLIT_WIDOW_LINES,
    );
    expect(linesIn(source, after!.startGrapheme, after!.endGrapheme)).toBeGreaterThanOrEqual(
      SPLIT_WIDOW_LINES,
    );
    // 100px of room holds 5 code lines.
    expect(linesIn(source, before!.startGrapheme, before!.endGrapheme)).toBe(5);
  });

  it("keeps the widow minimum: never leaves a single line on either side", () => {
    const source = codeSource(5);
    const a = article([
      { kind: "paragraph", content: [{ text: "a".repeat(200), marks: [] }] },
      { kind: "code-block", source },
    ]);
    // Room for exactly 4 of 5 lines → the split backs off to 3 | 2.
    const { result } = paginate(
      a,
      measurement([
        { kind: "paragraph", heightPx: 120, lineBoxes: uniformLineBoxes(200, 40) },
        { kind: "code-block", heightPx: 100, lineBoxes: codeLineBoxes(source) },
      ]),
      200,
    );
    expect(result.status).toBe("ok");
    const [before, after] = entriesOf(result.pages, 1);
    expect(linesIn(source, before!.startGrapheme, before!.endGrapheme)).toBe(3);
    expect(linesIn(source, after!.startGrapheme, after!.endGrapheme)).toBe(2);
  });

  it("moves a code block too short to split (<4 lines) whole to the next page", () => {
    const source = codeSource(3);
    const a = article([
      { kind: "paragraph", content: [{ text: "a".repeat(200), marks: [] }] },
      { kind: "code-block", source },
    ]);
    const { result } = paginate(
      a,
      measurement([
        { kind: "paragraph", heightPx: 160, lineBoxes: uniformLineBoxes(200, 40) },
        { kind: "code-block", heightPx: 60, lineBoxes: codeLineBoxes(source) },
      ]),
      200,
    );
    expect(result.status).toBe("ok");
    expect(result.pages.map((p) => p.blocks)).toEqual([
      [{ blockIndex: 0, startGrapheme: 0, endGrapheme: 200 }],
      [{ blockIndex: 1, startGrapheme: 0, endGrapheme: source.length }],
    ]);
  });

  it("paginates a code block taller than a page without the oversized-block fallback", () => {
    const source = codeSource(30);
    const a = article([{ kind: "code-block", source }]);
    // A source-scoped pass re-splits every remainder (the legacy unscoped
    // walk leaves later pages to the post-render overflow guard).
    const m = measurement([
      { kind: "code-block", heightPx: 600, lineBoxes: codeLineBoxes(source) },
    ]);
    m.scope = { articleId: a.id, revision: 1, startBlock: 0, endBlock: 1 };
    const { result, events } = paginate(a, m, 200);
    expect(result.status).toBe("ok");
    expect(events.filter((e) => e.reason === "oversized-block")).toHaveLength(0);
    const code = entriesOf(result.pages, 0);
    expect(code.length).toBeGreaterThanOrEqual(3);
    // Contiguous, exactly-once coverage at line starts.
    expect(code[0]!.startGrapheme).toBe(0);
    expect(code.at(-1)!.endGrapheme).toBe(source.length);
    for (let i = 1; i < code.length; i++) {
      expect(code[i]!.startGrapheme).toBe(code[i - 1]!.endGrapheme);
      expect(source[code[i]!.startGrapheme - 1]).toBe("\n");
    }
  });

  it("snaps a line box that addresses the previous line's newline onto the line it opens", () => {
    const source = codeSource(10);
    const a = article([
      { kind: "paragraph", content: [{ text: "a".repeat(200), marks: [] }] },
      { kind: "code-block", source },
    ]);
    const { result } = paginate(
      a,
      measurement([
        { kind: "paragraph", heightPx: 100, lineBoxes: uniformLineBoxes(200, 40) },
        { kind: "code-block", heightPx: 200, lineBoxes: codeLineBoxes(source, true) },
      ]),
      200,
    );
    expect(result.status).toBe("ok");
    const [before, after] = entriesOf(result.pages, 1);
    expect(source[before!.endGrapheme - 1]).toBe("\n");
    expect(linesIn(source, before!.startGrapheme, before!.endGrapheme)).toBe(5);
    expect(after!.startGrapheme).toBe(before!.endGrapheme);
  });

  it("still keeps a figure whole and in place", () => {
    const a = article([
      { kind: "paragraph", content: [{ text: "a".repeat(200), marks: [] }] },
      { kind: "figure", alt: "A plate", caption: [{ text: "A caption.", marks: [] }] },
      { kind: "paragraph", content: [{ text: "b".repeat(40), marks: [] }] },
    ]);
    const { result } = paginate(
      a,
      measurement([
        { kind: "paragraph", heightPx: 120, lineBoxes: uniformLineBoxes(200, 40) },
        { kind: "figure", heightPx: 120 },
        { kind: "paragraph", heightPx: 20, lineBoxes: uniformLineBoxes(40, 40) },
      ]),
      200,
    );
    expect(result.status).toBe("ok");
    expect(result.pages.map((p) => p.blocks.map((e) => e.blockIndex))).toEqual([[0], [1, 2]]);
    expect(entriesOf(result.pages, 1)).toEqual([
      { blockIndex: 1, startGrapheme: 0, endGrapheme: 18 },
    ]);
  });
});

describe("issue #214 — code-block slicing primitives", () => {
  const source = "  first();\n  second();\r\n\n  fourth();\nlast();";
  const block: Block = { kind: "code-block", language: "js", source };

  it("rounds cuts to source-line starts", () => {
    const secondStart = source.indexOf("  second");
    expect(blockSliceBoundary(block, secondStart, "en")).toBe(secondStart);
    expect(blockSliceBoundary(block, secondStart + 3, "en")).toBe(secondStart);
    // "\r\n" is one grapheme: the blank line after it starts one grapheme on.
    const clusters = Array.from(
      new Intl.Segmenter("en", { granularity: "grapheme" }).segment(source),
    );
    const blankLine = clusters.findIndex((c) => c.segment === "\r\n") + 1;
    expect(blockSliceBoundary(block, secondStart + 3, "en", "after")).toBe(blankLine);
  });

  it("renders slices verbatim and exactly once", () => {
    const cut = source.indexOf("  second");
    const before = resolveBlockSlice(block, 0, cut, "en");
    const after = resolveBlockSlice(block, cut, source.length, "en");
    expect(before).toMatchObject({ kind: "code-block", language: "js", source: "  first();\n" });
    expect(after).toMatchObject({ kind: "code-block", source: source.slice(cut) });
    expect(resolveBlockSlice(block, 0, source.length, "en")).toBe(block);
    expect(blockRawPrefixUtf16(block, cut, "en")).toBe(cut);
  });

  it("snaps a newline-addressed offset in conversion, but not inside a container", () => {
    const newline = source.indexOf("\n");
    expect(blockCharOffsetToNormGrapheme(block, newline, "en")).toBe(newline + 1);
    const quote: Block = {
      kind: "blockquote",
      children: [{ kind: "paragraph", content: [{ text: "Lead", marks: [] }] }, block],
    };
    // Nested code stays an atomic descendant: a cut inside rounds out of it.
    const codeStart = "Lead".length + 1;
    expect(blockSliceBoundary(quote, codeStart + newline + 1, "en")).toBe(codeStart);
    expect(classifyBlock(quote)).toEqual({ kind: "split" });
  });
});
