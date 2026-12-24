// Issue #250 — the browser's storage refuses the save. That is an Error (the
// operation failed), not a Refusal (ingest declined nothing), and nothing is
// half-saved. The stores are real, over fake-indexeddb; only the network and
// the PDF cover renderer are replaced. The refusal is injected at IndexedDB's
// own put, so Dexie's wrapping and rollback are the ones the app ships.
// First: Dexie captures the global indexedDB when it loads.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBObjectStore } from "fake-indexeddb";

vi.mock("../../../src/ingestion/IngestionClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/ingestion/IngestionClient")>()),
  ingestUrl: vi.fn(),
  ingestPdf: vi.fn(),
  ingestEpub: vi.fn(),
}));
vi.mock("../../../src/ingestion/pdfClient", () => ({ renderPdfCover: vi.fn() }));

import {
  IngestionError,
  ingestEpub,
  ingestPdf,
  ingestUrl,
} from "../../../src/ingestion/IngestionClient";
import { renderPdfCover } from "../../../src/ingestion/pdfClient";
import { addToLibrary, prepareFile } from "../../../src/ingestion/addToLibrary";
import type { AddToLibraryInput } from "../../../src/ingestion/addToLibrary";
import { NO_EDITS, blockKey } from "../../../src/ingestion/contents/contentsReviewModel";
import { pdfFingerprint } from "../../../src/persistence/keptFilesStore";
import { db } from "../../../src/persistence/db";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import { evidence, pdfArticle } from "./pdfBookFixture";

const BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
const pdfFile = () => new File([BYTES], "calm.pdf");
const cover = {
  assetId: "img-aaaaaaaaaaaa",
  contentType: "image/webp" as const,
  byteLength: 3,
  bytes: new Uint8Array([1, 2, 3]),
};
const STORAGE_FAILURE = { outcome: "failed", cause: "storage" };

/** Every put into `store` fails the way the browser fails it. */
function refusePutsInto(store: string, error: unknown): void {
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...args: Parameters<typeof put>
  ) {
    if (this.name === store) throw error;
    return put.apply(this, args);
  });
}

async function expectNothingSaved(): Promise<void> {
  const rows = await Promise.all(
    [db.books, db.articles, db.assets, db.corrections, db.keptFiles].map((t) => t.count()),
  );
  expect(rows).toEqual([0, 0, 0, 0, 0]);
}

beforeEach(async () => {
  await Promise.all(
    [db.books, db.articles, db.assets, db.corrections, db.keptFiles].map((t) => t.clear()),
  );
  const hash = await pdfFingerprint(BYTES);
  const base = pdfArticle();
  const article = ArticleSchema.parse({
    ...base,
    provenance: { ...base.provenance, originalHtmlHash: hash },
    ingestionMeta: { ...base.ingestionMeta, originalHtmlHash: hash },
  });
  const read = { article, assets: [], confidence: "high", pdf: evidence() };
  vi.mocked(ingestPdf)
    .mockReset()
    .mockResolvedValue(read as never);
  vi.mocked(ingestUrl)
    .mockReset()
    .mockResolvedValue(read as never);
  const chapter = ArticleSchema.parse({ ...base, id: "book-0123456789ab-c00" });
  vi.mocked(ingestEpub)
    .mockReset()
    .mockResolvedValue({
      book: BookSchema.parse({
        id: "book-0123456789ab",
        title: "A Calm Book",
        language: "en",
        source: "epub-upload",
        originalFileHash: hash,
        addedAt: "2026-12-01T00:00:00.000Z",
        chapterArticleIds: [chapter.id],
        skippedChapterCount: 0,
        coverAssetId: cover.assetId,
      }),
      articles: [chapter],
      assets: [],
      cover,
      skippedCount: 0,
    } as never);
  vi.mocked(renderPdfCover).mockReset().mockResolvedValue(cover);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the browser's storage refuses the save", () => {
  it.each(["UnknownError", "QuotaExceededError"])(
    "a PDF book whose cover can't be stored (%s) fails, leaving nothing behind",
    async (name) => {
      refusePutsInto("assets", new DOMException("refused", name));
      const outcome = await addToLibrary({ kind: "file", file: pdfFile(), asBook: true });
      expect(outcome).toEqual(STORAGE_FAILURE);
      await expectNothingSaved();
    },
  );

  it.each<[string, string, () => AddToLibraryInput]>([
    ["an article", "articles", () => ({ kind: "url", url: "https://example.com/calm" })],
    [
      "a PDF article in printed pages",
      "keptFiles",
      () => ({ kind: "file", file: pdfFile(), printedPages: true }),
    ],
    [
      "a PDF book in printed pages",
      "keptFiles",
      () => ({ kind: "file", file: pdfFile(), asBook: true, printedPages: true }),
    ],
    ["an EPUB book", "assets", () => ({ kind: "file", file: new File([BYTES], "calm.epub") })],
  ])("%s fails the same way", async (_what, store, input) => {
    refusePutsInto(store, new DOMException("refused", "UnknownError"));
    expect(await addToLibrary(input())).toEqual(STORAGE_FAILURE);
    await expectNothingSaved();
  });

  it("a reviewed file fails without leaving its corrections behind", async () => {
    const prepared = await prepareFile(pdfFile(), false);
    if (prepared.outcome !== "prepared") throw new Error("expected prepared");
    const edits = { ...NO_EDITS, headings: new Map([[blockKey(0, 1), { text: "Rivers" }]]) };
    refusePutsInto("corrections", new DOMException("refused", "UnknownError"));
    const outcome = await addToLibrary({ kind: "prepared", prepared: prepared.prepared, edits });
    expect(outcome).toEqual(STORAGE_FAILURE);
    await expectNothingSaved();
  });

  it("the library can't be read for the duplicate check before review", async () => {
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(() => {
      throw new DOMException("refused", "UnknownError");
    });
    expect(await prepareFile(pdfFile(), true)).toEqual(STORAGE_FAILURE);
  });
});

describe("other failures keep their refusal", () => {
  const SERVER_ERROR = { outcome: "refused", reason: "server-error" };

  it("a non-storage exception during the save", async () => {
    refusePutsInto("assets", new TypeError("a bug"));
    const outcome = await addToLibrary({ kind: "file", file: pdfFile(), asBook: true });
    expect(outcome).toEqual(SERVER_ERROR);
    await expectNothingSaved();
  });

  it.each(["NotReadableError", "NotFoundError"])(
    "a picked file the browser can't read (%s)",
    async (name) => {
      const file = pdfFile();
      file.arrayBuffer = () => Promise.reject(new DOMException("gone", name));
      expect(await addToLibrary({ kind: "file", file })).toEqual(SERVER_ERROR);
    },
  );

  it("an ingest refusal", async () => {
    vi.mocked(ingestUrl).mockRejectedValue(new IngestionError("fetch-failed"));
    expect(await addToLibrary({ kind: "url", url: "https://example.com/calm" })).toEqual({
      outcome: "refused",
      reason: "fetch-failed",
    });
  });
});
