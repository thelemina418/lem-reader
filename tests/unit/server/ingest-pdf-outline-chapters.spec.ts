// Issue #121 / ADR 0016 — a magazine issue stays one article; its chapters,
// one per magazine article, come from the PDF's outline. Proven through the
// REAL orchestrator `ingest()` over PDFs built in code: the stored structure
// and the stored outline evidence a later re-derivation reads.
import { describe, expect, it } from "vitest";
import { ingest, shiftOutlineChapters } from "../../../server/ingest";
import type { CanonicalArticle } from "../../../src/content/schema";
import { deriveWorkStructure, structureSourceOf } from "../../../src/content/structure";
import {
  buildContentStream,
  serializePdf,
  type OutlineEntry,
  type TextLine,
} from "../../fixtures/pdf/generate-synthetic-pdfs";

const body = (y: number, text: string): TextLine => ({ x: 60, y, font: "F1", size: 12, text });
const display = (y: number, text: string): TextLine => ({ x: 60, y, font: "F2", size: 18, text });

/** One magazine article page: a display headline (or none), body prose, a
 * display-size pull quote, and more prose. */
function articlePage(headline: string | null, quote: string, words: string): string {
  return buildContentStream([
    ...(headline === null ? [] : [display(740, headline)]),
    body(700, `${words} opens the article with ordinary prose for the reader.`),
    body(684, `${words} continues on the next line of the same paragraph.`),
    body(668, `${words} ends the opening paragraph with one more line.`),
    display(620, quote),
    body(580, `${words} resumes after the pull quote with more prose.`),
    body(564, `${words} carries the article on to the foot of the page.`),
  ]);
}

const COVER = buildContentStream([
  body(740, "Cover lines for this issue of the quarterly magazine appear here."),
  body(724, "Contents: the river keepers, night trains, the salt marsh."),
  body(708, "Printed and bound in the harbour town for subscribers."),
]);

const PAGES = [
  COVER,
  articlePage("THE RIVER KEEPERS", "We waited all night", "The river story"),
  articlePage("Night Trains of the North", "The line never closed", "The train story"),
  // The third article's page opens with prose at body size, no headline.
  articlePage(null, "Salt on every window", "The marsh story"),
];

async function ingestIssue(outlines?: OutlineEntry[]): Promise<CanonicalArticle> {
  const bytes = serializePdf({ pages: PAGES, ...(outlines ? { outlines } : {}) });
  const response = await ingest({ pdf: bytes.toString("base64"), filename: "quarterly.pdf" });
  if (!response.ok || !("article" in response)) throw new Error("expected an article");
  return response.article;
}

const chapters = (article: CanonicalArticle) =>
  article.structure!.destinations.filter((d) => d.kind === "chapter");

const TOP_LEVEL: OutlineEntry[] = [
  { title: "River keepers", pageIndex: 1 },
  { title: "Night trains", pageIndex: 2 },
  { title: "The salt marsh", pageIndex: 3 },
];

