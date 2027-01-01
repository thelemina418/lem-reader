// tests/unit/persistence/bookmarks-cascade.test.ts
// A reading's bookmarks go with it, and only its own.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { BookmarkRecord } from "../../../src/content/schema";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

const bookmark = (id: string, articleId: string): BookmarkRecord => ({
  schemaVersion: 1,
  id,
  articleId,
  revision: 1,
  position: { start: 0, end: 5 },
  quote: { prefix: "", exact: "Words", suffix: "" },
  note: "",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});
const reading = (id: string, bookId?: string) =>
  ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title: id,
      retrievedAt: "2026-10-01T00:00:00.000Z",
      originalHtmlHash: `sha256:${id}`,
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Words", marks: [] }] }],
    footnotes: [],
    ...(bookId !== undefined
      ? {
          ingestionMeta: {
            source: "epub-chapter",
            bookId,
            originalHtmlHash: `sha256:${id}`,
            extractionConfidence: "high",
          },
        }
      : {}),
  });

describe("deleting a reading", () => {
  beforeEach(async () => {
    const { db } = await import("../../../src/persistence/db");
    await db.open();
    await Promise.all(db.tables.map((table) => table.clear()));
    await db.bookmarks.bulkPut([bookmark("mine", "gone"), bookmark("other", "kept")]);
  });

  it("an article takes its bookmarks", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    await db.articles.put(reading("gone"));
    await dexieLibrarySource.remove("gone");
    expect((await db.bookmarks.toArray()).map((b) => b.id)).toEqual(["other"]);
  });

  it("a book takes its chapters' bookmarks", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { removeBook } = await import("../../../src/persistence/booksStore");
    await db.books.put(
      BookSchema.parse({
        id: "book-1",
        title: "A book",
        authors: ["Someone"],
        language: "en",
        originalFileHash: "sha256:book",
        chapterArticleIds: ["gone"],
        addedAt: "2026-10-01T00:00:00.000Z",
        source: "epub-upload",
      }),
    );
    await db.articles.put({ ...reading("gone", "book-1"), bookId: "book-1" } as never);
    await removeBook("book-1");
    expect((await db.bookmarks.toArray()).map((b) => b.id)).toEqual(["other"]);
  });
});
