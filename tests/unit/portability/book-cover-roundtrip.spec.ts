// tests/unit/portability/book-cover-roundtrip.spec.ts
// Issue #207 (CONTEXT.md "Cover") — a book's cover is an asset owned by the
// BOOK: saved with the book in one transaction, removed with it, and
// carried by export/import beside the book row (ADR 0018 — the library
// travels whole). Harness: bundle-v4.spec.ts's (fake-indexeddb via
// Dexie.dependencies, Node Blob, lazy module imports).
import { beforeEach, describe, expect, it } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle } from "../../../src/content/schema";
import type { Overrides } from "../../../src/portability/conflicts";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;
(globalThis as { Blob?: unknown }).Blob = NodeBlob;

async function wipeDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const idb = (globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB;
    if (!idb) return resolve();
    const req = idb.deleteDatabase("lem-reader");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

const loadService = () => import("../../../src/portability/ExportImportService");
const loadConflicts = () => import("../../../src/portability/conflicts");
const loadDb = () => import("../../../src/persistence/db");
const loadBooks = () => import("../../../src/persistence/booksStore");

const BOOK_ID = "epub-c0ffee000207";
const CHAPTER_ID = `${BOOK_ID}-c00`;
const COVER_ID = "img-0207c0ffee01";
const COVER_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const COVER = {
  assetId: COVER_ID,
  contentType: "image/png" as const,
  byteLength: COVER_BYTES.byteLength,
  bytes: COVER_BYTES,
};

function book(overrides: Partial<Book> = {}): Book {
  return BookSchema.parse({
    id: BOOK_ID,
    title: "The Lighthouse Keeper",
    authors: ["Mara Quill"],
    language: "en",
    chapterArticleIds: [CHAPTER_ID],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:" + "d".repeat(64),
    addedAt: "2026-12-01T00:00:00.000Z",
    coverAssetId: COVER_ID,
    ...overrides,
  });
}

function chapter(): CanonicalArticle {
  return ArticleSchema.parse({
    id: CHAPTER_ID,
    revision: 1,
    lang: "en",
    provenance: {
      title: "Chapter 1. The Lamp Room",
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "e".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "The lamp turned.", marks: [] }] }],
    footnotes: [],
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: "sha256:" + "e".repeat(64),
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId: BOOK_ID,
      chapterIndex: 0,
    },
  });
}

const ALL_SKIP: Overrides = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  location: "skip",
};

async function exportBundle(): Promise<Uint8Array> {
  const { buildBundle } = await loadService();
  return (await buildBundle()).bytes;
}

async function importBundle(bytes: Uint8Array) {
  const { validateBundle, applyImport } = await loadService();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const result = await validateBundle(new File([new Uint8Array(bytes)], "x.zip"));
  if (!result.ok) throw new Error(`bundle refused: ${JSON.stringify(result)}`);
  const preview = await detectImportPreview(result.bundle, result.assets);
  const plan = await resolveImportPlan(
    result.bundle,
    preview,
    ALL_SKIP,
    false,
    undefined,
    result.assets,
  );
  await applyImport(plan);
  return plan;
}

describe("book covers (issue #207)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("saveBook stores the cover as an asset of the book; removeBook removes it", async () => {
    const { saveBook, removeBook, getBook } = await loadBooks();
    const { db } = await loadDb();
    await saveBook(book(), [chapter()], [], COVER);
    expect((await getBook(BOOK_ID))?.coverAssetId).toBe(COVER_ID);
    const row = await db.assets.get([BOOK_ID, COVER_ID]);
    expect(row?.contentType).toBe("image/png");
    expect(new Uint8Array(await row!.data.arrayBuffer())).toEqual(COVER_BYTES);

    await removeBook(BOOK_ID);
    expect(await db.assets.where("articleId").equals(BOOK_ID).count()).toBe(0);
  });

  it("export then import round-trips the cover byte-identical", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book(), [chapter()], [], COVER);
    const bytes = await exportBundle();
    await wipeDatabase();
    await importBundle(bytes);

    const { db } = await loadDb();
    const restored = await db.books.get(BOOK_ID);
    expect(restored?.coverAssetId).toBe(COVER_ID);
    const row = await db.assets.get([BOOK_ID, COVER_ID]);
    expect(row).toBeDefined();
    expect(new Uint8Array(await row!.data.arrayBuffer())).toEqual(COVER_BYTES);
  });

  it("the same book without a cover here adopts the incoming cover, keeping local fields", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book(), [chapter()], [], COVER);
    const bytes = await exportBundle();
    await wipeDatabase();
    const { coverAssetId: _omit, ...uncovered } = book({ tags: ["sea"] });
    await saveBook(uncovered, [chapter()]);

    await importBundle(bytes);
    const { db } = await loadDb();
    const merged = await db.books.get(BOOK_ID);
    expect(merged?.coverAssetId).toBe(COVER_ID);
    expect(merged?.tags).toEqual(["sea"]);
    expect(await db.assets.get([BOOK_ID, COVER_ID])).toBeDefined();
  });
});
