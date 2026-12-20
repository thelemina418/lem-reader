// tests/unit/library/library-snapshot.test.ts
// Issue #3 — the LibrarySnapshot module truths. ONE load returns a
// consistent snapshot (standalone articles, chapters by book, the
// latest-location fold, the grapheme-total fold, tags) and ONE call
// invalidates it after writes. This suite pins the folds at the module
// seam — including the savedAt-tie discipline — over the real store
// reads (fake-indexeddb), so the LibraryView/strip/BookRow consumers
// cannot drift from what the stores actually return.
//
// Issue #8 — the snapshot also carries EVERY persisted highlight + note
// (the review view's join input and the highlights export's payload), so
// those consumers cannot drift either.
//
// Harness mirrors tests/unit/library/library-source.test.ts:
// fake-indexeddb via Dexie.dependencies at module top-level,
// wipeDatabase beforeEach, lazy module imports after the install.
import { beforeEach, describe, expect, it } from "vitest";
import {
  ArticleSchema,
  BookSchema,
  HighlightRecordSchema,
  LocationRecordSchema,
  NoteRecordSchema,
  ReadingSessionRecordSchema,
} from "../../../src/content/schema";
import type {
  Book,
  CanonicalArticle,
  HighlightRecord,
  LocationRecord,
  NoteRecord,
  ReadingSessionRecord,
} from "../../../src/content/schema";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

// Dexie 4 captures `indexedDB` + `IDBKeyRange` on `Dexie.dependencies` at
// dexie-module-load time. Install BOTH onto `Dexie.dependencies` (the
// Dexie-internal read path) AND `globalThis` (the direct-read path Dexie
// uses for deleteDatabase) — the documented Dexie + Node test pattern.
Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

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

// Lazy imports — the modules under test are imported AFTER the
// fake-indexeddb install so their module bodies see the populated
// Dexie.dependencies.
async function loadSnapshot() {
  return await import("../../../src/ingestion/library/librarySnapshot");
}
async function loadLibrarySource() {
  return await import("../../../src/ingestion/LibrarySource");
}
async function loadBooksStore() {
  return await import("../../../src/persistence/booksStore");
}
async function loadLocationStore() {
  return await import("../../../src/persistence/locationStore");
}
async function loadDb() {
  return await import("../../../src/persistence/db");
}
async function loadNormalizeText() {
  return await import("../../../src/content/normalizeText");
}
async function loadReadingPosition() {
  return await import("../../../src/reader/readingPosition");
}

// ── Sample builders (schema-validated at construction) ──────────────────────

type ArticleInput = Parameters<typeof ArticleSchema.parse>[0];

function sampleArticle(overrides: Partial<ArticleInput> = {}): CanonicalArticle {
  return ArticleSchema.parse({
    id: "snapshot-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/article",
      title: "Sample Article",
      author: "An Author",
      retrievedAt: "2026-09-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "0".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Body text.", marks: [] }] }],
    footnotes: [],
    ingestionMeta: {
      source: "url",
      origin: "url",
      sourceUrl: "https://example.com/article",
      originalHtmlHash: "sha256:" + "0".repeat(64),
      fetchedAt: "2026-09-01T00:00:00.000Z",
      extractionConfidence: "high",
      extractionWarnings: [],
    },
    ...overrides,
  });
}

function sampleChapter(
  id: string,
  bookId: string,
  overrides: Partial<ArticleInput> = {},
): CanonicalArticle {
  return sampleArticle({
    id,
    provenance: {
      sourceUrl: undefined,
      title: id,
      retrievedAt: "2026-09-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "c".repeat(64),
    },
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: "sha256:" + "c".repeat(64),
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId,
      chapterIndex: 0,
    },
    ...overrides,
  });
}

type BookInput = Parameters<typeof BookSchema.parse>[0];

function sampleBook(overrides: Partial<BookInput> = {}) {
  return BookSchema.parse({
    id: "epub-abc123def456",
    title: "A Sample Book",
    authors: ["An Author"],
    language: "en",
    chapterArticleIds: ["epub-abc123def456-c00", "epub-abc123def456-c01"],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:" + "b".repeat(64),
    addedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  });
}

function sampleLocation(
  articleId: string,
  revision: number,
  graphemeOffset: number,
  savedAt: string,
): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId,
    revision,
    graphemeOffset,
    savedAt,
  });
}

