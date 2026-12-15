// Issue #208 — adding a PDF as a book and saving a file from Contents
// review: dedupe before review, the corrections and the cover riding the
// one save, and "Add now" saving exactly the defaults.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/ingestion/IngestionClient", () => ({
  ingestUrl: vi.fn(),
  ingestHtml: vi.fn(),
  ingestMarkdown: vi.fn(),
  ingestPdf: vi.fn(),
  ingestEpub: vi.fn(),
  ingestPastedTranscript: vi.fn(),
  browserPreferredLanguages: vi.fn(),
  IngestionError: class IngestionError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  },
}));
vi.mock("../../../src/ingestion/LibrarySource", () => ({
  dexieLibrarySource: { has: vi.fn(), open: vi.fn(), saveIfAbsent: vi.fn() },
}));
vi.mock("../../../src/persistence/booksStore", () => ({ hasBook: vi.fn(), saveBook: vi.fn() }));
vi.mock("../../../src/ingestion/pdfClient", () => ({ renderPdfCover: vi.fn() }));

import { ingestPdf } from "../../../src/ingestion/IngestionClient";
import { dexieLibrarySource } from "../../../src/ingestion/LibrarySource";
import { hasBook, saveBook } from "../../../src/persistence/booksStore";
import { renderPdfCover } from "../../../src/ingestion/pdfClient";
import { addToLibrary, prepareFile } from "../../../src/ingestion/addToLibrary";
import { NO_EDITS, blockKey } from "../../../src/ingestion/contents/contentsReviewModel";
import { evidence, pdfArticle } from "./pdfBookFixture";

const article = pdfArticle();
const pdfFile = () => new File([new Uint8Array([37, 80, 68, 70])], "calm.pdf");
const cover = {
  assetId: "img-aaaaaaaaaaaa",
  contentType: "image/webp" as const,
  byteLength: 3,
  bytes: new Uint8Array([1, 2, 3]),
};

beforeEach(() => {
  vi.mocked(ingestPdf).mockReset();
  vi.mocked(ingestPdf).mockResolvedValue({
    article,
    assets: [],
    confidence: "high",
    pdf: evidence(),
  } as never);
  vi.mocked(dexieLibrarySource.has).mockReset().mockResolvedValue(false);
  vi.mocked(dexieLibrarySource.open).mockReset().mockResolvedValue(null);
  vi.mocked(dexieLibrarySource.saveIfAbsent).mockReset().mockResolvedValue(true);
  vi.mocked(hasBook).mockReset().mockResolvedValue(false);
  vi.mocked(saveBook).mockReset().mockResolvedValue(undefined);
  vi.mocked(renderPdfCover).mockReset().mockResolvedValue(cover);
});

describe("adding a PDF as a book", () => {
  it("saves the default chapters with the first page as the cover", async () => {
    const outcome = await addToLibrary({ kind: "file", file: pdfFile(), asBook: true }, ["Rivers"]);
    expect(outcome).toMatchObject({
      outcome: "saved-book",
      bookId: "pdfbook-0123456789ab",
      title: "A Calm Book",
      firstChapterArticleId: "pdfbook-0123456789ab-c00",
    });
    const [book, chapters, , savedCover, corrections] = vi.mocked(saveBook).mock.calls[0]!;
    expect(book).toMatchObject({
      source: "pdf-upload",
      coverAssetId: cover.assetId,
      tags: ["Rivers"],
    });
    expect(chapters.map((c) => c.provenance.title)).toEqual([
      "Opening pages",
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
    expect(savedCover).toBe(cover);
    expect(corrections?.size).toBe(0);
  });

  it("saves a typeset-cover book when the first page can't be drawn", async () => {
    vi.mocked(renderPdfCover).mockResolvedValue(null);
    await addToLibrary({ kind: "file", file: pdfFile(), asBook: true });
    const [book, , , savedCover] = vi.mocked(saveBook).mock.calls[0]!;
    expect(book.coverAssetId).toBeUndefined();
    expect(savedCover).toBeUndefined();
  });

  it("refuses a PDF already added as a book, before review", async () => {
    vi.mocked(hasBook).mockResolvedValue(true);
    expect(await prepareFile(pdfFile(), true)).toEqual({
      outcome: "refused",
      reason: "already-in-library",
      existingBookId: "pdfbook-0123456789ab",
    });
  });

  it("keeps a PDF added as an article on today's path", async () => {
    const outcome = await addToLibrary({ kind: "file", file: pdfFile() });
    expect(outcome).toMatchObject({ outcome: "saved-article", articleId: article.id });
    expect(vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]).toEqual([article, [], []]);
    expect(saveBook).not.toHaveBeenCalled();
  });
});

describe("saving from Contents review", () => {
  it("saves an article with its heading edits as corrections, in one call", async () => {
    const prepared = await prepareFile(pdfFile(), false);
    if (prepared.outcome !== "prepared") throw new Error("expected prepared");
    const edits = { ...NO_EDITS, headings: new Map([[blockKey(0, 1), { text: "Rivers" }]]) };
    const outcome = await addToLibrary({ kind: "prepared", prepared: prepared.prepared, edits });
    expect(outcome).toMatchObject({ outcome: "saved-article" });
    const [saved, , corrections] = vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]!;
    expect(saved).toBe(article);
    expect(corrections!.map((c) => c.kind)).toEqual(["rename-heading"]);
  });

  it("refuses a PDF already in the library as an article, before review", async () => {
    vi.mocked(dexieLibrarySource.has).mockResolvedValue(true);
    expect(await prepareFile(pdfFile(), false)).toMatchObject({
      outcome: "refused",
      existingArticleId: article.id,
    });
  });

  it("saves a book's chapter edits and puts heading edits on their chapter", async () => {
    const prepared = await prepareFile(pdfFile(), true);
    if (prepared.outcome !== "prepared") throw new Error("expected prepared");
    const edits = {
      ...NO_EDITS,
      leftOut: new Set(["open"]),
      headings: new Map([[blockKey(0, 3), { text: "Crossing" }]]),
    };
    await addToLibrary({ kind: "prepared", prepared: prepared.prepared, edits });
    const [book, chapters, , , corrections] = vi.mocked(saveBook).mock.calls[0]!;
    expect(chapters.map((c) => c.provenance.title)).toEqual([
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
    expect(book.chapterChoice).toMatchObject({ kind: "pdf", opening: { leftOut: true } });
    expect([...corrections!.keys()]).toEqual([chapters[0]!.id]);
  });
});
