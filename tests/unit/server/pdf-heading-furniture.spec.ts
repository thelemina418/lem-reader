// tests/unit/server/pdf-heading-furniture.spec.ts
// Issue #183 — the heading rules must not promote letter furniture or front
// matter. Each case is a synthetic PDF run through the real pdfToBlocks
// (real pdf.js extraction), built with the committed fixture generator.
// The motivating document is a book of collected letters; these fixtures
// reproduce its shapes, never its text.
import { describe, expect, it } from "vitest";
import { pdfToBlocks } from "../../../server/pdfToBlocks";
import type { Block } from "../../../src/content/schema";
import {
  buildContentStream,
  serializePdf,
  type OutlineEntry,
  type TextLine,
} from "../../fixtures/pdf/generate-synthetic-pdfs";

const BODY = 12;
const BODY_LEADING = 16;

/** One row of a page, set top-down. `gap` adds space above the row on top
 * of the normal leading (a paragraph or section break). */
interface Row {
  text: string;
  size?: number;
  gap?: number;
}

/** Lay rows down a page from the top: each row's baseline sits one leading
 * (1.33 × its size) below the previous one, plus its `gap`. */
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

/** A six-line body paragraph whose sentences are unique to `seed`, so
 * repeated pages never look like running heads or feet. Long enough that
 * the body leading is each page's modal line step. */
function prose(seed: string, gap = 12): Row[] {
  return [
    { text: `The ${seed} paragraph opens with an ordinary sentence of body text,`, gap },
    { text: `and it continues across a second line that keeps the ${seed} thread going,` },
    { text: `then a third line carries the ${seed} argument a little further on,` },
    { text: `while a fourth line adds the kind of detail that ${seed} prose carries,` },
    { text: `and a fifth line brings the ${seed} reasoning toward its conclusion,` },
    { text: `before the ${seed} paragraph closes on a sixth line of the body.` },
  ];
}

async function blocksOf(pages: Row[][], outlines?: OutlineEntry[]): Promise<Block[]> {
  const bytes = serializePdf({ pages: pages.map(page), ...(outlines ? { outlines } : {}) });
  return (await pdfToBlocks(new Uint8Array(bytes))).blocks;
}

function textOf(block: Block): string {
  return block.kind === "heading" || block.kind === "paragraph"
    ? block.content.map((run) => run.text).join("")
    : "";
}

const headings = (blocks: Block[]): string[] =>
  blocks.filter((b) => b.kind === "heading").map(textOf);
const paragraphs = (blocks: Block[]): string[] =>
  blocks.filter((b) => b.kind === "paragraph").map(textOf);

describe("pdfToBlocks — letter furniture is body text, not headings (#183)", () => {
  it("keeps dates, salutations, sign-offs and signatures as paragraphs; repeated letter titles stay", async () => {
    const blocks = await blocksOf([
      [
        { text: "A Letter to a Friend", size: 18 },
        { text: "January 9, 1940", gap: 16 },
        { text: "Dear Friend,", gap: 12 },
        ...prose("first"),
        { text: "Yours fraternally,", gap: 12 },
        { text: "LEON TROTSKY", gap: 12 },
      ],
      [
        { text: "A Letter to a Friend", size: 18 },
        { text: "17 March 1941", gap: 16 },
        { text: "Dear Comrade Wright", gap: 12 },
        ...prose("second"),
        { text: "With best greetings,", gap: 12 },
        ...prose("third"),
      ],
    ]);
    expect(headings(blocks)).toEqual(["A Letter to a Friend", "A Letter to a Friend"]);
    expect(paragraphs(blocks)).toEqual(
      expect.arrayContaining([
        "January 9, 1940",
        "Dear Friend,",
        "Yours fraternally,",
        "LEON TROTSKY",
        "17 March 1941",
        "Dear Comrade Wright",
        "With best greetings,",
      ]),
    );
  });

  it("a short line that closes a letter right before the next title is a signature, not a heading", async () => {
    const blocks = await blocksOf([
      [
        { text: "Back to the Party", size: 18 },
        ...prose("closing", 16),
        { text: "JOHN SMITH", gap: 12 },
        { text: "Science and Style", size: 18, gap: 24 },
        ...prose("opening", 16),
      ],
    ]);
    expect(headings(blocks)).toEqual(["Back to the Party", "Science and Style"]);
    expect(paragraphs(blocks)).toContain("JOHN SMITH");
  });

  it("a short sentence fragment that leads into a quotation is not a heading", async () => {
    const blocks = await blocksOf([
      [
        { text: "On Concreteness", size: 18 },
        ...prose("lead", 16),
        { text: "You say that", gap: 12 },
        ...prose("quoted"),
      ],
    ]);
    expect(headings(blocks)).toEqual(["On Concreteness"]);
    expect(paragraphs(blocks)).toContain("You say that");
  });

  it("still promotes a same-size standalone section title, including an all-caps one", async () => {
    const blocks = await blocksOf([
      [
        { text: "Core Strengths", gap: 0 },
        ...prose("strengths"),
        { text: "EXPERIENCE", gap: 12 },
        ...prose("experience"),
      ],
    ]);
    expect(headings(blocks)).toEqual(["Core Strengths", "EXPERIENCE"]);
  });
});

