// tests/unit/portability/book-unplaced-outline-roundtrip.spec.ts
// Issue #225 — a PDF book's unplaced outline entries (ingest evidence on the
// Book row) ride the book row through export and import onto a fresh
// library unchanged, and a book row without them stays without them.
// Harness: book-overrides-roundtrip.spec.ts's.
import { beforeEach, describe, expect, it } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import type { Book } from "../../../src/content/schema";
import type { Overrides } from "../../../src/portability/conflicts";
import { OPENING_PAGES_TITLE, splitPdfBook } from "../../../src/ingestion/contents/pdfBook";
import { evidence, pdfArticle } from "../ingestion/pdfBookFixture";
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

const UNPLACED = [
  { title: "Plates", depth: 0 },
  { title: "Plate 3: the ford at dusk", depth: 1 },
];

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

function pdfBook(unplaced?: typeof UNPLACED) {
  return splitPdfBook({
    article: pdfArticle(undefined, unplaced ? { unplacedOutlineEntries: unplaced } : {}),
    evidence: evidence(),
    plan: {
      level: 1,
      opening: { title: OPENING_PAGES_TITLE },
      starts: [{ blockIndex: 6, title: "The Sea", titleBlock: true }],
    },
    addedAt: "2026-12-02T00:00:00.000Z",
  });
}

async function roundTrip(split: ReturnType<typeof pdfBook>): Promise<Book> {
  const { saveBook, getBook } = await loadBooks();
  await saveBook(split.book, split.articles);
  const { buildBundle, validateBundle, applyImport } = await loadService();
  const bytes = (await buildBundle()).bytes;
  await wipeDatabase();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const result = await validateBundle(new File([new Uint8Array(bytes)], "x.zip"));
  if (!result.ok) throw new Error(`bundle refused: ${JSON.stringify(result)}`);
  const preview = await detectImportPreview(result.bundle, result.assets);
  const plan = await resolveImportPlan(
    result.bundle,
    preview,
    ALL_SKIP,
    false,
    { metadataTakeIncoming: new Set() },
    result.assets,
  );
  await applyImport(plan);
  const row = await getBook(split.book.id);
  if (row === null) throw new Error("book missing");
  return row;
}

describe("a PDF book's unplaced outline entries through export/import (issue #225)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("keeps the entries on the book row, unchanged and in outline order", async () => {
    const restored = await roundTrip(pdfBook(UNPLACED));
    expect(restored.unplacedOutlineEntries).toEqual(UNPLACED);
  });

  it("a book row without them stays without them", async () => {
    const restored = await roundTrip(pdfBook());
    expect(Object.keys(restored)).not.toContain("unplacedOutlineEntries");
    expect(restored.source).toBe("pdf-upload");
  });
});