function sampleHighlight(articleId: string, id = "hl-1"): HighlightRecord {
  return HighlightRecordSchema.parse({
    schemaVersion: 1,
    id,
    articleId,
    revision: 1,
    position: { start: 0, end: 4 },
    quote: { prefix: "", exact: "Body", suffix: " text." },
    createdAt: "2026-09-10T00:00:00.000Z",
  });
}

function sampleNote(highlightId: string, text = "A note."): NoteRecord {
  return NoteRecordSchema.parse({
    schemaVersion: 1,
    id: `note-${highlightId}`,
    highlightId,
    text,
    updatedAt: "2026-09-10T01:00:00.000Z",
  });
}

function sampleSession(id: string, articleId: string): ReadingSessionRecord {
  return ReadingSessionRecordSchema.parse({
    schemaVersion: 1,
    id,
    articleId,
    startedAt: "2026-09-15T10:00:00.000Z",
    endedAt: "2026-09-15T10:05:00.000Z",
    startOffset: 0,
    endOffset: 120,
    activeSeconds: 90,
  });
}

/** Seed one standalone article + one book with two chapters. */
async function seedStandaloneAndBook(): Promise<string> {
  const { dexieLibrarySource } = await loadLibrarySource();
  const { saveBook } = await loadBooksStore();
  const standaloneId = "snapshot-standalone";
  await dexieLibrarySource.save(sampleArticle({ id: standaloneId }));
  const book = sampleBook();
  await saveBook(book, [
    sampleChapter("epub-abc123def456-c00", book.id),
    sampleChapter("epub-abc123def456-c01", book.id, {
      ingestionMeta: {
        source: "epub-chapter",
        origin: "upload",
        originalHtmlHash: "sha256:" + "c".repeat(64),
        extractionConfidence: "high",
        extractionWarnings: [],
        bookId: book.id,
        chapterIndex: 1,
      },
    }),
  ]);
  return standaloneId;
}

describe("loadLibrarySnapshot — partition (Issue #3)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("partitions standalone articles from book chapters (chapters never standalone)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { loadLibrarySnapshot } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.standaloneArticles.map((a) => a.id)).toContain(standaloneId);
    for (const article of snapshot.standaloneArticles) {
      expect(article.ingestionMeta?.bookId).toBeUndefined();
    }
    const chapters = snapshot.chaptersByBook.get("epub-abc123def456");
    expect(chapters?.map((c) => c.id)).toEqual(["epub-abc123def456-c00", "epub-abc123def456-c01"]);
    expect(snapshot.books.map((b) => b.id)).toEqual(["epub-abc123def456"]);
    // Every chapter member appears in exactly one partition arm.
    expect(snapshot.articles.length).toBe(
      snapshot.standaloneArticles.length + [...snapshot.chaptersByBook.values()].flat().length,
    );
  });
});

describe("loadLibrarySnapshot — latest-location fold (Issue #3)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("folds the max-savedAt row per article and agrees with latestLocationByArticle", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { latestLocationByArticle } = await loadReadingPosition();
    const { loadLibrarySnapshot } = await loadSnapshot();

    const article = sampleArticle({ id: "located-article" });
    await dexieLibrarySource.save(article);
    // Two rows for one article — the [articleId+revision] compound key means
    // a cross-revision read carries several rows (the D-06 key contract).
    await saveLocation(sampleLocation(article.id, 1, 10, "2026-09-10T00:00:00.000Z"));
    await saveLocation(sampleLocation(article.id, 2, 20, "2026-09-11T00:00:00.000Z"));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.latestLocationByArticleId.get(article.id)?.graphemeOffset).toBe(20);
    // Structural agreement with the ONE fold (readingPosition) over the same
    // rows — the module CALLS it; this pins that the indirection holds.
    expect(snapshot.latestLocationByArticleId.get(article.id)).toEqual(
      latestLocationByArticle(snapshot.locations).get(article.id),
    );
    // The raw rows stay available for BookRow/bookProgress derivations.
    expect(snapshot.locations).toHaveLength(2);
  });

  it("on a savedAt TIE the first row in iteration order wins (strict > keeps the incumbent)", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { loadLibrarySnapshot } = await loadSnapshot();

    const article = sampleArticle({ id: "tied-article" });
    await dexieLibrarySource.save(article);
    // Same savedAt, two revisions (the [articleId+revision] compound key
    // orders rows articleId-then-revision, so revision 1 iterates first).
    await saveLocation(sampleLocation(article.id, 1, 11, "2026-09-10T00:00:00.000Z"));
    await saveLocation(sampleLocation(article.id, 2, 22, "2026-09-10T00:00:00.000Z"));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.latestLocationByArticleId.get(article.id)?.revision).toBe(1);
    expect(snapshot.latestLocationByArticleId.get(article.id)?.graphemeOffset).toBe(11);
  });
});