describe("pdfToBlocks — bare numerals are never standalone headings (#183)", () => {
  it("a numeral that divides body text stays a paragraph", async () => {
    const blocks = await blocksOf([
      [
        { text: "From a Scratch", size: 18 },
        ...prose("opening", 16),
        { text: "I", gap: 12 },
        ...prose("numbered"),
        { text: "II", gap: 12 },
        ...prose("following"),
      ],
    ]);
    expect(headings(blocks)).toEqual(["From a Scratch"]);
    expect(paragraphs(blocks)).toEqual(expect.arrayContaining(["I", "II"]));
  });

  it("a numeral set above its title merges into one heading", async () => {
    const blocks = await blocksOf([
      [
        ...prose("preface", 0),
        { text: "IV", size: 18, gap: 24 },
        { text: "The Theory of Blocs", size: 18, gap: 12 },
        ...prose("chapter", 16),
      ],
    ]);
    expect(headings(blocks)).toEqual(["IV The Theory of Blocs"]);
  });
});

describe("pdfToBlocks — a heading broken across lines is one heading (#183)", () => {
  it("joins a display title whose second line continues the first", async () => {
    const blocks = await blocksOf([
      [
        ...prose("before", 0),
        {
          text: "The Orientation Toward World Revolution and the Regeneration",
          size: 14,
          gap: 16,
        },
        { text: "of the USSR", size: 14 },
        ...prose("after", 12),
      ],
    ]);
    expect(headings(blocks)).toEqual([
      "The Orientation Toward World Revolution and the Regeneration of the USSR",
    ]);
  });

  it("joins a display title set one short line at a time, a comma line included", async () => {
    const blocks = await blocksOf([
      [
        ...prose("before", 0),
        { text: "THE FRANKFURT", size: 30, gap: 24 },
        { text: "SCHOOL,", size: 30, gap: -8 },
        { text: "AND IDEOLOGY", size: 30, gap: -8 },
        ...prose("after", 16),
      ],
    ]);
    expect(headings(blocks)).toEqual(["THE FRANKFURT SCHOOL, AND IDEOLOGY"]);
  });

  it("keeps a title and the smaller title set close below it apart", async () => {
    const blocks = await blocksOf([
      [
        { text: "Part I: Philosophy", size: 18 },
        { text: "The German-Soviet Pact", size: 14 },
        ...prose("pact", 16),
      ],
    ]);
    expect(headings(blocks)).toEqual(["Part I: Philosophy", "The German-Soviet Pact"]);
  });
});

describe("pdfToBlocks — front matter before the first bookmarked title (#183)", () => {
  it("title-page and contents lines are body text when the outline starts later", async () => {
    const blocks = await blocksOf(
      [
        [
          { text: "In Defense of Reading", size: 24 },
          { text: "Ann Author 1942", size: 14, gap: 24 },
          // The jacket blurb is set small: not the work's running prose.
          ...prose("blurb", 24).map((row) => ({ ...row, size: 8 })),
        ],
        [
          { text: "Contents", size: 24 },
          { text: "The First Chapter . . . . . . . . . . 1", gap: 16 },
          { text: "The Second Chapter . . . . . . . . . . 9" },
          { text: "Notes on the Translation . . . . . . . 17" },
          { text: "A Note on Sources . . . . . . . . . . 21" },
          { text: "Chronology . . . . . . . . . . . . . 25" },
          { text: "Glossary of Names . . . . . . . . . . 31" },
          { text: "Index . . . . . . . . . . . . . . . . 39" },
        ],
        [{ text: "The First Chapter", size: 18 }, ...prose("chapter one", 16)],
        [{ text: "The Second Chapter", size: 18 }, ...prose("chapter two", 16)],
      ],
      // The bookmarks point a page early, as the motivating book's do: the
      // title text, not the page, says where the work begins.
      [
        { title: "The First Chapter", pageIndex: 1 },
        { title: "The Second Chapter", pageIndex: 2 },
      ],
    );
    expect(headings(blocks)).toEqual(["The First Chapter", "The Second Chapter"]);
    expect(paragraphs(blocks)).toEqual(
      expect.arrayContaining(["In Defense of Reading", "Ann Author 1942", "Contents"]),
    );
  });

  it("a preface with running prose before the first bookmark keeps its heading", async () => {
    const blocks = await blocksOf(
      [
        [{ text: "Preface to the First Edition", size: 18 }, ...prose("preface", 16)],
        [{ text: "The First Chapter", size: 18 }, ...prose("chapter one", 16)],
      ],
      [{ title: "The First Chapter", pageIndex: 1 }],
    );
    expect(headings(blocks)).toEqual(["Preface to the First Edition", "The First Chapter"]);
  });

  it("without an outline, a leading display title stays a heading", async () => {
    const blocks = await blocksOf([
      [{ text: "A Study of Calm Reading", size: 24 }, ...prose("study", 24)],
    ]);
    expect(headings(blocks)).toEqual(["A Study of Calm Reading"]);
  });
});
