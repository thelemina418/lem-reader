// tests/unit/pagination/headingKeepWithNext.test.ts
// Issue #214 — D4-03 heading keep-with-next is wired into the paginator: a
// heading never ends a page without at least the first HEADING_WIDOW_LINES
// lines of the block after it. When the follower cannot start there, the
// heading moves to the next page with it. The move never makes an empty
// page and never loops when heading + follower cannot fit even a fresh page.
// Pure engine tests over synthetic line boxes.
import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/types";
import type { MeasurementResult, LineBox } from "../../../src/measurement/types";
import { DiagnosticBus } from "../../../src/measurement/diagnostics";
import { paginateDocument } from "../../../src/pagination/fragment";

const LINE_PX = 20;
const PAGE_PX = 200;

function article(blocks: unknown[]): CanonicalArticle {
  return ArticleSchema.parse({
    id: "heading-keep-test",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Heading keep",
      retrievedAt: "2026-12-15T00:00:00Z",
      originalHtmlHash: "heading-keep-test",
    },
    blocks,
  });
}

const heading = (text: string, level = 2) => ({
  kind: "heading",
  level,
  content: [{ text, marks: [] }],
});
const paragraph = (length: number, ch = "a") => ({
  kind: "paragraph",
  content: [{ text: ch.repeat(length), marks: [] }],
});

/** 40 characters per 20px line. */
function lines(textLength: number): LineBox[] {
  return Array.from({ length: Math.ceil(textLength / 40) }, (_, i) => ({
    charOffset: i * 40,
    topPx: i * LINE_PX,
    bottomPx: (i + 1) * LINE_PX,
  }));
}

type Row = { kind: string; heightPx: number; lineBoxes?: LineBox[] };
const para = (length: number): Row => ({
  kind: "paragraph",
  heightPx: Math.ceil(length / 40) * LINE_PX,
  lineBoxes: lines(length),
});
const head = (heightPx = 30): Row => ({ kind: "heading", heightPx });

function paginate(a: CanonicalArticle, rows: Row[]) {
  const m: MeasurementResult = {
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
  return paginateDocument({
    article: a,
    measurement: m,
    pageContentBoxHeightPx: PAGE_PX,
    diagnostics: new DiagnosticBus(),
    signal: new AbortController().signal,
  });
}

const blockIndices = (result: ReturnType<typeof paginate>) =>
  result.pages.map((p) => p.blocks.map((e) => e.blockIndex));

describe("issue #214 — heading keep-with-next", () => {
  it("moves a heading at the page bottom to the next page with its following lines", () => {
    // 160px of prose + 30px heading = 190px fits, but the follower's first
    // two lines (40px) do not → the heading moves.
    const a = article([paragraph(320), heading("Next part"), paragraph(240, "b")]);
    const result = paginate(a, [para(320), head(), para(240)]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0], [1, 2]]);
    // The heading opens page 2 together with the start of its paragraph.
    expect(result.pages[1]!.blocks[0]).toEqual({ blockIndex: 1, startGrapheme: 0, endGrapheme: 9 });
    expect(result.pages[1]!.blocks[1]!.startGrapheme).toBe(0);
  });

  it("keeps the heading when the first two following lines fit beneath it", () => {
    // 100px prose + 30px heading + 40px (two lines) = 170px ≤ 200px.
    const a = article([paragraph(200), heading("Next part"), paragraph(400, "b")]);
    const result = paginate(a, [para(200), head(), para(400)]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)[0]).toEqual([0, 1, 2]);
    const firstSlice = result.pages[0]!.blocks[2]!;
    expect(firstSlice.endGrapheme).toBeGreaterThanOrEqual(80); // ≥ 2 lines of 40
  });

  it("moves a heading whose following figure must go to the next page", () => {
    const a = article([
      paragraph(240),
      heading("Plate"),
      { kind: "figure", alt: "A plate", caption: [] },
    ]);
    const result = paginate(a, [para(240), head(), { kind: "figure", heightPx: 120 }]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0], [1, 2]]);
  });

  it("moves a run of consecutive headings together", () => {
    // 120px prose + two 30px headings = 180px fits, the follower does not.
    const a = article([
      paragraph(240),
      heading("Part two"),
      heading("Chapter one", 3),
      paragraph(240, "b"),
    ]);
    const result = paginate(a, [para(240), head(), head(), para(240)]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0], [1, 2, 3]]);
  });

  it("keeps a heading in place when heading + follower cannot fit even a fresh page", () => {
    // Heading 60px + a 150px figure (75%, kept whole) = 210px > 200px: moving
    // the heading buys nothing, so it stays and the walk terminates.
    const a = article([
      paragraph(120),
      heading("Plate"),
      { kind: "figure", alt: "A plate", caption: [] },
    ]);
    const result = paginate(a, [para(120), head(60), { kind: "figure", heightPx: 150 }]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0, 1], [2]]);
  });

  it("never moves a heading off an otherwise empty page", () => {
    const a = article([heading("Opening"), { kind: "figure", alt: "A plate", caption: [] }]);
    const result = paginate(a, [head(60), { kind: "figure", heightPx: 150 }]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0], [1]]);
  });

  it("leaves a heading that ends the walk where it is", () => {
    const a = article([paragraph(320), heading("Coda")]);
    const result = paginate(a, [para(320), head()]);
    expect(result.status).toBe("ok");
    expect(blockIndices(result)).toEqual([[0, 1]]);
  });
});