describe("loadLibrarySnapshot — grapheme-total fold (Issue #3)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("computes one total per article, agreeing with graphemeClusters(normalizeText(article))", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { graphemeClusters, normalizeText } = await loadNormalizeText();
    const { loadLibrarySnapshot } = await loadSnapshot();

    await dexieLibrarySource.save(
      sampleArticle({
        id: "counted-article",
        blocks: [
          {
            kind: "paragraph",
            content: [{ text: "Family: 👨‍👩‍👧‍👦 ends here.", marks: [] }],
          },
        ],
      }),
    );

    const snapshot = await loadLibrarySnapshot();
    const article = snapshot.articles.find((a) => a.id === "counted-article");
    expect(article).toBeDefined();
    const expected = graphemeClusters(normalizeText(article!), article!.lang).length;
    // The ZWJ family emoji is ONE grapheme — pins grapheme (not code-unit)
    // counting behind the module.
    expect(snapshot.totalsByArticleId.get("counted-article")).toBe(expected);
    expect(expected).toBeGreaterThan(0);
  });

  // Issue #58 — notes are not reading: the ONE total fold (library rows'
  // estimate, book totals, progress, completion) counts the main text only.
  it("leaves the notes out of an article's total", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { loadLibrarySnapshot } = await loadSnapshot();

    await dexieLibrarySource.save(
      sampleArticle({
        id: "noted-article",
        blocks: [{ kind: "paragraph", content: [{ text: "Main text.", marks: [] }] }],
        footnotes: [{ id: "fn-1", content: [{ text: "A much longer note body.", marks: [] }] }],
      }),
    );

    const snapshot = await loadLibrarySnapshot();
    // "Main text." is ten graphemes; the note adds nothing.
    expect(snapshot.totalsByArticleId.get("noted-article")).toBe(10);
  });
});

