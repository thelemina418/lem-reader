// Issue #208 — the Contents review model: the tree the reader sees, their
// edits, and what saving writes. Heading edits become ordinary corrections
// over the document as ingested (ADR 0014: visible in the correction view,
// undone by Restore original); chapter edits become the book's chapter
// choice. With no edits, saving is exactly the default ("Add now").
import { describe, expect, it } from "vitest";
import { applyCorrections } from "../../../src/content/corrections/engine";
import { BookSchema, CorrectionSchema, type Book } from "../../../src/content/schema";
import { deriveToc } from "../../../src/content/toc";
import {
  NO_EDITS,
  blockKey,
  buildReviewSave,
  choiceFromEdits,
  editsFromChoice,
  hasEdits,
  headingsUncertain,
  lineCandidates,
  reviewTree,
  type HeadingEdit,
  type ReviewDocument,
  type ReviewEdits,
} from "../../../src/ingestion/contents/contentsReviewModel";
import { OPENING_PAGES_TITLE, splitPdfBook } from "../../../src/ingestion/contents/pdfBook";
import { evidence, h, p, pdfArticle } from "./pdfBookFixture";

let n = 0;
const meta = { createdAt: "2026-12-03T00:00:00.000Z", newId: () => `c${(n += 1)}` };

const withEdits = (patch: Partial<ReviewEdits>): ReviewEdits => ({ ...NO_EDITS, ...patch });
const headings = (entries: [number, HeadingEdit][], doc = 0) =>
  new Map(entries.map(([block, edit]) => [blockKey(doc, block), edit]));

const article = pdfArticle();
const asArticle: ReviewDocument = { kind: "pdf", article, evidence: evidence(), asBook: false };
const asBook: ReviewDocument = { kind: "pdf", article, evidence: evidence(), asBook: true };

const tocTexts = (a: Parameters<typeof deriveToc>[0]) =>
  deriveToc(a)
    .filter((e) => e.blockIndex >= 0)
    .map((e) => `${e.depth}:${e.text}`);

describe("when review is suggested", () => {
  it("suggests review for a PDF with no outline or a flagged reading order", () => {
    expect(headingsUncertain(asArticle)).toBe(false);
    expect(headingsUncertain({ ...asArticle, evidence: evidence([]) })).toBe(true);
    expect(headingsUncertain({ kind: "pdf", article, asBook: false })).toBe(true);
    const flagged = pdfArticle(undefined, { readingOrderUncertainPages: [2] });
    expect(
      headingsUncertain({ kind: "pdf", article: flagged, evidence: evidence(), asBook: false }),
    ).toBe(true);
  });

  it("counts any change as an edit, and none as the default", () => {
    expect(hasEdits(NO_EDITS)).toBe(false);
    expect(hasEdits(withEdits({ leftOut: new Set(["open"]) }))).toBe(true);
    expect(hasEdits(withEdits({ level: 2 }))).toBe(true);
  });
});

describe("the tree for an article", () => {
  it("lists the headings with their nesting", () => {
    const tree = reviewTree(asArticle, NO_EDITS);
    expect(tree.kind).toBe("article");
    expect(tree.headings.map((r) => `${r.depth}:${r.text}`)).toEqual([
      "0:The River",
      "1:At the ford",
      "0:The Sea",
      "0:Notes on Sources",
    ]);
  });

  it("shows renames, level changes, removals and lines made headings", () => {
    const edits = withEdits({
      headings: headings([
        [1, { text: "Rivers" }],
        [6, { level: 3 }],
        [8, { removed: true }],
        [0, { added: true }],
      ]),
    });
    const rows = reviewTree(asArticle, edits).headings;
    expect(rows.map((r) => [r.text, r.level, r.depth, r.removed, r.added])).toEqual([
      ["A Calm Book, printed for its readers.", 2, 0, false, true],
      ["Rivers", 2, 0, false, false],
      ["At the ford", 3, 1, false, false],
      ["The Sea", 3, 1, false, false],
      ["Notes on Sources", 2, 0, true, false],
    ]);
  });

  it("finds short lines to turn into headings, never long paragraphs", () => {
    expect(lineCandidates(asArticle, NO_EDITS, "calm book").map((c) => c.block)).toEqual([0]);
    expect(lineCandidates(asArticle, NO_EDITS, "")).toEqual([]);
    const long = pdfArticle([p(Array.from({ length: 30 }, () => "calm").join(" "))]);
    expect(lineCandidates({ kind: "pdf", article: long, asBook: false }, NO_EDITS, "calm")).toEqual(
      [],
    );
  });
});