describe("ingest — magazine-issue PDF chapters from the outline (issue #121)", () => {
  it("derives exactly one chapter per top-level outline entry, named by the outline", async () => {
    const article = await ingestIssue(TOP_LEVEL);
    // Without the outline, display-size pull quotes would be chapters too.
    expect(chapters(article).map((c) => [c.title, c.titleSource])).toEqual([
      ["River keepers", "publisher"],
      ["Night trains", "publisher"],
      ["The salt marsh", "publisher"],
    ]);
    // The cover belongs to the first chapter.
    expect(chapters(article)[0]!.startOffset).toBe(0);
    // The printed text is unchanged: the headline keeps its own words.
    const texts = article.blocks.map((b) =>
      "content" in b ? b.content.map((r) => r.text).join("") : "",
    );
    expect(texts).toContain("THE RIVER KEEPERS");
  });

  it("starts a chapter at a destination that lands on prose, not a heading", async () => {
    const article = await ingestIssue(TOP_LEVEL);
    const third = chapters(article)[2]!;
    const opening = article.blocks[third.startBlock]!;
    expect(opening.kind).toBe("paragraph");
    expect("content" in opening && opening.content[0]!.text).toMatch(/^The marsh story opens/);
  });

  it("uses the children of a single top-level entry that wraps the issue", async () => {
    const article = await ingestIssue([
      { title: "Quarterly, Spring issue", pageIndex: 0, children: TOP_LEVEL },
    ]);
    expect(chapters(article).map((c) => c.title)).toEqual([
      "River keepers",
      "Night trains",
      "The salt marsh",
    ]);
  });

  it("never makes chapters of nested outline entries", async () => {
    const article = await ingestIssue([
      {
        ...TOP_LEVEL[0]!,
        children: [{ title: "The pull quote", pageIndex: 1, top: 638 }],
      },
      TOP_LEVEL[1]!,
      {
        ...TOP_LEVEL[2]!,
        children: [{ title: "Salt on every window", pageIndex: 3, top: 638 }],
      },
    ]);
    expect(chapters(article).map((c) => c.title)).toEqual([
      "River keepers",
      "Night trains",
      "The salt marsh",
    ]);
  });

  it("names a chapter whose outline title has no letters with the printed headline", async () => {
    const article = await ingestIssue([
      { title: "3", pageIndex: 1 },
      { title: "•", pageIndex: 2 },
      { title: "The salt marsh", pageIndex: 3 },
    ]);
    expect(chapters(article).map((c) => [c.title, c.titleSource])).toEqual([
      ["THE RIVER KEEPERS", "heading"],
      ["Night Trains of the North", "heading"],
      ["The salt marsh", "publisher"],
    ]);
  });

  it("keeps the structure of a PDF with no outline exactly as before", async () => {
    const article = await ingestIssue();
    expect(article.ingestionMeta?.outlineChapters).toBeUndefined();
    // Heading-derived: headlines and pull quotes alike (the pre-#121 shape).
    expect(chapters(article).map((c) => [c.title, c.titleSource])).toEqual([
      ["THE RIVER KEEPERS", "heading"],
      ["We waited all night", "heading"],
      ["Night Trains of the North", "heading"],
      ["The line never closed", "heading"],
      ["Salt on every window", "heading"],
    ]);
    expect(article.structure).toEqual(
      deriveWorkStructure({ ...article, provenanceTitle: article.provenance.title }),
    );
  });

  it("re-derives the same chapter ids from the saved article", async () => {
    const article = await ingestIssue(TOP_LEVEL);
    const saved = JSON.parse(JSON.stringify(article)) as CanonicalArticle;
    const { structure: _snapshot, ...withoutSnapshot } = saved;
    void _snapshot;
    const rederived = deriveWorkStructure(structureSourceOf(withoutSnapshot as CanonicalArticle))!;
    expect(rederived.destinations.filter((d) => d.kind === "chapter")).toEqual(chapters(article));
  });
});

describe("shiftOutlineChapters — landings after the doubled title is consumed", () => {
  it("moves landings back one block and keeps one on the consumed title", () => {
    expect(
      shiftOutlineChapters(
        [
          { blockIndex: 0, title: "Issue title" },
          { blockIndex: 4, title: "Second" },
        ],
        1,
        9,
      ),
    ).toEqual([
      { blockIndex: 0, title: "Issue title" },
      { blockIndex: 3, title: "Second" },
    ]);
  });

  it("lets a landing on the block after the title name the opening chapter", () => {
    expect(
      shiftOutlineChapters(
        [
          { blockIndex: 0, title: "Issue title" },
          { blockIndex: 1, title: "First article" },
          { blockIndex: 4, title: "Second" },
        ],
        1,
        9,
      ),
    ).toEqual([
      { blockIndex: 0, title: "First article" },
      { blockIndex: 3, title: "Second" },
    ]);
  });

  it("changes nothing when no title was consumed", () => {
    const entries = [
      { blockIndex: 0, title: "A" },
      { blockIndex: 2, title: "B" },
    ];
    expect(shiftOutlineChapters(entries, 0, 3)).toEqual(entries);
  });
});