// Spec #66 — before #66 the end-of-article pin of a footnoted article was the
// END OF ITS NOTES (graphemeLength). Such a saved row is the legacy end pin:
// the latest-location fold reads it as the modern end pin (the main-text
// end), so an article a reader finished before upgrading stays finished in
// the library, its book's progress, and every collection derivation.
describe("loadLibrarySnapshot — legacy end pin (spec #66)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  const notedBlocks = [
    { kind: "paragraph" as const, content: [{ text: "Main text.", marks: [] }] },
  ];
  const notedFootnotes = [
    { id: "fn-1", content: [{ text: "A much longer note body.", marks: [] }] },
  ];

  it("reads a saved notes-end offset as the main-text end pin (finished)", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { graphemeLength } = await loadNormalizeText();
    const { loadLibrarySnapshot } = await loadSnapshot();
    const { articleReadingState } = await import("../../../src/ingestion/library/readingState");

    const article = sampleArticle({
      id: "legacy-finished",
      blocks: notedBlocks,
      footnotes: notedFootnotes,
    });
    await dexieLibrarySource.save(article);
    const legacyPin = graphemeLength(article);
    expect(legacyPin).toBeGreaterThan(10);
    await saveLocation(sampleLocation(article.id, 1, legacyPin, "2026-05-01T00:00:00.000Z"));

    const snapshot = await loadLibrarySnapshot();
    const latest = snapshot.latestLocationByArticleId.get(article.id);
    expect(latest?.graphemeOffset).toBe(10);
    expect(
      articleReadingState(latest, snapshot.totalsByArticleId.get(article.id)!, undefined),
    ).toBe("finished");
  });

  it("keeps a position inside the notes unfinished", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { graphemeLength } = await loadNormalizeText();
    const { loadLibrarySnapshot } = await loadSnapshot();
    const { articleReadingState } = await import("../../../src/ingestion/library/readingState");

    const article = sampleArticle({
      id: "reading-notes",
      blocks: notedBlocks,
      footnotes: notedFootnotes,
    });
    await dexieLibrarySource.save(article);
    const inNotes = graphemeLength(article) - 1;
    await saveLocation(sampleLocation(article.id, 1, inNotes, "2026-05-01T00:00:00.000Z"));

    const snapshot = await loadLibrarySnapshot();
    const latest = snapshot.latestLocationByArticleId.get(article.id);
    expect(latest?.graphemeOffset).toBe(inNotes);
    expect(
      articleReadingState(latest, snapshot.totalsByArticleId.get(article.id)!, undefined),
    ).toBe("in-progress");
  });

  it("leaves another revision's row as saved (its pin is that revision's)", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { graphemeLength } = await loadNormalizeText();
    const { loadLibrarySnapshot } = await loadSnapshot();

    const article = sampleArticle({
      id: "revised",
      revision: 2,
      blocks: notedBlocks,
      footnotes: notedFootnotes,
    });
    await dexieLibrarySource.save(article);
    const offset = graphemeLength(article);
    await saveLocation(sampleLocation(article.id, 1, offset, "2026-05-01T00:00:00.000Z"));

    const snapshot = await loadLibrarySnapshot();
    expect(snapshot.latestLocationByArticleId.get(article.id)?.graphemeOffset).toBe(offset);
  });

  it("counts a legacy-finished chapter in its book's progress", async () => {
    const { saveBook } = await loadBooksStore();
    const { saveLocation } = await loadLocationStore();
    const { graphemeLength } = await loadNormalizeText();
    const { loadLibrarySnapshot } = await loadSnapshot();
    const { deriveBookProgress } = await import("../../../src/ingestion/library/bookProgress");

    const book = sampleBook({ chapterArticleIds: ["legacy-c00"] });
    const chapter = sampleChapter("legacy-c00", book.id, {
      blocks: notedBlocks,
      footnotes: notedFootnotes,
    });
    await saveBook(book, [chapter]);
    await saveLocation(
      sampleLocation(chapter.id, 1, graphemeLength(chapter), "2026-05-01T00:00:00.000Z"),
    );

    const snapshot = await loadLibrarySnapshot();
    const loaded = snapshot.books.find((b) => b.id === book.id)!;
    expect(
      deriveBookProgress(loaded, snapshot.latestLocationByArticleId, (id) =>
        snapshot.totalsByArticleId.get(id),
      ),
    ).toBe(1);
  });
});

describe("loadLibrarySnapshot — tags fold (Issue #3)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("unions article tags with book tags, localeCompare-sorted", async () => {
    await seedStandaloneAndBook();
    const { setArticleTags } = await import("../../../src/ingestion/library/tagsStore");
    const { loadLibrarySnapshot } = await loadSnapshot();

    await setArticleTags("snapshot-standalone", ["zebra", "essay"]);
    // Book tags are written by the book's Reading details (issue #221);
    // the fold only reads the stored row.
    const { db } = await loadDb();
    await db.books.update("epub-abc123def456", { tags: ["mango"] });

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.tags).toEqual(["essay", "mango", "zebra"]);
  });

  it("derives tags from persisted rows only — bundled fixtures add no chips", async () => {
    const { loadLibrarySnapshot } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    // The composite article list includes the bundled fixture, but the chip
    // list (loadAllTags discipline) reads persisted rows only.
    expect(snapshot.articles.length).toBeGreaterThan(0);
    expect(snapshot.tags).toEqual([]);
  });
});

