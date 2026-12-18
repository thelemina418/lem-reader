// Issue #208 — splitting one ingested PDF into a book of chapter articles,
// like the EPUB path: stable ids, book order, a title per chapter, the PDF's
// own sanitized blocks, per-chapter ingest evidence and flags; and the
// reader's chapter choice, found again by text on Reprocessing.
import { describe, expect, it } from "vitest";
import { normalizeText } from "../../../src/content/normalizeText";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import {
  OPENING_PAGES_TITLE,
  choiceFromPlan,
  pdfBookId,
  planFromChoice,
  plannedChapters,
  splitPdfBook,
  type PdfBookPlan,
} from "../../../src/ingestion/contents/pdfBook";
import { BOOK, evidence, h, p, pdfArticle } from "./pdfBookFixture";

const PLAN: PdfBookPlan = {
  level: 1,
  opening: { title: OPENING_PAGES_TITLE },
  starts: [
    { blockIndex: 1, title: "The River", titleBlock: true },
    { blockIndex: 6, title: "The Sea", titleBlock: true },
    { blockIndex: 8, title: "Notes on Sources", titleBlock: true },
  ],
};

describe("splitPdfBook", () => {
  const article = pdfArticle(undefined, { readingOrderUncertainPages: [3, 5] });
  const split = splitPdfBook({
    article,
    evidence: evidence(),
    plan: PLAN,
    addedAt: "2026-12-02T00:00:00.000Z",
  });

  it("makes one chapter article per planned chapter, in book order, with stable ids", () => {
    expect(split.articles.map((a) => a.id)).toEqual([
      "pdfbook-0123456789ab-c00",
      "pdfbook-0123456789ab-c01",
      "pdfbook-0123456789ab-c02",
      "pdfbook-0123456789ab-c03",
    ]);
    expect(split.articles.map((a) => a.provenance.title)).toEqual([
      OPENING_PAGES_TITLE,
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
    expect(split.articles.map((a) => a.ingestionMeta!.chapterIndex)).toEqual([0, 1, 2, 3]);
    for (const chapter of split.articles) {
      expect(ArticleSchema.parse(chapter)).toEqual(chapter);
      expect(chapter.ingestionMeta!.bookId).toBe("pdfbook-0123456789ab");
      expect(chapter.ingestionMeta!.source).toBe("pdf");
    }
  });

  it("slices the PDF's own blocks, showing a chapter's title heading as its title", () => {
    expect(split.articles[1]!.blocks).toEqual(BOOK.slice(2, 6).map((b) => b.block));
    // Nothing is lost or invented: the chapters' text is the PDF's, minus
    // the three title headings.
    const joined = split.articles.flatMap((a) => a.blocks);
    expect(joined).toEqual(article.blocks.filter((_, i) => ![1, 6, 8].includes(i)));
  });

  it("gives each chapter the reading-order flags of its own pages", () => {
    expect(split.articles.map((a) => a.ingestionMeta!.readingOrderUncertainPages)).toEqual([
      undefined,
      [3],
      undefined,
      [5],
    ]);
  });

  it("gives each chapter the page of each of its own blocks (issue #234)", () => {
    // Chapter blocks exclude their consumed title heading, so do their pages.
    expect(split.articles.map((a) => a.ingestionMeta!.blockPages)).toEqual([
      [1],
      [2, 3, 3, 3],
      [4],
      [5],
    ]);
    for (const chapter of split.articles) {
      expect(chapter.ingestionMeta!.blockPages).toHaveLength(chapter.blocks.length);
    }
  });

  it("takes the pages stored on the article when the response's evidence is absent", () => {
    const stored = pdfArticle(undefined, { blockPages: BOOK.map((b) => b.page) });
    const fromStored = splitPdfBook({ article: stored, plan: PLAN });
    expect(fromStored.articles.map((a) => a.ingestionMeta!.blockPages)).toEqual([
      [1],
      [2, 3, 3, 3],
      [4],
      [5],
    ]);
  });

  it("counts each chapter's own unsupported parts", () => {
    expect(split.articles.map((a) => a.ingestionMeta!.extractionWarnings)).toEqual([
      [],
      ["1 part of the original could not be displayed"],
      [],
      [],
    ]);
  });

  it("carries the PDF's confidence to every chapter", () => {
    const low = splitPdfBook({
      article: pdfArticle(undefined, { extractionConfidence: "low" }),
      evidence: evidence(),
      plan: PLAN,
    });
    expect(low.articles.every((a) => a.ingestionMeta!.extractionConfidence === "low")).toBe(true);
  });

  it("builds a PDF book record holding the chapters and the chapter choice", () => {
    expect(BookSchema.parse(split.book)).toEqual(split.book);
    expect(split.book).toMatchObject({
      id: pdfBookId(article.id),
      title: "A Calm Book",
      authors: ["Ada Okafor"],
      source: "pdf-upload",
      originalFileHash: "sha256:calmbook",
      chapterArticleIds: split.articles.map((a) => a.id),
      skippedChapterCount: 0,
      addedAt: "2026-12-02T00:00:00.000Z",
    });
    expect(split.book.chapterChoice).toMatchObject({
      kind: "pdf",
      level: 1,
      opening: { title: OPENING_PAGES_TITLE },
    });
  });

  it("gives every chapter a source fingerprint that is the same on every split", () => {
    const again = splitPdfBook({ article, evidence: evidence(), plan: PLAN });
    const keys = split.articles.map((a) => a.provenance.originalHtmlHash);
    expect(new Set(keys).size).toBe(4);
    expect(again.articles.map((a) => a.provenance.originalHtmlHash)).toEqual(keys);
    expect(keys.every((k) => k.startsWith("sha256:calmbook#"))).toBe(true);
  });

  it("leaves out the chapters the reader left out, numbering the rest", () => {
    const left = splitPdfBook({
      article,
      evidence: evidence(),
      plan: { ...PLAN, opening: { title: OPENING_PAGES_TITLE, leftOut: true } },
    });
    expect(left.articles.map((a) => a.provenance.title)).toEqual([
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
    expect(left.articles[0]!.id).toBe("pdfbook-0123456789ab-c00");
    expect(left.chapters[0]).toMatchObject({ key: "open", articleId: null });
  });

  it("carries every flag to every chapter when the page evidence is missing", () => {
    const blind = splitPdfBook({ article, plan: PLAN });
    expect(blind.articles[0]!.ingestionMeta!.readingOrderUncertainPages).toEqual([3, 5]);
  });

  it("keeps a one-block chapter's heading rather than emptying it", () => {
    const parts = pdfArticle([
      p("Opening words of the book."),
      h(2, "Part One"),
      h(2, "Chapter 1"),
      p("Text."),
    ]);
    const result = splitPdfBook({
      article: parts,
      plan: {
        level: 1,
        starts: [
          { blockIndex: 1, title: "Part One", titleBlock: true },
          { blockIndex: 2, title: "Chapter 1", titleBlock: true },
        ],
      },
    });
    expect(result.articles[1]!.blocks).toEqual([h(2, "Part One")]);
    expect(result.articles[2]!.blocks).toEqual([p("Text.")]);
  });

  it("titles a book with no chapter starts by the PDF's own title", () => {
    expect(plannedChapters(article, { level: 1, starts: [] })).toEqual([
      { key: "open", title: "A Calm Book", leftOut: false, from: 0, to: 10, titleBlock: null },
    ]);
  });

  it("keeps every chapter's text identical to the PDF's (no sanitizer of its own)", () => {
    const text = split.articles.map((a) => normalizeText(a)).join(" ");
    for (const word of ["river runs past", "salt marsh", "listed at the end"]) {
      expect(text).toContain(word);
    }
  });
});

describe("unplaced outline entries of a PDF book (issue #225)", () => {
  const UNPLACED = [
    { title: "Plates", depth: 0 },
    { title: "Plate 3: the ford at dusk", depth: 1 },
  ];

  it("records the PDF's unplaced outline entries on the book, in outline order", () => {
    const split = splitPdfBook({
      article: pdfArticle(undefined, { unplacedOutlineEntries: UNPLACED }),
      evidence: evidence(),
      plan: PLAN,
    });
    expect(split.book.unplacedOutlineEntries).toEqual(UNPLACED);
    expect(BookSchema.parse(split.book)).toEqual(split.book);
    for (const chapter of split.articles)
      expect(Object.keys(chapter.ingestionMeta!)).not.toContain("unplacedOutlineEntries");
  });

  it("leaves the key off the book when every outline entry landed", () => {
    const split = splitPdfBook({ article: pdfArticle(), evidence: evidence(), plan: PLAN });
    expect(Object.keys(split.book)).not.toContain("unplacedOutlineEntries");
  });
});

describe("the chapter choice across Reprocessing", () => {
  const article = pdfArticle();

  it("finds every start again by its text in the same PDF", () => {
    const choice = choiceFromPlan(article, PLAN);
    if (choice.kind !== "pdf") throw new Error("expected a PDF choice");
    expect(planFromChoice(article, choice)).toEqual(PLAN);
  });

  it("finds the starts where a better ingest moved them", () => {
    const choice = choiceFromPlan(article, PLAN);
    if (choice.kind !== "pdf") throw new Error("expected a PDF choice");
    const fresh = pdfArticle([p("A new cover line the better ingest found."), ...article.blocks]);
    expect(planFromChoice(fresh, choice).starts.map((s) => s.blockIndex)).toEqual([2, 7, 9]);
  });

  it("drops a start whose block is gone, so its pages join the chapter before", () => {
    const choice = choiceFromPlan(article, PLAN);
    if (choice.kind !== "pdf") throw new Error("expected a PDF choice");
    const fresh = pdfArticle(article.blocks.filter((_, i) => i !== 6));
    expect(planFromChoice(fresh, choice).starts.map((s) => s.title)).toEqual([
      "The River",
      "Notes on Sources",
    ]);
  });

  it("keeps the reader's names and leave-outs", () => {
    const named: PdfBookPlan = {
      ...PLAN,
      starts: [
        { ...PLAN.starts[0]!, title: "River" },
        { ...PLAN.starts[1]!, leftOut: true },
        PLAN.starts[2]!,
      ],
    };
    const choice = choiceFromPlan(article, named);
    if (choice.kind !== "pdf") throw new Error("expected a PDF choice");
    const again = planFromChoice(article, choice);
    expect(again.starts.map((s) => [s.title, s.leftOut === true])).toEqual([
      ["River", false],
      ["The Sea", true],
      ["Notes on Sources", false],
    ]);
  });
});