describe("saving an article", () => {
  it("saves the article exactly as ingested with no edits", () => {
    const save = buildReviewSave(asArticle, NO_EDITS, meta);
    expect(save).toEqual({ kind: "article", article, corrections: [] });
  });

  it("turns heading edits into corrections the Contents reflects", () => {
    const edits = withEdits({
      headings: headings([
        [1, { text: "Rivers" }],
        [3, { level: 2 }],
        [8, { removed: true }],
        [0, { added: true, text: "Front matter" }],
      ]),
    });
    const save = buildReviewSave(asArticle, edits, meta);
    if (save.kind !== "article") throw new Error("expected an article");
    expect(save.article).toBe(article); // the original is preserved untouched
    expect(save.corrections.map((c) => c.kind)).toEqual([
      "set-type",
      "rename-heading",
      "rename-heading",
      "set-type",
      "set-type",
    ]);
    for (const c of save.corrections) expect(CorrectionSchema.parse(c)).toEqual(c);
    const view = applyCorrections(article, save.corrections);
    expect(view.outcomes.every((o) => o.status === "applied")).toBe(true);
    expect(tocTexts(view.view.article)).toEqual([
      "0:Front matter",
      "0:Rivers",
      "0:At the ford",
      "0:The Sea",
    ]);
    // Restore original: with the corrections gone, the Contents is as ingested.
    expect(tocTexts(applyCorrections(article, []).view.article)).toEqual(tocTexts(article));
  });
});