describe("loadLibrarySnapshot — annotation records (Issue #8)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("carries every persisted highlight and note (the review/export payload)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { saveNote } = await import("../../../src/persistence/notesStore");
    const { editArticleNote } = await import("../../../src/persistence/articleNotesStore");
    const { loadLibrarySnapshot } = await loadSnapshot();

    const hlA = sampleHighlight(standaloneId, "hl-a");
    const hlB = sampleHighlight("epub-abc123def456-c00", "hl-b");
    await saveHighlight(hlA);
    await saveHighlight(hlB);
    await saveNote(sampleNote("hl-a"));
    // Issue #210 — saved article notes join the snapshot; recovery drafts
    // (tag-only, no text) stay local-only and never appear.
    await editArticleNote({
      schemaVersion: 1,
      id: "an-a",
      articleId: standaloneId,
      text: "An overarching reflection.",
      tags: ["theme"],
      createdAt: "2026-02-03T00:00:00.000Z",
      updatedAt: "2026-02-03T00:00:00.000Z",
    });
    await editArticleNote({
      schemaVersion: 1,
      id: "an-draft",
      articleId: standaloneId,
      text: "",
      tags: ["tag-only"],
      createdAt: "2026-02-04T00:00:00.000Z",
      updatedAt: "2026-02-04T00:00:00.000Z",
    });

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.highlights.map((h) => h.id)).toEqual(["hl-a", "hl-b"]);
    expect(snapshot.notes.map((n) => n.highlightId)).toEqual(["hl-a"]);
    expect(snapshot.articleNotes.map((n) => n.id)).toEqual(["an-a"]);
    expect(snapshot.articleNotes[0]?.tags).toEqual(["theme"]);
  });

  it("an annotation-free library yields empty arrays (EMPTY snapshot parity)", async () => {
    const { loadLibrarySnapshot, EMPTY_LIBRARY_SNAPSHOT } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.highlights).toEqual([]);
    expect(snapshot.notes).toEqual([]);
    expect(snapshot.articleNotes).toEqual([]);
    expect(snapshot.articleNotes).toEqual(EMPTY_LIBRARY_SNAPSHOT.articleNotes);
  });
});

describe("loadLibrarySnapshot — highlight-count fold (issue #76)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("folds highlight rows per articleId, aggregated across revisions and chapters", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { loadLibrarySnapshot } = await loadSnapshot();

    await saveHighlight(sampleHighlight(standaloneId, "hl-a1"));
    await saveHighlight(sampleHighlight(standaloneId, "hl-a2"));
    await saveHighlight(sampleHighlight("epub-abc123def456-c00", "hl-b1"));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.highlightCountByArticleId.get(standaloneId)).toBe(2);
    expect(snapshot.highlightCountByArticleId.get("epub-abc123def456-c00")).toBe(1);
    // An article with no highlights is simply absent (≥ 1 gates the row entry).
    expect(snapshot.highlightCountByArticleId.has("epub-abc123def456-c01")).toBe(false);
  });

  it("an annotation-free library yields an empty fold", async () => {
    const { loadLibrarySnapshot } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.highlightCountByArticleId.size).toBe(0);
  });

  // Issue #210 — the ANNOTATION count fold (highlights + article notes per
  // articleId): the review article-combobox counts read it; the highlight
  // fold above stays library-owned.
  it("folds annotation rows per articleId across BOTH kinds (issue #210)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { editArticleNote } = await import("../../../src/persistence/articleNotesStore");
    const { annotationCountByArticle, loadLibrarySnapshot } = await loadSnapshot();

    await saveHighlight(sampleHighlight(standaloneId, "hl-a1"));
    await saveHighlight(sampleHighlight(standaloneId, "hl-a2"));
    await editArticleNote({
      schemaVersion: 1,
      id: "an-a",
      articleId: standaloneId,
      text: "One reflection.",
      tags: [],
      createdAt: "2026-02-03T00:00:00.000Z",
      updatedAt: "2026-02-03T00:00:00.000Z",
    });

    const snapshot = await loadLibrarySnapshot();

    // Combined: the standalone article carries 2 highlights + 1 note.
    expect(snapshot.annotationCountByArticleId.get(standaloneId)).toBe(3);
    // The pure fold, pinned directly (the sibling-fold discipline).
    expect(
      annotationCountByArticle(
        [sampleHighlight("x", "h1"), sampleHighlight("x", "h2")],
        [
          {
            schemaVersion: 1 as const,
            id: "n1",
            articleId: "y",
            text: "note",
            tags: [],
            createdAt: "2026-02-03T00:00:00.000Z",
            updatedAt: "2026-02-03T00:00:00.000Z",
          },
        ],
      ),
    ).toEqual(
      new Map([
        ["x", 2],
        ["y", 1],
      ]),
    );
  });
});

