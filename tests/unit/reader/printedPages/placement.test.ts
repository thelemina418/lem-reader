// Issue #234 (ADR 0027) — the rules connecting a printed page to the text:
// exact, unique matches or nothing (highlights), and page-level place
// keeping (block page numbers recorded at ingest).
import { describe, expect, it } from "vitest";
import { applyCorrections, blockTargetFor } from "../../../../src/content/corrections/engine";
import { articleGraphemeIndex } from "../../../../src/content/normalizeText";
import {
  blocksForPage,
  buildPageText,
  keptOnPage,
  matchSelection,
  offsetForPage,
  pageAtOffset,
  pageSpan,
  pieceRanges,
  placeOnPage,
  shownBlockPages,
  textIndexAt,
  textOfRange,
} from "../../../../src/reader/printedPages/placement";
import { BOOK, p, pdfArticle } from "../../ingestion/pdfBookFixture";

const pages = BOOK.map((b) => b.page);
const article = pdfArticle(undefined, { blockPages: pages });

describe("the page's own text", () => {
  it("joins pieces as ingest does: spaces collapse, a hyphen at a line end before lowercase joins", () => {
    const page = buildPageText([
      { str: "The river  runs", hasEOL: true },
      { str: "past the to-", hasEOL: true },
      { str: "wn, and the Well-", hasEOL: true },
      { str: "Known ford." },
    ]);
    expect(page.text).toBe("The river runs past the town, and the Well- Known ford.");
  });

  it("maps every character back to its piece, and finds piece offsets", () => {
    const page = buildPageText([{ str: "ab", hasEOL: true }, { str: "cd" }]);
    expect(page.text).toBe("ab cd");
    expect(page.pieceOf).toEqual([0, 0, 1, 1, 1]);
    expect(page.charOf).toEqual([0, 1, -1, 0, 1]);
    // A space inside a piece is that piece's (a highlight's fill spans it).
    expect(buildPageText([{ str: "a  b" }]).charOf).toEqual([0, 1, 3]);
    expect(textIndexAt(page, 1, 1)).toBe(4);
    expect(textIndexAt(page, 1, 2)).toBe(5);
    expect([...pieceRanges(page, 1, 4)]).toEqual([
      [0, [[1, 2]]],
      [1, [[0, 1]]],
    ]);
  });
});

describe("matching a printed-page selection back to the text", () => {
  it("matches words that occur once in the page's blocks, as an article-global range", () => {
    const target = matchSelection(article, blocksForPage(pages, 3), "when the  water is low")!;
    expect(target.blockIndex).toBe(4);
    expect(textOfRange(article, target.start, target.end)).toBe("when the water is low");
    expect(target.start).toBeGreaterThan(articleGraphemeIndex(article).blockStartOffsets[4]!);
  });

  it("refuses words that occur twice among the page's blocks", () => {
    expect(matchSelection(article, blocksForPage(pages, 3), "the")).toBeNull();
  });

  it("refuses words that are not in the page's blocks, or span two blocks", () => {
    expect(matchSelection(article, blocksForPage(pages, 3), "salt marsh")).toBeNull();
    expect(matchSelection(article, blocksForPage(pages, 3), "At the ford Cattle")).toBeNull();
    expect(matchSelection(article, blocksForPage(pages, 3), "   ")).toBeNull();
  });

  it("refuses words a correction hid from the text, though the page still shows them", () => {
    const target = blockTargetFor(article, [4])!;
    const hidden = applyCorrections(article, [
      { kind: "hide", id: "c1", createdAt: "2026-12-01T00:00:00.000Z", target },
    ]).article;
    const shownPages = shownBlockPages(hidden, article, pages)!;
    expect(
      matchSelection(hidden, blocksForPage(shownPages, 3), "when the water is low"),
    ).toBeNull();
  });
});

describe("placing an existing highlight on its page", () => {
  const texts = new Map([
    [
      2,
      buildPageText([{ str: "The River", hasEOL: true }, { str: "The river runs past the town" }]),
    ],
    [3, buildPageText([{ str: "in the first chapter of the book." }])],
  ]);

  it("draws words found once on the page the passage starts on", () => {
    expect(placeOnPage(texts, 2, "runs past")).toEqual({ page: 2, start: 20, end: 29 });
  });

  it("looks on the next page when the paragraph carried over", () => {
    expect(placeOnPage(texts, 2, "first chapter")).toEqual({ page: 3, start: 7, end: 20 });
  });

  it("never draws words that occur twice on the page, nor words not there", () => {
    expect(placeOnPage(texts, 2, "The")).toBeNull();
    expect(placeOnPage(texts, 2, "salt marsh")).toBeNull();
    expect(placeOnPage(texts, 7, "runs")).toBeNull();
  });
});

describe("a highlight's skipped sections on its printed page", () => {
  const line = pdfArticle([p("The river runs past the town and on.")]);
  // The PDF breaks the same words over two lines.
  const page = buildPageText([
    { str: "The river  runs past", hasEOL: true },
    { str: "the town and on." },
  ]);
  const draw = (skips: { start: number; end: number }[]) =>
    keptOnPage(page, { start: 0, end: page.text.length }, line, { start: 0, end: 36 }, skips).map(
      (span) => page.text.slice(span.start, span.end),
    );

  it("fills only the kept words", () => {
    expect(draw([{ start: 10, end: 19 }])).toEqual(["The river", "the town and on."]);
    expect(
      draw([
        { start: 4, end: 9 },
        { start: 24, end: 28 },
      ]),
    ).toEqual(["The", "runs past the", "and on."]);
  });

  it("fills the whole placement without any", () => {
    expect(draw([])).toEqual([page.text]);
  });
});

describe("keeping the reader's place by page", () => {
  it("knows the page at a text offset, and the offset that stands for a page", () => {
    const starts = articleGraphemeIndex(article).blockStartOffsets;
    expect(pageAtOffset(article, pages, starts[4]! + 3)).toBe(3);
    expect(offsetForPage(article, pages, 3)).toBe(starts[3]);
    expect(offsetForPage(article, pages, 9)).toBe(starts[9]);
  });

  it("uses the stored pages as they are when no correction changed the blocks", () => {
    expect(shownBlockPages(article, article, pages)).toBe(pages);
  });

  it("has no pages for an article without page evidence, or with evidence that doesn't fit", () => {
    expect(shownBlockPages(article, article, undefined)).toBeNull();
    expect(shownBlockPages(article, article, [1, 2])).toBeNull();
  });

  it("follows split blocks to the page they came from", () => {
    const stored = pdfArticle([p("One two three four."), p("Five six.")], { blockPages: [4, 5] });
    const split = { ...stored, blocks: [p("One two"), p("three four."), stored.blocks[1]!] };
    expect(shownBlockPages(split, stored, [4, 5])).toEqual([4, 4, 5]);
  });

  it("spans a chapter from its first block's page to its last", () => {
    expect(pageSpan([3, 3, 4, 6])).toEqual({ first: 3, last: 6 });
    expect(pageSpan([])).toBeNull();
  });
});