describe("ingest — PDF book evidence on the response (issue #208)", () => {
  async function respond(outlines?: OutlineEntry[]) {
    const bytes = serializePdf({ pages: PAGES, ...(outlines ? { outlines } : {}) });
    const response = await ingest({ pdf: bytes.toString("base64"), filename: "quarterly.pdf" });
    if (!response.ok || !("article" in response)) throw new Error("expected an article");
    return response;
  }

  it("carries every landed outline entry with its depth, and a page per block", async () => {
    const response = await respond([
      {
        ...TOP_LEVEL[0]!,
        children: [{ title: "The pull quote", pageIndex: 1, top: 638 }],
      },
      TOP_LEVEL[1]!,
      TOP_LEVEL[2]!,
    ]);
    const evidence = response.pdf!;
    expect(evidence.outline.map((e) => [e.title, e.depth])).toEqual([
      ["River keepers", 0],
      ["The pull quote", 1],
      ["Night trains", 0],
      ["The salt marsh", 0],
    ]);
    expect(evidence.blockPages).toHaveLength(response.article.blocks.length);
    // Each landing names the block its destination landed on.
    const landing = response.article.blocks[evidence.outline[2]!.blockIndex]!;
    expect("content" in landing && landing.content[0]!.text).toBe("Night Trains of the North");
    expect(evidence.blockPages[evidence.outline[2]!.blockIndex]).toBe(3);
  });

  it("never stores the evidence on the article itself", async () => {
    const response = await respond(TOP_LEVEL);
    expect(Object.keys(response.article.ingestionMeta!)).not.toContain("pdf");
    expect(Object.keys(response.article)).not.toContain("pdf");
  });

  it("sends an empty outline for a PDF with no outline", async () => {
    const response = await respond();
    expect(response.pdf!.outline).toEqual([]);
    expect(response.pdf!.blockPages).toHaveLength(response.article.blocks.length);
  });
});

describe("ingest — outline entries that land nowhere are recorded (issue #191)", () => {
  it("stores an unplaced entry in the article's ingest evidence", async () => {
    const pages = [...PAGES, ""]; // a trailing blank page: nothing to land on
    const bytes = serializePdf({
      pages,
      outlines: [...TOP_LEVEL, { title: "Back cover", pageIndex: 4 }],
    });
    const response = await ingest({ pdf: bytes.toString("base64"), filename: "quarterly.pdf" });
    if (!response.ok || !("article" in response)) throw new Error("expected an article");
    expect(response.article.ingestionMeta?.unplacedOutlineEntries).toEqual([
      { title: "Back cover", depth: 0 },
    ]);
    // The placed chapters are untouched.
    expect(chapters(response.article).map((c) => c.title)).toEqual([
      "River keepers",
      "Night trains",
      "The salt marsh",
    ]);
  });

  it("stores nothing when every entry landed", async () => {
    const article = await ingestIssue(TOP_LEVEL);
    expect(Object.keys(article.ingestionMeta!)).not.toContain("unplacedOutlineEntries");
  });
});

describe("ingest — each block's page is stored as ingest evidence (issue #234)", () => {
  it("stores one page per block on a PDF article, matching the response's evidence", async () => {
    const bytes = serializePdf({ pages: PAGES, outlines: TOP_LEVEL });
    const response = await ingest({ pdf: bytes.toString("base64"), filename: "quarterly.pdf" });
    if (!response.ok || !("article" in response)) throw new Error("expected an article");
    const stored = response.article.ingestionMeta!.blockPages!;
    expect(stored).toHaveLength(response.article.blocks.length);
    expect(stored).toEqual(response.pdf!.blockPages);
    // Pages run in reading order from the cover (page 1) to the last page.
    expect(stored[0]).toBe(1);
    expect(stored[stored.length - 1]).toBe(PAGES.length);
    const headline = response.article.blocks.findIndex(
      (b) => "content" in b && b.content[0]!.text === "Night Trains of the North",
    );
    expect(stored[headline]).toBe(3);
  });

  it("leaves the key off a non-PDF article", async () => {
    const response = await ingest({ markdown: "# Title\n\nSome prose.\n", filename: "a.md" });
    if (!response.ok || !("article" in response)) throw new Error("expected an article");
    expect(Object.keys(response.article.ingestionMeta!)).not.toContain("blockPages");
  });
});