describe("loadLibrarySnapshot — annotation-tag vocabulary fold (issues #117/#210)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  /** A tagged variant of sampleHighlight (tags ride the HighlightRecord). */
  function taggedHighlight(articleId: string, id: string, tags: string[]): HighlightRecord {
    return HighlightRecordSchema.parse({
      ...sampleHighlight(articleId, id),
      tags,
    });
  }

  /** A schema-valid saved article note (issue #209 shape). */
  function articleNote(articleId: string, id: string, tags: string[]) {
    return {
      schemaVersion: 1 as const,
      id,
      articleId,
      text: `A reflection for ${id}.`,
      tags,
      createdAt: "2026-02-03T00:00:00.000Z",
      updatedAt: "2026-02-03T00:00:00.000Z",
    };
  }

  it("carries every tag held by ≥1 highlight OR article note, localeCompare-sorted — never article/book tags alone", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { editArticleNote } = await import("../../../src/persistence/articleNotesStore");
    const { loadLibrarySnapshot } = await loadSnapshot();
    // The standalone article itself is seeded with a tag ("essay") that NO
    // annotation carries — the fold must stay annotation-only.
    await saveHighlight(taggedHighlight(standaloneId, "hl-t1", ["margin", "essay"]));
    await saveHighlight(taggedHighlight(standaloneId, "hl-t2", ["revisit"]));
    // Issue #210 — an article note's own annotation tags join the fold.
    await editArticleNote(articleNote(standaloneId, "an-t1", ["theme"]));

    const snapshot = await loadLibrarySnapshot();

    // "essay" IS here — but only because hl-t1 carries it as an
    // annotation tag (the pure-fold test below proves the article's own
    // tags contribute nothing).
    expect(snapshot.annotationTags).toEqual(["essay", "margin", "revisit", "theme"]);
  });

  it("case-insensitively dedupes record-local casings (first-seen wins) — never two chips for one tag", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { loadLibrarySnapshot, annotationTagVocabulary } = await loadSnapshot();
    await saveHighlight(taggedHighlight(standaloneId, "hl-c1", ["Margin"]));
    await saveHighlight(taggedHighlight(standaloneId, "hl-c2", ["margin"]));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.annotationTags).toEqual(["Margin"]); // first-seen casing
    // The pure fold, pinned directly (the highlightCountByArticle
    // discipline): ci-dedupe + sort in one definition, across BOTH kinds —
    // a note's "margin" folds into the highlights' "Margin".
    expect(
      annotationTagVocabulary(
        [
          taggedHighlight("a", "h1", ["zebra", "Margin"]),
          taggedHighlight("b", "h2", []),
          taggedHighlight("c", "h3", []),
        ],
        [articleNote("a", "n1", ["margin"]), articleNote("b", "n2", [])],
      ),
    ).toEqual(["Margin", "zebra"]);
  });

  it("an annotation-free library yields an empty fold (EMPTY snapshot parity)", async () => {
    const { loadLibrarySnapshot, EMPTY_LIBRARY_SNAPSHOT } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.annotationTags).toEqual([]);
    expect(snapshot.annotationTags).toEqual(EMPTY_LIBRARY_SNAPSHOT.annotationTags);
  });
});

describe("loadLibrarySnapshot — corrupt rows (STATE-04 agreement)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("drops corrupt location and book rows without blocking the snapshot", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { saveLocation } = await loadLocationStore();
    const { loadLibrarySnapshot } = await loadSnapshot();
    const { db } = await loadDb();

    await saveLocation(sampleLocation(standaloneId, 1, 5, "2026-09-10T00:00:00.000Z"));
    // Corrupt location row (missing savedAt) + corrupt book row (empty title)
    // bypass the write seams exactly like tampered storage would.
    await db.location.put({
      schemaVersion: 1,
      articleId: standaloneId,
      revision: 9,
      graphemeOffset: 99,
    } as unknown as LocationRecord);
    await db.books.put({
      id: "epub-corrupt00000",
      title: "",
      language: "en",
      chapterArticleIds: [],
      source: "epub-upload",
      originalFileHash: "sha256:" + "d".repeat(64),
      addedAt: "2026-09-01T00:00:00.000Z",
    } as unknown as Book);

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.locations).toHaveLength(1);
    expect(snapshot.books.map((b) => b.id)).toEqual(["epub-abc123def456"]);
    expect(snapshot.latestLocationByArticleId.get(standaloneId)?.graphemeOffset).toBe(5);
  });
});