describe("the tree for a PDF book", () => {
  it("starts chapters at the default level, with each chapter's own headings", () => {
    const tree = reviewTree(asBook, NO_EDITS);
    expect(tree.levels).toEqual([1, 2]);
    expect(tree.level).toBe(1);
    expect(tree.chapters.map((c) => [c.key, c.title, c.canMerge])).toEqual([
      ["open", OPENING_PAGES_TITLE, false],
      ["s1", "The River", true],
      ["s6", "The Sea", true],
      ["s8", "Notes on Sources", true],
    ]);
    expect(tree.chapters[1]!.headings.map((r) => r.text)).toEqual(["At the ford"]);
  });

  it("starts chapters at level 2 when the reader chooses it", () => {
    // "The River" opens with its first section, so its first page joins
    // "At the ford" rather than making a chapter of its own heading.
    const tree = reviewTree(asBook, withEdits({ level: 2 }));
    expect(tree.chapters.map((c) => c.title)).toEqual([
      OPENING_PAGES_TITLE,
      "At the ford",
      "The Sea",
      "Notes on Sources",
    ]);
  });

  it("merges a chapter into the one before, and starts one where asked", () => {
    const merged = reviewTree(asBook, withEdits({ startsRemoved: new Set([6]) }));
    expect(merged.chapters.map((c) => c.title)).toEqual([
      OPENING_PAGES_TITLE,
      "The River",
      "Notes on Sources",
    ]);
    expect(merged.chapters[1]!.headings.map((r) => r.text)).toEqual(["At the ford", "The Sea"]);
    const started = reviewTree(asBook, withEdits({ startsAdded: new Set([3]) }));
    expect(started.chapters.map((c) => c.title)).toContain("At the ford");
  });

  it("never lets the last kept chapter be left out", () => {
    const tree = reviewTree(asBook, withEdits({ leftOut: new Set(["open", "s1", "s6"]) }));
    expect(tree.chapters.map((c) => c.canLeaveOut)).toEqual([true, true, true, false]);
  });

  it("builds chapters from the headings when the PDF has no outline", () => {
    const tree = reviewTree({ kind: "pdf", article, asBook: true }, NO_EDITS);
    expect(tree.chapters.map((c) => c.title)).toEqual([
      OPENING_PAGES_TITLE,
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
  });
});

describe("saving a PDF book", () => {
  it("saves exactly the default split with no edits", () => {
    const save = buildReviewSave(asBook, NO_EDITS, meta);
    if (save.kind !== "book") throw new Error("expected a book");
    const plain = splitPdfBook({
      article,
      evidence: evidence(),
      plan: {
        level: 1,
        opening: { title: OPENING_PAGES_TITLE },
        starts: [
          { blockIndex: 1, title: "The River", titleBlock: true },
          { blockIndex: 6, title: "The Sea", titleBlock: true },
          { blockIndex: 8, title: "Notes on Sources", titleBlock: true },
        ],
      },
      addedAt: meta.createdAt,
    });
    expect(save.articles).toEqual(plain.articles);
    expect(save.book).toEqual(plain.book);
    expect(save.corrections.size).toBe(0);
  });

  it("keeps chapter names, merges and leave-outs in the chapter choice", () => {
    const save = buildReviewSave(
      asBook,
      withEdits({
        startsRemoved: new Set([8]),
        chapterTitles: new Map([["s1", "Rivers"]]),
        leftOut: new Set(["open"]),
      }),
      meta,
    );
    if (save.kind !== "book") throw new Error("expected a book");
    expect(save.articles.map((a) => a.provenance.title)).toEqual(["Rivers", "The Sea"]);
    expect(BookSchema.parse(save.book).chapterChoice).toMatchObject({
      kind: "pdf",
      opening: { leftOut: true },
      starts: [{ title: "Rivers" }, { title: "The Sea" }],
    });
  });

  it("puts heading edits on the chapter they fall in, as corrections", () => {
    const save = buildReviewSave(
      asBook,
      withEdits({ headings: headings([[3, { text: "Crossing at the ford" }]]) }),
      meta,
    );
    if (save.kind !== "book") throw new Error("expected a book");
    const river = save.articles[1]!;
    const list = save.corrections.get(river.id)!;
    expect(list.map((c) => c.kind)).toEqual(["rename-heading"]);
    expect(tocTexts(applyCorrections(river, list).view.article)).toEqual([
      "0:Crossing at the ford",
    ]);
    expect(save.corrections.size).toBe(1);
  });
});

describe("reopening a saved PDF book's chapters", () => {
  const pdfBook = asBook as Extract<ReviewDocument, { kind: "pdf" }>;
  const savedChoice = (edits: ReviewEdits) => {
    const save = buildReviewSave(asBook, edits, meta);
    if (save.kind !== "book") throw new Error("expected a book");
    return BookSchema.parse(save.book).chapterChoice;
  };

  it("opens on the defaults for a book saved without changes, or with no choice", () => {
    expect(reviewTree(asBook, editsFromChoice(pdfBook, savedChoice(NO_EDITS)))).toEqual(
      reviewTree(asBook, NO_EDITS),
    );
    expect(editsFromChoice(pdfBook, undefined)).toBe(NO_EDITS);
  });

  it("shows merges, added starts, names and leave-outs as the reader left them", () => {
    const edits = withEdits({
      startsRemoved: new Set([6]),
      startsAdded: new Set([3]),
      chapterTitles: new Map([
        ["s1", "Rivers"],
        ["open", "Front matter"],
      ]),
      leftOut: new Set(["s8"]),
    });
    const reopened = editsFromChoice(pdfBook, savedChoice(edits));
    const shape = (e: ReviewEdits) =>
      reviewTree(asBook, e).chapters.map((c) => [c.key, c.title, c.leftOut]);
    expect(shape(reopened)).toEqual(shape(edits));
    expect(shape(reopened)).toEqual([
      ["open", "Front matter", false],
      ["s1", "Rivers", false],
      ["s3", "At the ford", false],
      ["s8", "Notes on Sources", true],
    ]);
  });

  it("turns the edits back into the chapter choice Reprocessing divides by", () => {
    const edits = withEdits({ startsRemoved: new Set([6, 8]) });
    expect(choiceFromEdits(pdfBook, edits)).toEqual(savedChoice(edits));
  });
});

describe("an EPUB in review", () => {
  const chapterA = {
    ...pdfArticle([h(2, "Morning"), p("Text."), h(3, "Noon")]),
    id: "epub-aaaaaaaaaaaa-c00",
  };
  const chapterB = { ...pdfArticle([p("More text.")]), id: "epub-aaaaaaaaaaaa-c01" };
  const articles = [
    {
      ...chapterA,
      provenance: { ...chapterA.provenance, title: "One", originalHtmlHash: "sha256:one" },
      ingestionMeta: {
        ...chapterA.ingestionMeta!,
        source: "epub-chapter" as const,
        chapterIndex: 0,
      },
    },
    {
      ...chapterB,
      provenance: { ...chapterB.provenance, title: "Two", originalHtmlHash: "sha256:two" },
      ingestionMeta: {
        ...chapterB.ingestionMeta!,
        source: "epub-chapter" as const,
        chapterIndex: 1,
      },
    },
  ];
  const book: Book = BookSchema.parse({
    id: "epub-aaaaaaaaaaaa",
    title: "Days",
    language: "en",
    chapterArticleIds: articles.map((a) => a.id),
    source: "epub-upload",
    originalFileHash: "sha256:days",
    addedAt: "2026-12-01T00:00:00.000Z",
  });
  const doc: ReviewDocument = { kind: "epub", book, articles };

  it("is never suggested: an EPUB declares its contents", () => {
    expect(headingsUncertain(doc)).toBe(false);
  });

  it("shows each chapter with its own headings, offering no merges", () => {
    const tree = reviewTree(doc, NO_EDITS);
    expect(tree.chapters.map((c) => [c.title, c.canMerge, c.headings.length])).toEqual([
      ["One", false, 2],
      ["Two", false, 0],
    ]);
  });

  it("saves the book unchanged with no edits", () => {
    const save = buildReviewSave(doc, NO_EDITS, meta);
    if (save.kind !== "book") throw new Error("expected a book");
    expect(save.book).toEqual(book);
    expect(save.articles).toEqual(articles);
  });

  it("leaves a chapter out, renames another, and numbers the rest", () => {
    const save = buildReviewSave(
      doc,
      withEdits({
        leftOut: new Set(["a0"]),
        chapterTitles: new Map([["a1", "Second"]]),
      }),
      meta,
    );
    if (save.kind !== "book") throw new Error("expected a book");
    expect(save.articles.map((a) => [a.provenance.title, a.ingestionMeta!.chapterIndex])).toEqual([
      ["Second", 0],
    ]);
    expect(save.book.chapterArticleIds).toEqual(["epub-aaaaaaaaaaaa-c01"]);
    expect(save.book.chapterChoice).toEqual({
      kind: "epub",
      chapters: [
        { source: "sha256:one", leftOut: true },
        { source: "sha256:two", title: "Second" },
      ],
    });
  });

  it("puts heading edits on their chapter as corrections", () => {
    const save = buildReviewSave(
      doc,
      withEdits({ headings: headings([[2, { level: 2 }]], 0) }),
      meta,
    );
    if (save.kind !== "book") throw new Error("expected a book");
    expect(save.corrections.get("epub-aaaaaaaaaaaa-c00")!.map((c) => c.kind)).toEqual(["set-type"]);
  });
});
