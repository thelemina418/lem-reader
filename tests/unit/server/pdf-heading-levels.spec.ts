// tests/unit/server/pdf-heading-levels.spec.ts
// Issue #190 — heading levels from display font tiers. Each case is a
// synthetic PDF run through the real pdfToBlocks (real pdf.js extraction),
// built with the committed fixture generator. The motivating document sets
// chapter titles at 14.3 pt and section titles at 11.96 pt over a ~10 pt
// body; these fixtures reproduce that shape, never its text.
import { describe, expect, it } from "vitest";
import { pdfToBlocks } from "../../../server/pdfToBlocks";
import type { Block } from "../../../src/content/schema";
import {
  buildContentStream,
  serializePdf,
  type OutlineEntry,
  type TextLine,
} from "../../fixtures/pdf/generate-synthetic-pdfs";

const BODY = 10;
const BODY_LEADING = 13;

interface Row {
  text: string;
  size?: number;
  gap?: number;
}

function page(rows: Row[]): string {
  const lines: TextLine[] = [];
  let y = 740;
  rows.forEach((row, i) => {
    const size = row.size ?? BODY;
    if (i > 0) y -= Math.round(size * (BODY_LEADING / BODY)) + (row.gap ?? 0);
    lines.push({ x: 72, y, font: size > BODY ? "F2" : "F1", size, text: row.text });
  });
  return buildContentStream(lines);
}

/** A six-line body paragraph unique to `seed` (never a running head). */
function prose(seed: string, gap = 10): Row[] {
  return [
    { text: `The ${seed} paragraph opens with an ordinary sentence of body text,`, gap },
    { text: `and it continues across a second line that keeps the ${seed} thread going,` },
    { text: `then a third line carries the ${seed} argument a little further on,` },
    { text: `while a fourth line adds the kind of detail that ${seed} prose carries,` },
    { text: `and a fifth line brings the ${seed} reasoning toward its conclusion,` },
    { text: `before the ${seed} paragraph closes on a sixth line of the body.` },
  ];
}

const chapter = (text: string): Row => ({ text, size: 14.3, gap: 24 });
const section = (text: string): Row => ({ text, size: 11.96, gap: 14 });

async function headingsOf(
  pages: Row[][],
  outlines?: OutlineEntry[],
): Promise<{ text: string; level: number }[]> {
  const bytes = serializePdf({ pages: pages.map(page), ...(outlines ? { outlines } : {}) });
  const { blocks } = await pdfToBlocks(new Uint8Array(bytes));
  return blocks.flatMap((b: Block) =>
    b.kind === "heading" ? [{ text: b.content.map((r) => r.text).join(""), level: b.level }] : [],
  );
}