describe("loadLibrarySnapshot — reading sessions (issue #38)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("carries every persisted reading session (the stats strip's payload)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { putReadingSession } = await import("../../../src/persistence/readingSessionsStore");
    const { loadLibrarySnapshot } = await loadSnapshot();

    await putReadingSession(sampleSession("visit-1", standaloneId));
    await putReadingSession(sampleSession("visit-2", "epub-abc123def456-c00"));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.readingSessions.map((s) => s.id)).toEqual(["visit-1", "visit-2"]);
  });

  it("folds Time read per article — the reading-state policy's in-progress input (issue #240)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { putReadingSession } = await import("../../../src/persistence/readingSessionsStore");
    const { loadLibrarySnapshot } = await loadSnapshot();

    await putReadingSession(sampleSession("visit-1", standaloneId));
    await putReadingSession(sampleSession("visit-2", standaloneId));
    await putReadingSession(sampleSession("visit-orphan", "no-such-article"));

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.timeReadSecondsByArticleId.get(standaloneId)).toBe(180);
    // Orphan history counts nowhere (the readingStats discipline).
    expect(snapshot.timeReadSecondsByArticleId.has("no-such-article")).toBe(false);
  });

  it("leaves visits begun before Mark unread out of the in-progress fold only (issue #259)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { putReadingSession } = await import("../../../src/persistence/readingSessionsStore");
    const { markArticleUnread } = await import("../../../src/persistence/markUnread");
    const { loadLibrarySnapshot } = await loadSnapshot();

    await putReadingSession(sampleSession("visit-1", standaloneId)); // begun 2026-09-15
    await markArticleUnread(standaloneId, new Date("2026-09-16T00:00:00.000Z"));
    await putReadingSession({
      ...sampleSession("visit-2", standaloneId),
      startedAt: "2026-09-17T10:00:00.000Z",
      endedAt: "2026-09-17T10:05:00.000Z",
    });

    const snapshot = await loadLibrarySnapshot();

    // Reading stats keep every visit; in progress counts only the new one.
    expect(snapshot.timeReadSecondsByArticleId.get(standaloneId)).toBe(180);
    expect(snapshot.inProgressSecondsByArticleId.get(standaloneId)).toBe(90);
  });

  it("a session-free library yields an empty array (EMPTY snapshot parity)", async () => {
    const { loadLibrarySnapshot } = await loadSnapshot();

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.readingSessions).toEqual([]);
  });

  it("drops corrupt session rows without blocking the snapshot (STATE-04 agreement)", async () => {
    const standaloneId = await seedStandaloneAndBook();
    const { putReadingSession } = await import("../../../src/persistence/readingSessionsStore");
    const { loadLibrarySnapshot } = await loadSnapshot();
    const { db } = await loadDb();

    await putReadingSession(sampleSession("visit-1", standaloneId));
    // Corrupt row (negative activeSeconds) bypasses the write seam exactly
    // like tampered storage would — the store seam drops it on read.
    await db.readingSessions.put({
      schemaVersion: 1,
      id: "visit-corrupt",
      articleId: standaloneId,
      startedAt: "2026-09-15T10:00:00.000Z",
      endedAt: "2026-09-15T10:05:00.000Z",
      startOffset: 0,
      endOffset: 10,
      activeSeconds: -5,
    } as unknown as ReadingSessionRecord);

    const snapshot = await loadLibrarySnapshot();

    expect(snapshot.readingSessions.map((s) => s.id)).toEqual(["visit-1"]);
  });
});

