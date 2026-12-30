// tests/unit/persistence/bookmarks-migration.spec.ts
// The Dexie v16 → v17 additive upgrade preserves every existing row; the new
// `bookmarks` store starts empty and is immediately usable. NO .upgrade()
// callback — the v17 block only adds a store.
//
// Own spec FILE (the completions v11→v12 precedent): the legacy instance must
// open the same database name at a LOWER version than the app singleton.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

async function wipeDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

describe("Dexie v16 → v17 additive upgrade", () => {
  beforeEach(wipeDatabase);

  it("keeps every legacy row; bookmarks starts empty and works", async () => {
    const { db } = await import("../../../src/persistence/db");
    db.close();

    // A v16-shaped database: the exact store strings of db.ts history.
    const legacy = new Dexie("lem-reader");
    legacy.version(16).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
      assets: "[articleId+assetId], articleId",
      readingSessions: "id, articleId, startedAt",
      subscriptions: "id, feedUrl",
      noteDrafts: "highlightId",
      articleNotes: "id, articleId",
      articleNoteDrafts: "id, articleId",
      collections: "id, updatedAt",
      completions: "targetKey",
      collectionActiveEntries: "collectionId",
      pdfRepairs: "articleId",
      corrections: "articleId",
      keptFiles: "ownerId",
    });
    await legacy.open();
    await legacy.table("location").put({
      schemaVersion: 1,
      articleId: "legacy-v16-article",
      revision: 1,
      graphemeOffset: 7,
      savedAt: "2026-10-01T00:00:00.000Z",
    });
    await legacy.table("pdfRepairs").put({ articleId: "legacy-v16-article", value: { kept: 1 } });
    await legacy.table("corrections").put({ articleId: "legacy-v16-article", corrections: [] });
    await legacy.close();

    const { db: upgraded } = await import("../../../src/persistence/db");
    await upgraded.open();
    expect(upgraded.verno).toBeGreaterThanOrEqual(17);
    expect((await upgraded.location.get(["legacy-v16-article", 1]))?.graphemeOffset).toBe(7);
    expect((await upgraded.pdfRepairs.get("legacy-v16-article"))?.value).toEqual({ kept: 1 });
    expect(await upgraded.corrections.count()).toBe(1);
    expect(await upgraded.bookmarks.count()).toBe(0);
    const { loadBookmarks, saveBookmark } = await import("../../../src/persistence/bookmarksStore");
    await saveBookmark({
      schemaVersion: 1,
      id: "b1",
      articleId: "legacy-v16-article",
      revision: 1,
      position: { start: 0, end: 5 },
      quote: { prefix: "", exact: "Words", suffix: "" },
      note: "",
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    });
    expect((await loadBookmarks("legacy-v16-article")).map((b) => b.id)).toEqual(["b1"]);
    await upgraded.delete();
  });
});