describe("pdfToBlocks — heading levels from font tiers (#190)", () => {
  it("sets chapter titles at h2 and the smaller section titles at h3", async () => {
    const headings = await headingsOf([
      [
        chapter("The First Chapter"),
        ...prose("opening"),
        section("A Section Within"),
        ...prose("second"),
      ],
      [section("Another Section"), ...prose("third"), ...prose("fourth")],
      [
        chapter("The Second Chapter"),
        ...prose("fifth"),
        section("A Later Section"),
        ...prose("sixth"),
      ],
    ]);
    expect(headings).toEqual([
      { text: "The First Chapter", level: 2 },
      { text: "A Section Within", level: 3 },
      { text: "Another Section", level: 3 },
      { text: "The Second Chapter", level: 2 },
      { text: "A Later Section", level: 3 },
    ]);
  });

  it("keeps chapters at h2 under a one-off title set larger than any chapter", async () => {
    // A single title-page heading names the work: it is no tier of the
    // body's structure, and ranking it would make every chapter an h3 —
    // the shallowest-level chapter fallback would then see one chapter.
    const headings = await headingsOf([
      [{ text: "In Praise of Calm", size: 24 }, ...prose("front")],
      [
        chapter("The First Chapter"),
        ...prose("opening"),
        section("A Section Within"),
        ...prose("second"),
      ],
      [
        chapter("The Second Chapter"),
        ...prose("fifth"),
        section("A Later Section"),
        ...prose("sixth"),
      ],
    ]);
    expect(headings).toEqual([
      { text: "In Praise of Calm", level: 2 },
      { text: "The First Chapter", level: 2 },
      { text: "A Section Within", level: 3 },
      { text: "The Second Chapter", level: 2 },
      { text: "A Later Section", level: 3 },
    ]);
  });

  it("never lets a title page's repeated display size outrank the chapters", async () => {
    // Without an outline, nothing demotes a title page: two lines set at
    // one large size, far apart, would be a recurring tier above the
    // chapters. A size that recurs on one page only is no level of the
    // work's structure.
    const headings = await headingsOf([
      [
        { text: "In Praise of Calm", size: 24 },
        ...prose("front"),
        { text: "Collected Essays", size: 24, gap: 120 },
        ...prose("colophon"),
      ],
      [
        chapter("The First Chapter"),
        ...prose("opening"),
        section("A Section Within"),
        ...prose("second"),
      ],
      [
        chapter("The Second Chapter"),
        ...prose("fifth"),
        section("A Later Section"),
        ...prose("sixth"),
      ],
    ]);
    expect(headings).toEqual([
      { text: "In Praise of Calm", level: 2 },
      { text: "Collected Essays", level: 2 },
      { text: "The First Chapter", level: 2 },
      { text: "A Section Within", level: 3 },
      { text: "The Second Chapter", level: 2 },
      { text: "A Later Section", level: 3 },
    ]);
  });

  it("sets unbookmarked sections below the chapters an outline levels", async () => {
    const headings = await headingsOf(
      [
        [
          chapter("The First Chapter"),
          ...prose("opening"),
          section("A Section Within"),
          ...prose("second"),
        ],
        [
          chapter("The Second Chapter"),
          ...prose("fifth"),
          section("A Later Section"),
          ...prose("sixth"),
        ],
      ],
      [
        { title: "The First Chapter", pageIndex: 0 },
        { title: "The Second Chapter", pageIndex: 1 },
      ],
    );
    expect(headings).toEqual([
      { text: "The First Chapter", level: 2 },
      { text: "A Section Within", level: 3 },
      { text: "The Second Chapter", level: 2 },
      { text: "A Later Section", level: 3 },
    ]);
  });

  it("follows the outline's depth when one bookmark wraps the chapters", async () => {
    // The wrapper names the work (h2); its child chapters are h3, so the
    // smaller unbookmarked sections sit at h4.
    const headings = await headingsOf(
      [
        [{ text: "In Praise of Calm", size: 24 }, ...prose("front")],
        [
          chapter("The First Chapter"),
          ...prose("opening"),
          section("A Section Within"),
          ...prose("second"),
        ],
        [
          chapter("The Second Chapter"),
          ...prose("fifth"),
          section("A Later Section"),
          ...prose("sixth"),
        ],
      ],
      [
        {
          title: "In Praise of Calm",
          pageIndex: 0,
          children: [
            { title: "The First Chapter", pageIndex: 1 },
            { title: "The Second Chapter", pageIndex: 2 },
          ],
        },
      ],
    );
    expect(headings).toEqual([
      { text: "In Praise of Calm", level: 2 },
      { text: "The First Chapter", level: 3 },
      { text: "A Section Within", level: 4 },
      { text: "The Second Chapter", level: 3 },
      { text: "A Later Section", level: 4 },
    ]);
  });

  it("bounds the tiers: a fourth tier shares h4 with the third", async () => {
    const tier = (text: string, size: number): Row => ({ text, size, gap: 16 });
    const headings = await headingsOf([
      [
        tier("Part One", 20),
        tier("A Chapter Title", 16),
        ...prose("a"),
        tier("A Section Title", 13.5),
        ...prose("b"),
      ],
      [
        tier("A Subsection Title", 11.5),
        ...prose("c"),
        tier("Another Subsection", 11.5),
        ...prose("d"),
      ],
      [
        tier("Part Two", 20),
        tier("Another Chapter", 16),
        ...prose("e"),
        tier("Another Section", 13.5),
        ...prose("f"),
        tier("A Last Subsection", 11.5),
        ...prose("g"),
      ],
    ]);
    expect(headings.map((h) => h.level)).toEqual([2, 3, 4, 4, 4, 2, 3, 4, 4]);
  });

  it("never skips a level: a tier seen only outside the chapters does not open a gap", async () => {
    // A size used for front and back matter sits between the chapter and
    // section sizes. Ranked alone it would set the sections at h4 directly
    // under h2 chapters; a heading is at most one level below the last.
    const back = (text: string): Row => ({ text, size: 13, gap: 24 });
    const headings = await headingsOf([
      [back("Acknowledgments"), ...prose("thanks")],
      [
        chapter("The First Chapter"),
        ...prose("opening"),
        section("A Section Within"),
        ...prose("second"),
        section("A Sibling Section"),
        ...prose("third"),
      ],
      [
        chapter("The Second Chapter"),
        ...prose("fifth"),
        section("A Later Section"),
        ...prose("sixth"),
      ],
      [back("References"), ...prose("sources")],
    ]);
    expect(headings).toEqual([
      { text: "Acknowledgments", level: 2 },
      { text: "The First Chapter", level: 2 },
      { text: "A Section Within", level: 3 },
      { text: "A Sibling Section", level: 3 },
      { text: "The Second Chapter", level: 2 },
      { text: "A Later Section", level: 3 },
      { text: "References", level: 3 },
    ]);
  });

  it("keeps headlines sized to fit at h2: too many recurring sizes are no hierarchy", async () => {
    // A newspaper sets each headline at whatever size fits its space. Six
    // sizes that each recur rank nothing; every heading stays h2.
    const sizes = [36, 30, 25, 21, 17.5, 14.5];
    const words = ["Harbour", "Orchard", "Lantern", "Meadow", "Quarry", "Signal", "Thicket"];
    const headline = (k: number, i: number): Row => ({
      text: `${words[k]} Story Meets ${words[i]}`,
      size: sizes[i % sizes.length]!,
      gap: 24,
    });
    const headings = await headingsOf(
      sizes.map((_, k) => [
        headline(k, k),
        ...prose(`story${k}a`),
        headline(k, k + 1),
        ...prose(`story${k}b`),
      ]),
    );
    expect(headings).toHaveLength(12);
    expect(new Set(headings.map((h) => h.level))).toEqual(new Set([2]));
  });

  it("keeps body-size section titles at h2 under a lone display name", async () => {
    // A résumé's shape: one large name, then short standalone section
    // titles at body size. The name is no tier, so the sections divide it.
    const headings = await headingsOf([
      [
        { text: "Avery Example", size: 20 },
        ...prose("contact"),
        { text: "Summary", gap: 14 },
        ...prose("summary"),
        { text: "Experience", gap: 14 },
        ...prose("experience"),
        { text: "Education", gap: 14 },
        ...prose("education"),
      ],
    ]);
    expect(headings).toEqual([
      { text: "Avery Example", level: 2 },
      { text: "Summary", level: 2 },
      { text: "Experience", level: 2 },
      { text: "Education", level: 2 },
    ]);
  });
});