describe("withSavedLocation — a position save patches the snapshot in place (issue #204)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  /** Save through the real store, then compare the in-place patch of the
   * BEFORE snapshot with a fresh whole-library load AFTER the write. */
  async function patchAgreesWithReload(
    loc: LocationRecord,
    options?: { mainTextEnd?: number; textEnd?: number },
  ) {
    const { saveLocation } = await loadLocationStore();
    const { loadLibrarySnapshot, withSavedLocation } = await loadSnapshot();
    const before = await loadLibrarySnapshot();
    const outcome = await saveLocation(loc, options);
    const reloaded = await loadLibrarySnapshot();
    const patched = withSavedLocation(before, outcome.saved);
    expect(patched.locations).toEqual(reloaded.locations);
    expect(patched.latestLocationByArticleId).toEqual(reloaded.latestLocationByArticleId);
    // Everything else keeps its identity — no article is re-read.
    expect(patched.articles).toBe(before.articles);
    expect(patched.totalsByArticleId).toBe(before.totalsByArticleId);
    expect(patched.completionByTargetKey).toBe(before.completionByTargetKey);
    return { outcome, patched, before };
  }

  it("inserts a first save, replaces a later one, and keeps other articles' rows in key order", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const a = sampleArticle({ id: "patch-a" });
    const m = sampleArticle({ id: "patch-m" });
    const z = sampleArticle({ id: "patch-z" });
    for (const article of [a, m, z]) await dexieLibrarySource.save(article);
    await saveLocation(sampleLocation(a.id, 1, 2, "2026-09-10T00:00:00.000Z"));
    await saveLocation(sampleLocation(z.id, 1, 3, "2026-09-10T00:00:00.000Z"));

    const first = await patchAgreesWithReload(
      sampleLocation(m.id, 1, 4, "2026-09-11T00:00:00.000Z"),
    );
    expect(first.outcome.completionMayHaveChanged).toBe(false);
    expect(first.patched.locations.map((l) => l.articleId)).toEqual([a.id, m.id, z.id]);

    const second = await patchAgreesWithReload(
      sampleLocation(m.id, 1, 7, "2026-09-12T00:00:00.000Z"),
    );
    expect(second.patched.latestLocationByArticleId.get(m.id)?.graphemeOffset).toBe(7);
    expect(second.patched.locations).toHaveLength(3);
  });

  it("keeps the savedAt-tie discipline across revisions", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const article = sampleArticle({ id: "patch-tied", revision: 2 });
    await dexieLibrarySource.save(article);
    await saveLocation(sampleLocation(article.id, 2, 9, "2026-09-10T00:00:00.000Z"));
    // Revision 1 sorts first, so on the tie it is the latest — patch and
    // reload must agree.
    const { patched } = await patchAgreesWithReload(
      sampleLocation(article.id, 1, 5, "2026-09-10T00:00:00.000Z"),
    );
    expect(patched.latestLocationByArticleId.get(article.id)?.revision).toBe(1);
  });

  it("applies the legacy end-pin fold to the patched article", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { graphemeLength } = await loadNormalizeText();
    const article = sampleArticle({
      id: "patch-legacy",
      blocks: [{ kind: "paragraph", content: [{ text: "Main text.", marks: [] }] }],
      footnotes: [{ id: "fn-1", content: [{ text: "A much longer note body.", marks: [] }] }],
    });
    await dexieLibrarySource.save(article);
    const { patched } = await patchAgreesWithReload(
      sampleLocation(article.id, 1, graphemeLength(article), "2026-09-10T00:00:00.000Z"),
    );
    expect(patched.latestLocationByArticleId.get(article.id)?.graphemeOffset).toBe(10);
  });

  it("reports a notes-position save as possibly changing completion (the reload path)", async () => {
    const { dexieLibrarySource } = await loadLibrarySource();
    const { saveLocation } = await loadLocationStore();
    const { graphemeLength } = await loadNormalizeText();
    const article = sampleArticle({
      id: "patch-notes",
      blocks: [{ kind: "paragraph", content: [{ text: "Main text.", marks: [] }] }],
      footnotes: [{ id: "fn-1", content: [{ text: "A much longer note body.", marks: [] }] }],
    });
    await dexieLibrarySource.save(article);
    const outcome = await saveLocation(
      sampleLocation(article.id, 1, graphemeLength(article) - 1, "2026-09-10T00:00:00.000Z"),
      { mainTextEnd: 10, textEnd: graphemeLength(article) },
    );
    expect(outcome.completionMayHaveChanged).toBe(true);
  });
});

describe("invalidateLibrarySnapshot — the one write-followup call (Issue #3)", () => {
  it("notifies subscribers exactly once until unsubscribed", async () => {
    const { invalidateLibrarySnapshot, onLibrarySnapshotInvalidated } = await loadSnapshot();

    let calls = 0;
    const unsubscribe = onLibrarySnapshotInvalidated(() => {
      calls += 1;
    });

    invalidateLibrarySnapshot();
    expect(calls).toBe(1);

    unsubscribe();
    invalidateLibrarySnapshot();
    expect(calls).toBe(1);
  });
});
