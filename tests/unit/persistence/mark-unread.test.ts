// tests/unit/persistence/mark-unread.test.ts
// Issue #259 (CONTEXT.md "Mark unread") — the markUnread seam truths:
//
//   - An article's saved place goes back to the opening on every revision
//     (rows rewritten at offset 0 with a fresh savedAt, never deleted); its
//     completion row is unfinished and stamped markedUnreadAt; a finished
//     chapter of it (a list's work-chapter row) goes back to unfinished;
//     annotations are untouched.
//   - A book resets every chapter, stamps every chapter's article row, sets
//     the book unfinished, and its resume pointer lands on the first chapter.
//   - recordCompletion carries the stamp forward (a later finished/unfinished
//     never revives the given-up Time read).
//   - loadArticleTimeReadSeconds (the reader's in-progress watch) counts only
//     visits begun at or after the stamp.
//
// Harness: completions-store.test.ts (fake-indexeddb, wipeDatabase, lazy
// module imports).
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle } from "../../../src/content/schema";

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

async function load() {
  const { db } = await import("../../../src/persistence/db");
  const markUnread = await import("../../../src/persistence/markUnread");
  const completions = await import("../../../src/persistence/completionsStore");
  const sessions = await import("../../../src/persistence/readingSessionsStore");
  const { resolveResumeChapterId } = await import("../../../src/ingestion/library/bookProgress");
  const { latestLocationByArticle } = await import("../../../src/reader/readingPosition");
  return {
    db,
    ...markUnread,
    ...completions,
    ...sessions,
    resolveResumeChapterId,
    latestLocationByArticle,
  };
}

const NOW = new Date("2026-11-01T12:00:00.000Z");

const location = (articleId: string, graphemeOffset: number, revision = 1) => ({
  schemaVersion: 1 as const,
  articleId,
  revision,
  graphemeOffset,
  savedAt: "2026-10-20T00:00:00.000Z",
});

function chapter(id: string): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title: id,
      retrievedAt: "2026-10-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "1".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Chapter text.", marks: [] }] }],
    footnotes: [],
  });
}

const book: Book = BookSchema.parse({
  id: "epub-book000222",
  title: "Three Chapters",
  authors: ["Ada Author"],
  language: "en",
  chapterArticleIds: ["ch-a", "ch-b", "ch-c"],
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: "sha256:" + "2".repeat(64),
  addedAt: "2026-10-01T00:00:00.000Z",
});

describe("markUnread (issue #259)", () => {
  beforeEach(wipeDatabase);

  it("an article: every revision's place back to the opening, the row unfinished and stamped, annotations untouched", async () => {
    const { db, markArticleUnread, recordCompletion, getCompletion } = await load();
    await db.location.bulkPut([location("story", 40, 1), location("story", 12, 2)]);
    await db.location.put(location("other", 7));
    await db.highlights.put({ id: "h1", articleId: "story" } as never);
    await recordCompletion({ kind: "article", articleId: "story" }, true, "reader");
    await recordCompletion(
      { kind: "work-chapter", articleId: "story", destinationId: "ch-0.b" },
      true,
      "reading",
    );

    await markArticleUnread("story", NOW);

    const places = await db.location.filter((l) => l.articleId === "story").toArray();
    expect(places).toHaveLength(2);
    for (const place of places) {
      expect(place.graphemeOffset).toBe(0);
      expect(place.savedAt).toBe(NOW.toISOString());
    }
    expect((await db.location.get(["other", 1]))?.graphemeOffset).toBe(7);
    const record = await getCompletion({ kind: "article", articleId: "story" });
    expect(record).toMatchObject({
      finished: false,
      source: "reader",
      markedUnreadAt: NOW.toISOString(),
    });
    // Newer than the reset place: the newest signal for the target.
    expect(record!.updatedAt > NOW.toISOString()).toBe(true);
    const chapterRow = await getCompletion({
      kind: "work-chapter",
      articleId: "story",
      destinationId: "ch-0.b",
    });
    expect(chapterRow?.finished).toBe(false);
    expect(await db.highlights.count()).toBe(1);
  });

  it("a book: every chapter back to its opening, every chapter stamped, the book unfinished, resume at chapter one", async () => {
    const {
      db,
      markBookUnread,
      getCompletion,
      recordCompletion,
      resolveResumeChapterId,
      latestLocationByArticle,
    } = await load();
    // Chapter c was read last; chapter a has no saved place at all.
    await db.location.bulkPut([
      location("ch-b", 30),
      { ...location("ch-c", 50), savedAt: "2026-10-25T00:00:00.000Z" },
    ]);
    await recordCompletion({ kind: "book", bookId: book.id }, true, "reader");
    await recordCompletion({ kind: "article", articleId: "ch-b" }, true, "reading");

    await markBookUnread(book, chapter("ch-a"), NOW);

    const places = await db.location.toArray();
    expect(places.map((p) => p.articleId).sort()).toEqual(["ch-a", "ch-b", "ch-c"]);
    expect(places.every((p) => p.graphemeOffset === 0)).toBe(true);
    expect(resolveResumeChapterId(book, latestLocationByArticle(places))).toBe("ch-a");
    expect((await getCompletion({ kind: "book", bookId: book.id }))?.finished).toBe(false);
    for (const articleId of book.chapterArticleIds) {
      expect(await getCompletion({ kind: "article", articleId })).toMatchObject({
        finished: false,
        markedUnreadAt: NOW.toISOString(),
      });
    }
  });

  it("recordCompletion carries the stamp forward through later corrections", async () => {
    const { markArticleUnread, recordCompletion, getCompletion } = await load();
    await markArticleUnread("story", NOW);
    await recordCompletion({ kind: "article", articleId: "story" }, true, "reader");
    await recordCompletion({ kind: "article", articleId: "story" }, false, "reader");
    expect((await getCompletion({ kind: "article", articleId: "story" }))?.markedUnreadAt).toBe(
      NOW.toISOString(),
    );
  });

  it("loadArticleTimeReadSeconds counts only visits begun at or after the stamp", async () => {
    const { markArticleUnread, putReadingSession, loadArticleTimeReadSeconds } = await load();
    const visit = (id: string, startedAt: string, activeSeconds: number) => ({
      schemaVersion: 1 as const,
      id,
      articleId: "story",
      startedAt,
      endedAt: startedAt,
      startOffset: 0,
      endOffset: 0,
      activeSeconds,
    });
    await putReadingSession(visit("old", "2026-10-30T00:00:00.000Z", 500));
    expect(await loadArticleTimeReadSeconds("story", "current")).toBe(500);
    await markArticleUnread("story", NOW);
    await putReadingSession(visit("new", "2026-11-02T00:00:00.000Z", 12));
    expect(await loadArticleTimeReadSeconds("story", "current")).toBe(12);
  });
});
