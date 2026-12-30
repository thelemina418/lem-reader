// tests/unit/portability/book-overrides-roundtrip.spec.ts
// Issue #220 — a book's reader-owned display overrides (readerTitle /
// readerAuthor / readerPublishedAt) ride the book row through export and
// import, under the article overrides' merge and conflict rules (D17-10 /
// D17-11): new rows carry them; the same book with a different name is an
// article-metadata-override conflict, kept local by default and replaced
// only on take-incoming; a content overwrite keeps the local name unless
// take-incoming. Harness: book-cover-roundtrip.spec.ts's.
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
const loadBooks = () => import("../../../src/persistence/booksStore");
const loadDb = () => import("../../../src/persistence/db");

const BOOK_ID = "epub-0220b00c0001";
const CHAPTER_ID = `${BOOK_ID}-c00`;
const MINE = {
  readerTitle: "My Keeper",
  readerAuthor: "M. Quill and friends",
  readerPublishedAt: "2001-05-04T12:00:00.000Z",
};

function book(overrides: Partial<Book> = {}): Book {
  return BookSchema.parse({
    id: BOOK_ID,
    title: "The Lighthouse Keeper",
    authors: ["Mara Quill", "Ian Ross"],
    language: "en",
    chapterArticleIds: [CHAPTER_ID],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:" + "d".repeat(64),
    publishedDate: "1999",
    addedAt: "2026-12-01T00:00:00.000Z",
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
  "bookmark-id": "skip",
  location: "skip",
};

async function exportBundle(): Promise<Uint8Array> {
  const { buildBundle } = await loadService();
  return (await buildBundle()).bytes;
}

async function importBundle(
  bytes: Uint8Array,
  overrides: Overrides = ALL_SKIP,
  takeIncoming: string[] = [],
) {
  const { validateBundle, applyImport } = await loadService();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const result = await validateBundle(new File([new Uint8Array(bytes)], "x.zip"));
  if (!result.ok) throw new Error(`bundle refused: ${JSON.stringify(result)}`);
  const preview = await detectImportPreview(result.bundle, result.assets);
  const plan = await resolveImportPlan(
    result.bundle,
    preview,
    overrides,
    false,
    { metadataTakeIncoming: new Set(takeIncoming) },
    result.assets,
  );
  await applyImport(plan);
  return { preview, plan };
}

async function storedBook(): Promise<Book> {
  const { getBook } = await loadBooks();
  const row = await getBook(BOOK_ID);
  if (row === null) throw new Error("book missing");
  return row;
}

const overrideKeys = (b: Book) => ({
  readerTitle: b.readerTitle,
  readerAuthor: b.readerAuthor,
  readerPublishedAt: b.readerPublishedAt,
});

describe("book reader-owned details through export/import (issue #220)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("an export then import round trip keeps the overrides and the ingested fields", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book(MINE), [chapter()]);
    const bytes = await exportBundle();
    await wipeDatabase();
    await importBundle(bytes);
    const restored = await storedBook();
    expect(restored).toMatchObject(MINE);
    expect(restored.title).toBe("The Lighthouse Keeper");
    expect(restored.authors).toEqual(["Mara Quill", "Ian Ross"]);
    expect(restored.publishedDate).toBe("1999");
  });

  it("an older book without overrides round-trips with none", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book(), [chapter()]);
    const bytes = await exportBundle();
    await wipeDatabase();
    await importBundle(bytes);
    const restored = await storedBook();
    expect("readerTitle" in restored).toBe(false);
    expect("readerAuthor" in restored).toBe(false);
    expect("readerPublishedAt" in restored).toBe(false);
    expect(restored.title).toBe("The Lighthouse Keeper");
  });

  it("the same book under a different name is a metadata conflict, kept local by default", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book({ readerTitle: "Their Keeper" }), [chapter()]);
    const bytes = await exportBundle();
    await wipeDatabase();
    await saveBook(book(MINE), [chapter()]);

    const { preview } = await importBundle(bytes);
    const conflict = preview.conflicts.find((c) => c.kind === "article-metadata-override");
    expect(conflict?.count).toBe(1);
    expect(preview.metadataConflicts).toContainEqual(
      expect.objectContaining({
        id: BOOK_ID,
        localName: "My Keeper",
        incomingName: "Their Keeper",
      }),
    );
    expect(overrideKeys(await storedBook())).toEqual(MINE);
  });

  it("take-incoming replaces the local overrides with the incoming ones (absent → removed)", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book({ readerTitle: "Their Keeper" }), [chapter()]);
    const bytes = await exportBundle();
    await wipeDatabase();
    await saveBook(book(MINE), [chapter()]);

    await importBundle(bytes, ALL_SKIP, [BOOK_ID]);
    const after = await storedBook();
    expect(overrideKeys(after)).toEqual({
      readerTitle: "Their Keeper",
      readerAuthor: undefined,
      readerPublishedAt: undefined,
    });
    expect("readerAuthor" in after).toBe(false);
  });

  // A reader-chosen cover follows the same override rule: a different one
  // is a metadata conflict (named as a different cover — the names may
  // match), kept local by default; take-incoming adopts the incoming
  // picture and lets this device's go.
  it("a different reader-chosen cover is a metadata conflict; take-incoming adopts the picture", async () => {
    const { saveBook } = await loadBooks();
    const { db } = await loadDb();
    const putPicture = (assetId: string, fill: number) =>
      db.assets.put({
        articleId: BOOK_ID,
        assetId,
        contentType: "image/webp",
        byteLength: 4,
        data: new Blob([new Uint8Array([fill, fill, fill, fill])], { type: "image/webp" }),
        createdAt: "2026-12-01T00:00:00.000Z",
      });
    await saveBook(book({ readerCoverAssetId: "img-7e1270000001" }), [chapter()]);
    await putPicture("img-7e1270000001", 1);
    const bytes = await exportBundle();
    await wipeDatabase();
    await saveBook(book({ readerCoverAssetId: "img-a10ca1000002" }), [chapter()]);
    await putPicture("img-a10ca1000002", 2);

    const kept = await importBundle(bytes);
    expect(kept.preview.metadataConflicts).toContainEqual(
      expect.objectContaining({ id: BOOK_ID, coverDiffers: true }),
    );
    expect((await storedBook()).readerCoverAssetId).toBe("img-a10ca1000002");
    expect(await db.assets.get([BOOK_ID, "img-a10ca1000002"])).toBeDefined();

    await importBundle(bytes, ALL_SKIP, [BOOK_ID]);
    expect((await storedBook()).readerCoverAssetId).toBe("img-7e1270000001");
    expect(await db.assets.get([BOOK_ID, "img-7e1270000001"])).toBeDefined();
    expect(await db.assets.get([BOOK_ID, "img-a10ca1000002"])).toBeUndefined();
  });

  it("an identical book with identical overrides is a calm no-op", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book(MINE), [chapter()]);
    const bytes = await exportBundle();
    const { preview, plan } = await importBundle(bytes);
    expect(preview.conflicts.find((c) => c.kind === "article-metadata-override")).toBeUndefined();
    expect(plan.booksToWrite).toEqual([]);
  });

  it("a book content overwrite keeps the local name (merge-on-win) unless take-incoming", async () => {
    const { saveBook } = await loadBooks();
    await saveBook(book({ readerTitle: "Their Keeper" }), [chapter()]);
    const bytes = await exportBundle();
    await wipeDatabase();
    const otherFile = { originalFileHash: "sha256:" + "f".repeat(64) };
    await saveBook(book({ ...MINE, ...otherFile }), [chapter()]);

    await importBundle(bytes, { ...ALL_SKIP, book: "overwrite" });
    let after = await storedBook();
    expect(after.originalFileHash).toBe("sha256:" + "d".repeat(64)); // content replaced
    expect(overrideKeys(after)).toEqual(MINE); // the reader's name survives

    await wipeDatabase();
    await saveBook(book({ ...MINE, ...otherFile }), [chapter()]);
    await importBundle(bytes, {
      ...ALL_SKIP,
      book: "overwrite",
      "article-metadata-override": "overwrite",
    });
    after = await storedBook();
    expect(after.readerTitle).toBe("Their Keeper");
    expect("readerAuthor" in after).toBe(false);
  });
});
