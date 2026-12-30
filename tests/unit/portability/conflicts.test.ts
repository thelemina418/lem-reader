// tests/unit/portability/conflicts.test.ts
// Plan 09-03 (TDD RED → GREEN) — the PORT-02 dry-run core:
//   Task 1: detectImportPreview — all five D9-14 conflict kinds + eager
//           tri-state re-resolution (D9-13) with the Pattern 8 three-source
//           article lookup + per-article cluster memoization + ZERO writes.
//   Task 2: resolveImportPlan — bulk per-kind override matrix producing the
//           fully-computed ResolvedImportPlan (keep-both mint + FK rewrite).
//
// Behavior contract under test (09-03-PLAN.md <behavior> blocks):
//   - article-revision: local article same id, different revision
//   - article-content-divergence: same id AND revision, different
//     provenance.originalHtmlHash
//   - highlight-id / note-id: incoming id exists locally
//   - location: incoming [articleId, revision] exists locally
//   - incoming records with NO local PK match count as new (added counts)
//   - every incoming highlight re-resolves eagerly across
//     bundle.articles ∪ local-Dexie ∪ bundled-fixture articles (Pitfall 4:
//     a highlight keyed to a bundled fixture article is NOT orphan while the
//     fixture is present)
//   - applyPreferencesDefault: true when no local reader-prefs row, else false
//   - dry-run performs ZERO writes (store row counts unchanged)
//
// Harness mirrors tests/unit/portability/bulk-reads.test.ts (which mirrors
// tests/unit/ingestion-tags.test.ts): fake-indexeddb via Dexie.dependencies at
// module top-level, wipeDatabase beforeEach, lazy module imports so the
// module under test sees a populated Dexie.dependencies.
//
// Phase 17 (17-04 Task 2) extends this file with the seventh conflict kind:
// article-metadata-override classification (D17-11, incl. one-side-only and
// the Pitfall 4 identical-duplicate override-state fix) + resolution with the
// per-item take-incoming choice and merge-on-win (D17-10).
import { beforeEach, describe, expect, it } from "vitest";
import {
  ArticleSchema,
  BookSchema,
  HighlightRecordSchema,
  LocationRecordSchema,
  NoteRecordSchema,
  ReaderSettingsSchema,
} from "../../../src/content/schema";
import type {
  Book,
  CanonicalArticle,
  HighlightRecord,
  LocationRecord,
  NoteRecord,
  ReaderSettings,
} from "../../../src/content/schema";
import { graphemeClusters, normalizeText } from "../../../src/content/normalizeText";
import { libraryFixtures } from "../../../src/fixtures";
import { textIdOf } from "../../../src/content/sameText";
import { ExportBundleSchema } from "../../../src/portability/bundle";
import type { ExportBundle } from "../../../src/portability/bundle";
import type { Overrides, PerKindOverride } from "../../../src/portability/conflicts";
import type { z } from "zod";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

// Dexie 4 captures `indexedDB` + `IDBKeyRange` on `Dexie.dependencies` at
// dexie-module-load time. Install BOTH onto `Dexie.dependencies` (the
// Dexie-internal read path) AND `globalThis` (the direct-read path Dexie
// uses for deleteDatabase) at this module's top-level — the documented
// Dexie + Node test pattern (mirrors tests/unit/ingestion-tags.test.ts).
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

// Lazy imports — the modules under test are imported AFTER the fake-indexeddb
// install so their module-body top-level sees a populated Dexie.dependencies.
async function loadConflicts() {
  return await import("../../../src/portability/conflicts");
}
async function loadDb() {
  return await import("../../../src/persistence/db");
}

// ── Sample builders (schema-validated at construction) ──────────────────────

function samplePrefs(overrides: Partial<ReaderSettings> = {}): ReaderSettings {
  return ReaderSettingsSchema.parse({
    schemaVersion: 2,
    font: "serif",
    size: 18,
    measure: 58,
    spacing: "comfortable",
    theme: "paper",
    appearance: "light",
    readingMode: "paginated",
    ...overrides,
  });
}

type ArticleInput = z.input<typeof ArticleSchema>;

function sampleArticle(overrides: Partial<ArticleInput> = {}): CanonicalArticle {
  return ArticleSchema.parse({
    id: "art-sample",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/article",
      title: "Sample Article",
      author: "An Author",
      retrievedAt: "2026-08-11T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "a".repeat(64),
    },
    blocks: [
      {
        kind: "paragraph",
        content: [{ text: "Alpha beta gamma delta epsilon zeta eta.", marks: [] }],
      },
      {
        kind: "paragraph",
        content: [{ text: "Theta iota kappa lambda mu nu xi omicron pi.", marks: [] }],
      },
    ],
    footnotes: [],
    ...overrides,
  });
}

type HighlightInput = z.input<typeof HighlightRecordSchema>;

function sampleHighlight(overrides: Partial<HighlightInput> = {}): HighlightRecord {
  return HighlightRecordSchema.parse({
    schemaVersion: 1,
    id: "hl-sample",
    articleId: "art-sample",
    revision: 1,
    // "epsilon zeta eta" appears exactly once in sampleArticle's normalized
    // text — the confident-resolution passage.
    position: { start: 22, end: 39 },
    quote: { prefix: "", exact: "epsilon zeta eta", suffix: "" },
    createdAt: "2026-08-15T00:00:00.000Z",
    ...overrides,
  });
}

type NoteInput = z.input<typeof NoteRecordSchema>;

function sampleNote(overrides: Partial<NoteInput> = {}): NoteRecord {
  return NoteRecordSchema.parse({
    schemaVersion: 1,
    id: "note-sample",
    highlightId: "hl-sample",
    text: "a reader note",
    updatedAt: "2026-08-15T00:00:00.000Z",
    ...overrides,
  });
}

type LocationInput = z.input<typeof LocationRecordSchema>;

/** #144 — the textId a position saved against the seeded art-local carries
 * (every position saved since #144 has one; a legacy position whose article
 * isn't in the bundle is refused at import). */
function localTextId(): string {
  return textIdOf(sampleArticle({ id: "art-local", revision: 1 }))!;
}

function sampleLocation(overrides: Partial<LocationInput> = {}): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId: "art-sample",
    revision: 1,
    graphemeOffset: 3,
    savedAt: "2026-08-15T00:00:00.000Z",
    ...overrides,
  });
}

/** A schema-valid Book row (Phase 12 — the 12-03 BookSchema contract). */
function sampleBook(overrides: Partial<Book> = {}): Book {
  return BookSchema.parse({
    id: "epub-333333333333",
    title: "The Conflicted Book",
    authors: ["Ada Author"],
    language: "en",
    chapterArticleIds: ["epub-333333333333-c00"],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:" + "c".repeat(64),
    addedAt: "2026-08-17T00:00:00.000Z",
    ...overrides,
  });
}

/** An epub-chapter article riding the bundle's articles block. */
function sampleChapterArticle(overrides: Partial<ArticleInput> = {}): CanonicalArticle {
  return sampleArticle({
    id: "epub-333333333333-c00",
    provenance: {
      title: "Chapter 1. The Conflict",
      retrievedAt: "2026-08-17T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "d".repeat(64),
    },
    ingestionMeta: {
      source: "epub-chapter",
      originalHtmlHash: "sha256:" + "d".repeat(64),
      extractionConfidence: "high",
      bookId: "epub-333333333333",
      chapterIndex: 0,
    },
    ...overrides,
  });
}

type BundleInput = z.input<typeof ExportBundleSchema>;

function sampleBundle(overrides: Partial<BundleInput> = {}): ExportBundle {
  return ExportBundleSchema.parse({
    schemaVersion: 1,
    exportedAt: "2026-08-15T00:00:00.000Z",
    appVersion: "test",
    articles: [],
    locations: [],
    highlights: [],
    notes: [],
    preferences: samplePrefs(),
    fixtureIds: [],
    ...overrides,
  });
}

/** Seed a full local conflict surface: one article at revision 1, one
 * highlight, one note, one location — the D9-14 table's local side. */
async function seedLocalConflictSurface(): Promise<void> {
  const { db } = await loadDb();
  await db.articles.put(sampleArticle({ id: "art-local", revision: 1 }));
  await db.highlights.put(sampleHighlight({ id: "hl-local", articleId: "art-local" }));
  await db.notes.put(sampleNote({ id: "note-local", highlightId: "hl-local" }));
  await db.location.put(sampleLocation({ articleId: "art-local", revision: 1 }));
}

/** A real passage of a bundled fixture — reuse the fixture's own normalized
 * text so the resolver's exact match is guaranteed non-vacuous. */
function fixturePassage(article: CanonicalArticle): string {
  const clusters = graphemeClusters(normalizeText(article), article.lang);
  return clusters.slice(10, 40).join("");
}

// ── Task 1: detectImportPreview — 5-kind dry-run (D9-14) ────────────────────

describe("detectImportPreview — conflict kinds (09-03 Task 1)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("detects article-revision when a local article shares the id at a different revision", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [sampleArticle({ id: "art-local", revision: 2 })],
      }),
    );

    expect(preview.incoming.articles).toBe(1);
    expect(preview.added.articles).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "article-revision");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
    expect(conflict?.sampleIds).toContain("art-local");
    // Same id, different revision is a revision conflict — NOT divergence.
    expect(preview.conflicts.find((c) => c.kind === "article-content-divergence")).toBeUndefined();
  });

  it("detects article-content-divergence at the same id+revision with a different originalHtmlHash", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [
          sampleArticle({
            id: "art-local",
            revision: 1,
            provenance: {
              sourceUrl: "https://example.com/article",
              title: "Sample Article",
              author: "An Author",
              retrievedAt: "2026-08-11T00:00:00.000Z",
              originalHtmlHash: "sha256:" + "b".repeat(64),
            },
          }),
        ],
      }),
    );

    expect(preview.added.articles).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "article-content-divergence");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
    // Same id+revision is divergence — NOT a revision conflict.
    expect(preview.conflicts.find((c) => c.kind === "article-revision")).toBeUndefined();
  });

  it("treats an identical duplicate (same id+revision+hash) as neither conflict nor added", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [sampleArticle({ id: "art-local", revision: 1 })],
      }),
    );

    expect(preview.incoming.articles).toBe(1);
    expect(preview.added.articles).toBe(0);
    expect(preview.conflicts).toEqual([]);
  });

  it("detects highlight-id when an incoming highlight id exists locally", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        highlights: [sampleHighlight({ id: "hl-local", articleId: "art-local" })],
      }),
    );

    expect(preview.added.highlights).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "highlight-id");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
    expect(conflict?.sampleIds).toContain("hl-local");
  });

  it("detects note-id when an incoming note id exists locally", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        notes: [sampleNote({ id: "note-local", highlightId: "hl-local" })],
      }),
    );

    expect(preview.added.notes).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "note-id");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
    expect(conflict?.sampleIds).toContain("note-local");
  });

  it("detects location when an incoming [articleId, revision] key exists locally", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();

    const preview = await detectImportPreview(
      sampleBundle({
        locations: [sampleLocation({ articleId: "art-local", revision: 1, textId: localTextId() })],
      }),
    );

    expect(preview.added.locations).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "location");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
  });

  it("counts added per type when no local PK matches; incoming counts mirror the bundle", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [sampleArticle({ id: "art-new" })],
        highlights: [sampleHighlight({ id: "hl-new", articleId: "art-new" })],
        notes: [sampleNote({ id: "note-new", highlightId: "hl-new" })],
        locations: [sampleLocation({ articleId: "art-new", revision: 1 })],
      }),
    );

    expect(preview.incoming).toEqual({
      books: 0,
      articles: 1,
      highlights: 1,
      notes: 1,
      articleNotes: 0, // issue #211 — the preview counts the new record type
      bookmarks: 0,
      locations: 1,
      collections: 0, // issue #248 — the preview counts the new record type
    });
    expect(preview.added).toEqual({
      books: 0,
      articles: 1,
      highlights: 1,
      notes: 1,
      articleNotes: 0,
      bookmarks: 0,
      locations: 1,
      collections: 0,
    });
    expect(preview.conflicts).toEqual([]);
  });

  it("caps ConflictSummary.sampleIds at 5 for calm preview copy", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();

    // Six local highlights whose ids collide with the six incoming ones.
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await db.highlights.put(sampleHighlight({ id: `hl-dup-${n}`, articleId: "art-sample" }));
    }
    const dupHighlights = [1, 2, 3, 4, 5, 6].map((n) =>
      sampleHighlight({ id: `hl-dup-${n}`, articleId: "art-sample" }),
    );

    const preview = await detectImportPreview(sampleBundle({ highlights: dupHighlights }));

    const conflict = preview.conflicts.find((c) => c.kind === "highlight-id");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(6);
    expect(conflict?.sampleIds).toHaveLength(5);
  });
});

// ── Task 1: detectImportPreview — eager tri-state re-resolution (D9-13) ─────

describe("detectImportPreview — tri-state re-resolution (09-03 Task 1)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("reports confident for a highlight keyed to an article present in the bundle", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [sampleArticle({ id: "art-confident" })],
        highlights: [sampleHighlight({ id: "hl-a", articleId: "art-confident" })],
      }),
    );

    expect(preview.resolution).toEqual({
      confident: 1,
      ambiguous: 0,
      orphan: 0,
    });
    expect(preview.fixtureBackedHighlights).toBe(0);
  });

  it("reports ambiguous for a duplicated passage with no disambiguating context", async () => {
    const { detectImportPreview } = await loadConflicts();

    const duplicated = sampleArticle({
      id: "art-ambiguous",
      blocks: [
        {
          kind: "paragraph",
          content: [{ text: "Repeated passage here.", marks: [] }],
        },
        {
          kind: "paragraph",
          content: [{ text: "Repeated passage here.", marks: [] }],
        },
      ],
    });

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [duplicated],
        highlights: [
          sampleHighlight({
            id: "hl-amb",
            articleId: "art-ambiguous",
            position: { start: 0, end: 22 },
            quote: { prefix: "", exact: "Repeated passage here.", suffix: "" },
          }),
        ],
      }),
    );

    expect(preview.resolution).toEqual({
      confident: 0,
      ambiguous: 1,
      orphan: 0,
    });
  });

  it("reports orphan when the highlight's article is present nowhere (bundle ∪ local ∪ fixtures)", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(
      sampleBundle({
        highlights: [sampleHighlight({ id: "hl-ghost", articleId: "ghost-article" })],
      }),
    );

    expect(preview.resolution).toEqual({
      confident: 0,
      ambiguous: 0,
      orphan: 1,
    });
    expect(preview.fixtureBackedHighlights).toBe(0);
  });

  it("resolves a highlight keyed to a bundled fixture article against the fixture (Pitfall 4: NOT orphan)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const fixture = libraryFixtures[0]!;

    const preview = await detectImportPreview(
      sampleBundle({
        fixtureIds: [fixture.id],
        highlights: [
          sampleHighlight({
            id: "hl-fx",
            articleId: fixture.id,
            revision: 1,
            position: { start: 0, end: 30 },
            quote: { prefix: "", exact: fixturePassage(fixture), suffix: "" },
          }),
        ],
      }),
    );

    // The fixture is present in this build → the highlight re-resolves
    // against the fixture copy — non-orphan (confident or ambiguous).
    expect(preview.resolution.orphan).toBe(0);
    expect(preview.resolution.confident + preview.resolution.ambiguous).toBe(1);
    expect(preview.fixtureBackedHighlights).toBe(1);
  });

  it("reports orphan when a fixture-style article id is absent from this build's fixtures (app-version skew)", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(
      sampleBundle({
        fixtureIds: ["removed-fixture-id"],
        highlights: [
          sampleHighlight({
            id: "hl-fx-gone",
            articleId: "removed-fixture-id",
            position: { start: 0, end: 10 },
            quote: { prefix: "", exact: "some old fixture text", suffix: "" },
          }),
        ],
      }),
    );

    expect(preview.resolution).toEqual({
      confident: 0,
      ambiguous: 0,
      orphan: 1,
    });
    expect(preview.fixtureBackedHighlights).toBe(0);
  });

  it("lets a bundled article shadow a same-id fixture (T-9-10): resolution uses the bundle article, never fixture text", async () => {
    const { detectImportPreview } = await loadConflicts();
    const fixture = libraryFixtures[0]!;

    // The bundle carries a REAL article whose id collides with a fixture id
    // but whose text is unrelated. Pattern 8 precedence: bundle.articles win.
    const shadow = sampleArticle({
      id: fixture.id,
      blocks: [
        {
          kind: "paragraph",
          content: [
            {
              text: "Shadow article body completely unrelated to the fixture corpus.",
              marks: [],
            },
          ],
        },
      ],
    });

    // The highlight's quote is a REAL passage of the fixture's text — it must
    // NOT resolve (no fixture-text substitution for a real article id).
    const preview = await detectImportPreview(
      sampleBundle({
        articles: [shadow],
        fixtureIds: [fixture.id],
        highlights: [
          sampleHighlight({
            id: "hl-shadow",
            articleId: fixture.id,
            revision: 1,
            position: { start: 0, end: 30 },
            quote: { prefix: "", exact: fixturePassage(fixture), suffix: "" },
          }),
        ],
      }),
    );

    expect(preview.resolution.orphan).toBe(1);
    expect(preview.fixtureBackedHighlights).toBe(0);
  });

  it("resolves against the LOCAL tier when the article was skipped from the bundle but exists in Dexie", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-local-tier" }));

    const preview = await detectImportPreview(
      sampleBundle({
        highlights: [sampleHighlight({ id: "hl-local-tier", articleId: "art-local-tier" })],
      }),
    );

    expect(preview.resolution.orphan).toBe(0);
    expect(preview.resolution.confident + preview.resolution.ambiguous).toBe(1);
    expect(preview.fixtureBackedHighlights).toBe(0);
  });
});

// ── Task 1: detectImportPreview — preferences default + write-free ──────────

describe("detectImportPreview — preferences + zero writes (09-03 Task 1)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("applyPreferencesDefault is true on a fresh device (no reader-prefs row)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const preview = await detectImportPreview(sampleBundle());
    expect(preview.applyPreferencesDefault).toBe(true);
  });

  it("applyPreferencesDefault is false when a local reader-prefs row exists", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.settings.put({ key: "reader-prefs", value: samplePrefs() });

    const preview = await detectImportPreview(sampleBundle());
    expect(preview.applyPreferencesDefault).toBe(false);
  });

  it("performs ZERO writes: row counts across all five stores are unchanged", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await seedLocalConflictSurface();

    // A bundle touching every conflict kind + the fixture tier — the fullest
    // read surface — must not write a single row anywhere.
    const fixture = libraryFixtures[0]!;
    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 2 })],
      highlights: [
        sampleHighlight({ id: "hl-local", articleId: "art-local" }),
        sampleHighlight({
          id: "hl-fx",
          articleId: fixture.id,
          revision: 1,
          position: { start: 0, end: 30 },
          quote: { prefix: "", exact: fixturePassage(fixture), suffix: "" },
        }),
      ],
      notes: [sampleNote({ id: "note-local", highlightId: "hl-local" })],
      locations: [sampleLocation({ articleId: "art-local", revision: 1 })],
    });

    const before = {
      articles: await db.articles.count(),
      settings: await db.settings.count(),
      location: await db.location.count(),
      highlights: await db.highlights.count(),
      notes: await db.notes.count(),
    };
    expect(before.articles).toBe(1);
    expect(before.highlights).toBe(1);
    expect(before.notes).toBe(1);
    expect(before.location).toBe(1);

    await detectImportPreview(bundle);

    const after = {
      articles: await db.articles.count(),
      settings: await db.settings.count(),
      location: await db.location.count(),
      highlights: await db.highlights.count(),
      notes: await db.notes.count(),
    };
    expect(after).toEqual(before);
  });
});

// ── Task 2: resolveImportPlan — bulk per-kind override matrix (D9-14) ───────

/** The D9-14 default: skip every kind (the book row — 12-07; the metadata
 * kind — 17-04). */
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

describe("resolveImportPlan — override matrix (09-03 Task 2)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("default skip excludes every conflicted kind; new records are always written", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();

    const bundle = sampleBundle({
      articles: [
        sampleArticle({ id: "art-new" }),
        sampleArticle({ id: "art-local", revision: 2 }), // revision conflict
      ],
      highlights: [
        sampleHighlight({ id: "hl-new", articleId: "art-new" }),
        sampleHighlight({ id: "hl-local", articleId: "art-local" }), // id conflict
      ],
      notes: [
        sampleNote({ id: "note-new", highlightId: "hl-new" }),
        sampleNote({ id: "note-local", highlightId: "hl-local" }), // id conflict
      ],
      locations: [
        sampleLocation({ articleId: "art-new", revision: 1 }),
        sampleLocation({ articleId: "art-local", revision: 1 }), // key conflict
      ],
    });
    await seedLocalConflictSurface();
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(plan.articlesToWrite.map((a) => a.id)).toEqual(["art-new"]);
    expect(plan.highlightsToWrite.map((h) => h.id)).toEqual(["hl-new"]);
    expect(plan.notesToWrite.map((n) => n.id)).toEqual(["note-new"]);
    expect(plan.locationsToWrite.map((l) => l.articleId)).toEqual(["art-new"]);
    expect(plan.skipped).toEqual({
      books: 0,
      articles: 1,
      highlights: 1,
      notes: 1,
      articleNotes: 0, // issue #211 — the plan counts the new record type
      bookmarks: 0,
      locations: 1,
      collections: 0, // issue #248 — the plan counts the new record type
    });
    expect(plan.idRewrites.size).toBe(0);
    expect(plan.applyPreferences).toBe(false);
    expect(plan.preferences).toBeUndefined();
  });

  it("article-revision overwrite keeps the HIGHER revision only (D-06 monotonic)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface(); // local art-local at revision 1

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 2 })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "article-revision": "overwrite",
      },
      false,
    );

    expect(plan.articlesToWrite).toHaveLength(1);
    expect(plan.articlesToWrite[0]?.id).toBe("art-local");
    expect(plan.articlesToWrite[0]?.revision).toBe(2);
    expect(plan.skipped.articles).toBe(0);
  });

  it("article-revision overwrite with an EQUAL-OR-LOWER incoming revision stays local (skipped)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-local", revision: 2 }));

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 1 })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "article-revision": "overwrite",
      },
      false,
    );

    expect(plan.articlesToWrite).toEqual([]);
    expect(plan.skipped.articles).toBe(1);
  });

  it("article-content-divergence overwrite: the incoming article wins (same id+revision, content replaced)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface(); // hash = "a".repeat(64)

    const incoming = sampleArticle({
      id: "art-local",
      revision: 1,
      provenance: {
        sourceUrl: "https://example.com/article",
        title: "Sample Article",
        author: "An Author",
        retrievedAt: "2026-08-11T00:00:00.000Z",
        originalHtmlHash: "sha256:" + "b".repeat(64),
      },
    });
    const bundle = sampleBundle({ articles: [incoming] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "article-content-divergence": "overwrite",
      },
      false,
    );

    expect(plan.articlesToWrite).toEqual([incoming]);
    expect(plan.skipped.articles).toBe(0);
  });

  it("highlight-id keep-both mints a fresh id and rewrites the incoming note's highlightId FK (Pitfall 7)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();

    const bundle = sampleBundle({
      highlights: [sampleHighlight({ id: "hl-local", articleId: "art-local" })],
      // The note is NEW (no id collision) but follows its rewritten highlight.
      notes: [sampleNote({ id: "note-follows", highlightId: "hl-local" })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "highlight-id": "keep-both",
      },
      false,
    );

    expect(plan.highlightsToWrite).toHaveLength(1);
    const minted = plan.highlightsToWrite[0]?.id;
    expect(minted).toBeDefined();
    expect(minted).not.toBe("hl-local");
    expect(plan.idRewrites.get("hl-local")).toBe(minted);
    expect([...plan.idRewrites.values()]).toContain(minted);

    // The note follows its highlight — the FK points at the MINTED id.
    expect(plan.notesToWrite).toHaveLength(1);
    expect(plan.notesToWrite[0]?.id).toBe("note-follows");
    expect(plan.notesToWrite[0]?.highlightId).toBe(minted);
    expect(plan.skipped.highlights).toBe(0);
    expect(plan.skipped.notes).toBe(0);
  });

  it("note-id keep-both mints a fresh note id and records the rewrite", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();

    const bundle = sampleBundle({
      notes: [sampleNote({ id: "note-local", highlightId: "hl-local" })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "note-id": "keep-both",
      },
      false,
    );

    expect(plan.notesToWrite).toHaveLength(1);
    const minted = plan.notesToWrite[0]?.id;
    expect(minted).not.toBe("note-local");
    expect(plan.idRewrites.get("note-local")).toBe(minted);
    // Note payload survives the mint untouched.
    expect(plan.notesToWrite[0]?.text).toBe("a reader note");
    expect(plan.skipped.notes).toBe(0);
  });

  it("highlight-id overwrite writes the incoming record under the SAME id (upsert semantics)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();

    const incoming = sampleHighlight({
      id: "hl-local",
      articleId: "art-local",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    const bundle = sampleBundle({ highlights: [incoming] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "highlight-id": "overwrite",
      },
      false,
    );

    expect(plan.highlightsToWrite).toEqual([incoming]);
    expect(plan.idRewrites.size).toBe(0);
    expect(plan.skipped.highlights).toBe(0);
  });

  it("location overwrite applies last-write-wins by savedAt: newer incoming wins", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface(); // savedAt 2026-08-15T00:00:00.000Z

    const newer = sampleLocation({
      articleId: "art-local",
      revision: 1,
      graphemeOffset: 9,
      savedAt: "2026-08-15T12:00:00.000Z",
      textId: localTextId(),
    });
    const bundle = sampleBundle({ locations: [newer] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        location: "overwrite",
      },
      false,
    );

    expect(plan.locationsToWrite).toEqual([newer]);
    expect(plan.skipped.locations).toBe(0);
  });

  it("location overwrite with an OLDER incoming savedAt stays skipped (local wins)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface(); // savedAt 2026-08-15T00:00:00.000Z

    const older = sampleLocation({
      articleId: "art-local",
      revision: 1,
      graphemeOffset: 9,
      savedAt: "2026-08-14T00:00:00.000Z",
      textId: localTextId(),
    });
    const bundle = sampleBundle({ locations: [older] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        location: "overwrite",
      },
      false,
    );

    expect(plan.locationsToWrite).toEqual([]);
    expect(plan.skipped.locations).toBe(1);
  });

  it("keep-both on the article and location kinds behaves as skip (documented D9-14 narrowing)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 2 })],
      locations: [sampleLocation({ articleId: "art-local", revision: 1 })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "article-revision": "keep-both",
        location: "keep-both",
      },
      false,
    );

    expect(plan.articlesToWrite).toEqual([]);
    expect(plan.skipped.articles).toBe(1);
    expect(plan.locationsToWrite).toEqual([]);
    expect(plan.skipped.locations).toBe(1);
    expect(plan.idRewrites.size).toBe(0);
  });

  it("an identical duplicate article (same id+revision+hash) is a calm no-op: skipped, not written", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 1 })],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(preview.conflicts).toEqual([]);
    expect(plan.articlesToWrite).toEqual([]);
    expect(plan.skipped.articles).toBe(1);
  });

  it("applyPreferences true ⇒ plan carries the bundle preferences", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const prefs = samplePrefs({ appearance: "dark" });
    const bundle = sampleBundle({ preferences: prefs });

    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, true);

    expect(plan.applyPreferences).toBe(true);
    expect(plan.preferences).toEqual(bundle.preferences);
    expect(plan.preferences?.appearance).toBe("dark");
  });

  it("applyPreferences false ⇒ preferences absent and applyPreferences false", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const bundle = sampleBundle();

    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(plan.applyPreferences).toBe(false);
    expect(plan.preferences).toBeUndefined();
  });

  it("performs ZERO writes: id minting and FK rewrites are plan data only", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await seedLocalConflictSurface();

    // A maximal plan: every kind resolved (new + skip + overwrite + keep-both
    // mint) — none of it may touch the stores.
    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-new" })],
      highlights: [sampleHighlight({ id: "hl-local", articleId: "art-local" })],
      notes: [sampleNote({ id: "note-follows", highlightId: "hl-local" })],
      locations: [
        sampleLocation({
          articleId: "art-local",
          revision: 1,
          savedAt: "2026-08-15T12:00:00.000Z",
          textId: localTextId(),
        }),
      ],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      {
        ...ALL_SKIP,
        "highlight-id": "keep-both",
        location: "overwrite",
      },
      true,
    );

    // The plan itself is fully computed…
    expect(plan.highlightsToWrite).toHaveLength(1);
    expect(plan.idRewrites.size).toBe(1);
    expect(plan.locationsToWrite).toHaveLength(1);
    expect(plan.applyPreferences).toBe(true);

    // …but the stores are byte-for-byte unchanged.
    const after = {
      articles: await db.articles.count(),
      settings: await db.settings.count(),
      location: await db.location.count(),
      highlights: await db.highlights.count(),
      notes: await db.notes.count(),
    };
    expect(after).toEqual({
      articles: 1,
      settings: 0,
      location: 1,
      highlights: 1,
      notes: 1,
    });
  });
});

// ── Phase 12 (12-07 Task 2): the book-id conflict kind (D9-14 extended) ─────

describe("detectImportPreview + resolveImportPlan — book conflicts (12-07)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("detects the book kind when a local book shares the id with a DIFFERENT originalFileHash (skip default)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.books.put(sampleBook({ originalFileHash: "sha256:" + "z".repeat(64) }));

    const preview = await detectImportPreview(
      sampleBundle({
        schemaVersion: 2,
        books: [sampleBook()], // same id, hash "c".repeat(64) ≠ local "z"
      }),
    );

    expect(preview.incoming.books).toBe(1);
    expect(preview.added.books).toBe(0);
    const conflict = preview.conflicts.find((c) => c.kind === "book");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(1);
    expect(conflict?.sampleIds).toContain("epub-333333333333");
  });

  it("an identical-hash book (same id + originalFileHash) is a calm no-op: no conflict, not added", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.books.put(sampleBook());

    const bundle = sampleBundle({
      schemaVersion: 2,
      books: [sampleBook()],
    });
    const preview = await detectImportPreview(bundle);

    expect(preview.incoming.books).toBe(1);
    expect(preview.added.books).toBe(0);
    expect(preview.conflicts).toEqual([]);

    // And on the plan side: skipped (calm no-op), never written, never a conflict.
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.booksToWrite).toEqual([]);
    expect(plan.skipped.books).toBe(1);
  });

  it("a NEW book counts as added; the preview shape carries book counts (incoming + added)", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(
      sampleBundle({
        schemaVersion: 2,
        books: [sampleBook()],
      }),
    );

    expect(preview.incoming.books).toBe(1);
    expect(preview.added.books).toBe(1);
    expect(preview.conflicts).toEqual([]);
  });

  it("a v1 bundle (no books key) reports zero book counts everywhere", async () => {
    const { detectImportPreview } = await loadConflicts();

    const preview = await detectImportPreview(sampleBundle()); // schemaVersion 1

    expect(preview.incoming.books).toBe(0);
    expect(preview.added.books).toBe(0);
    expect(preview.conflicts.find((c) => c.kind === "book")).toBeUndefined();
  });

  it("book overwrite writes the incoming book under the SAME id (put over the local row)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.books.put(sampleBook({ originalFileHash: "sha256:" + "z".repeat(64) }));

    const incoming = sampleBook();
    const bundle = sampleBundle({
      schemaVersion: 2,
      books: [incoming],
    });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, book: "overwrite" },
      false,
    );

    expect(plan.booksToWrite).toEqual([incoming]);
    expect(plan.skipped.books).toBe(0);
  });

  it("book skip (default) and keep-both both exclude the conflicting book (keep-both behaves as skip — documented narrowing)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.books.put(sampleBook({ originalFileHash: "sha256:" + "z".repeat(64) }));

    const bundle = sampleBundle({
      schemaVersion: 2,
      books: [sampleBook()],
    });
    const preview = await detectImportPreview(bundle);

    const skipPlan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(skipPlan.booksToWrite).toEqual([]);
    expect(skipPlan.skipped.books).toBe(1);
    expect(skipPlan.idRewrites.size).toBe(0); // no minted book ids — chapters would strand

    const keepBothPlan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, book: "keep-both" },
      false,
    );
    expect(keepBothPlan.booksToWrite).toEqual([]);
    expect(keepBothPlan.skipped.books).toBe(1);
    expect(keepBothPlan.idRewrites.size).toBe(0);
  });

  it("orphan tolerance: a chapter whose book is ABSENT from the bundle still rides articlesToWrite", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();

    // The bundle carries the chapter but NOT its book (partial export or a
    // skipped book conflict on the exporting side) — the chapter must still
    // import as a standalone epub-chapter article.
    const chapter = sampleChapterArticle();
    const bundle = sampleBundle({
      schemaVersion: 2,
      books: [],
      articles: [chapter],
    });

    const preview = await detectImportPreview(bundle);
    expect(preview.incoming.books).toBe(0);
    expect(preview.added.articles).toBe(1);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.articlesToWrite).toEqual([chapter]);
    expect(plan.articlesToWrite[0]?.ingestionMeta?.bookId).toBe("epub-333333333333");
  });

  it("orphan tolerance: a chapter whose book was SKIPPED as a conflict still rides articlesToWrite", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.books.put(sampleBook({ originalFileHash: "sha256:" + "z".repeat(64) }));

    const chapter = sampleChapterArticle();
    const bundle = sampleBundle({
      schemaVersion: 2,
      books: [sampleBook()], // conflicting book — skipped by default
      articles: [chapter],
    });

    const preview = await detectImportPreview(bundle);
    expect(preview.conflicts.find((c) => c.kind === "book")).toBeDefined();

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.booksToWrite).toEqual([]); // the book is skipped…
    expect(plan.articlesToWrite).toEqual([chapter]); // …but the chapter still rides
  });
});

// ── Phase 17 (17-04 Task 2): article-metadata-override — the 7th kind ───────

/** Phase 17 (17-04): set the seventh kind's bulk override on a base
 * Overrides record (the bulk take-incoming when "overwrite"). */
function withMetadataOverride(base: Overrides, value: PerKindOverride): Overrides {
  return { ...base, "article-metadata-override": value };
}

describe("detectImportPreview — article-metadata-override classification (17-04, D17-11)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("same id+revision+hash with a differing readerTitle (both sides set) → exactly one article-metadata-override conflict, zero writes", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-meta", readerTitle: "Local Name" }));

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [sampleArticle({ id: "art-meta", readerTitle: "Incoming Name" })],
      }),
    );

    expect(preview.added.articles).toBe(0);
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]?.kind).toBe("article-metadata-override");
    expect(preview.conflicts[0]?.count).toBe(1);
    expect(preview.conflicts[0]?.sampleIds).toContain("art-meta");
    // The per-article detail array carries BOTH sides' override values and
    // the effective names the dialog renders (sampleIds cap-5 is display-only).
    expect(preview.metadataConflicts).toHaveLength(1);
    expect(preview.metadataConflicts[0]?.id).toBe("art-meta");
    expect(preview.metadataConflicts[0]?.localReaderTitle).toBe("Local Name");
    expect(preview.metadataConflicts[0]?.incomingReaderTitle).toBe("Incoming Name");
    expect(preview.metadataConflicts[0]?.localName).toBe("Local Name");
    expect(preview.metadataConflicts[0]?.incomingName).toBe("Incoming Name");
    // Zero writes: the local row is byte-unchanged.
    expect((await db.articles.get("art-meta"))?.readerTitle).toBe("Local Name");
  });

  it("one-side-only differences (incoming-only AND local-only) each surface the kind (D17-11 verbatim — Pitfall 4 fix)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    // art-incoming-only: the INCOMING article has the override, local does not.
    await db.articles.put(sampleArticle({ id: "art-incoming-only" }));
    // art-local-only: the LOCAL article has the override, incoming does not.
    await db.articles.put(sampleArticle({ id: "art-local-only", readerAuthor: "Local Author" }));

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [
          sampleArticle({ id: "art-incoming-only", readerTitle: "Their Name" }),
          sampleArticle({ id: "art-local-only" }),
        ],
      }),
    );

    const conflict = preview.conflicts.find((c) => c.kind === "article-metadata-override");
    expect(conflict).toBeDefined();
    expect(conflict?.count).toBe(2);
    expect(conflict?.sampleIds).toEqual(
      expect.arrayContaining(["art-incoming-only", "art-local-only"]),
    );
    expect(preview.metadataConflicts).toHaveLength(2);
    const incomingOnly = preview.metadataConflicts.find((d) => d.id === "art-incoming-only");
    expect(incomingOnly?.localReaderTitle).toBeUndefined();
    expect(incomingOnly?.incomingReaderTitle).toBe("Their Name");
    expect(incomingOnly?.localName).toBe("Sample Article"); // canonical fallback
    expect(incomingOnly?.incomingName).toBe("Their Name");
    const localOnly = preview.metadataConflicts.find((d) => d.id === "art-local-only");
    expect(localOnly?.localReaderAuthor).toBe("Local Author");
    expect(localOnly?.incomingReaderAuthor).toBeUndefined();
  });

  it("identical id+revision+hash AND override state → still a calm no-op (zero conflicts — regression)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-twin",
        readerTitle: "Same Name",
        readerAuthor: "Same Author",
      }),
    );

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [
          sampleArticle({
            id: "art-twin",
            readerTitle: "Same Name",
            readerAuthor: "Same Author",
          }),
        ],
      }),
    );

    expect(preview.added.articles).toBe(0);
    expect(preview.conflicts).toEqual([]);
    expect(preview.metadataConflicts).toEqual([]);
    expect((await db.articles.get("art-twin"))?.readerTitle).toBe("Same Name");
  });

  it("revision differs AND metadata differs → classified article-revision ONLY (else-if order: revision → divergence → metadata)", async () => {
    const { detectImportPreview } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-both", readerTitle: "Local Name" }));

    const preview = await detectImportPreview(
      sampleBundle({
        articles: [
          sampleArticle({
            id: "art-both",
            revision: 2,
            readerTitle: "Incoming Name",
          }),
        ],
      }),
    );

    // The revision branch owns the classification — metadata protection on
    // that path comes from merge-on-win (resolveImportPlan), never a second
    // conflict row.
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]?.kind).toBe("article-revision");
    expect(preview.conflicts.find((c) => c.kind === "article-metadata-override")).toBeUndefined();
    expect(preview.metadataConflicts).toEqual([]);
  });
});

describe("resolveImportPlan — metadata conflicts + merge-on-win (17-04, D17-10/D17-11)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("metadata-only conflict + default skip → nothing written, local override intact, counted skipped (keep-LOCAL default, D17-11)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-meta", readerTitle: "Local Name" }));

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-meta", readerTitle: "Incoming Name" })],
    });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(plan.articlesToWrite).toEqual([]);
    expect(plan.skipped.articles).toBe(1);
    expect((await db.articles.get("art-meta"))?.readerTitle).toBe("Local Name");
  });

  it("metadata-only conflict + the id in metadataTakeIncoming → the incoming row is written whole (its overrides win; a key-less incoming row REMOVES the local override — explicit reader choice)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-meta", readerTitle: "Local Name" }));

    const incoming = sampleArticle({ id: "art-meta" }); // NO override keys
    const bundle = sampleBundle({ articles: [incoming] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false, {
      metadataTakeIncoming: new Set(["art-meta"]),
    });

    expect(plan.articlesToWrite).toEqual([incoming]);
    expect(plan.articlesToWrite[0]?.readerTitle).toBeUndefined();
    expect(plan.skipped.articles).toBe(0);
  });

  it("incoming revision+1 wins under article-revision overwrite + keep-local → the written row carries incoming revision/content with the LOCAL overrides merged on (D17-10 — a refresh never renames the library back)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-meta",
        readerTitle: "Local Name",
        readerAuthor: "Local Author",
        readerPublishedAt: "2024-03-05T12:00:00.000Z",
        readerSourceUrl: "https://example.com/corrected",
      }),
    );

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-meta", revision: 2 })],
    });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-revision": "overwrite" },
      false,
    );

    expect(plan.articlesToWrite).toHaveLength(1);
    const winner = plan.articlesToWrite[0]!;
    expect(winner.revision).toBe(2); // incoming content won…
    expect(winner.readerTitle).toBe("Local Name"); // …but the reader's name survives
    expect(winner.readerAuthor).toBe("Local Author");
    expect(winner.readerPublishedAt).toBe("2024-03-05T12:00:00.000Z"); // …and every override does
    expect(winner.readerSourceUrl).toBe("https://example.com/corrected");
    // Zero writes: the local row is untouched until applyImport.
    expect((await db.articles.get("art-meta"))?.revision).toBe(1);
  });

  it("same id+revision+hash with a one-side-only readerPublishedAt difference → a metadata conflict (NOT the identical calm no-op — D17-11 covers every override key)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-meta-date",
        readerPublishedAt: "2024-03-05T12:00:00.000Z",
      }),
    );

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-meta-date" })], // NO override keys
    });
    const preview = await detectImportPreview(bundle);

    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]?.kind).toBe("article-metadata-override");
    expect(preview.conflicts[0]?.sampleIds).toContain("art-meta-date");
    // Skip (default) keeps the local row — including its local override.
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.articlesToWrite).toHaveLength(0);
    expect((await db.articles.get("art-meta-date"))?.readerPublishedAt).toBe(
      "2024-03-05T12:00:00.000Z",
    );
  });

  it("incoming revision+1 wins + the id in metadataTakeIncoming → the incoming row wins whole (no merge)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-meta", readerTitle: "Local Name" }));

    const incoming = sampleArticle({
      id: "art-meta",
      revision: 2,
      readerTitle: "Incoming Name",
    });
    const bundle = sampleBundle({ articles: [incoming] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-revision": "overwrite" },
      false,
      { metadataTakeIncoming: new Set(["art-meta"]) },
    );

    expect(plan.articlesToWrite).toEqual([incoming]);
  });

  it("divergence overwrite + keep-local → the same merge rule: local overrides survive the content replacement (D17-10)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-meta", readerTitle: "Local Name" }));

    const incoming = sampleArticle({
      id: "art-meta",
      revision: 1,
      provenance: {
        sourceUrl: "https://example.com/article",
        title: "Sample Article",
        author: "An Author",
        retrievedAt: "2026-08-11T00:00:00.000Z",
        originalHtmlHash: "sha256:" + "b".repeat(64), // diverged content
      },
      readerTitle: "Incoming Name",
    });
    const bundle = sampleBundle({ articles: [incoming] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-content-divergence": "overwrite" },
      false,
    );

    expect(plan.articlesToWrite).toHaveLength(1);
    const winner = plan.articlesToWrite[0]!;
    expect(winner.provenance.originalHtmlHash).toBe(incoming.provenance.originalHtmlHash);
    expect(winner.readerTitle).toBe("Local Name"); // keep-local merge, not incoming's
  });

  it("per-kind overwrite on article-metadata-override is the honest bulk take-incoming: every metadata-conflicted article is taken (Rule 2 — the offered select must do what it says)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(sampleArticle({ id: "art-a", readerTitle: "Local A" }));
    await db.articles.put(sampleArticle({ id: "art-b", readerTitle: "Local B" }));

    const incomingA = sampleArticle({ id: "art-a", readerTitle: "New A" });
    const incomingB = sampleArticle({ id: "art-b", readerTitle: "New B" });
    const bundle = sampleBundle({ articles: [incomingA, incomingB] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      withMetadataOverride(ALL_SKIP, "overwrite"),
      false,
    );

    expect(plan.articlesToWrite).toEqual([incomingA, incomingB]);
    expect(plan.skipped.articles).toBe(0);
  });
});

// ── Issue #114 — the immutable addedAt survives import (Recently added) ─────

describe("addedAt across the import plan (issue #114 — the date survives export/import)", () => {
  it("a new dated article keeps its bundle addedAt — the round-trip stamp is never dropped or re-stamped", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const dated = sampleArticle({
      id: "art-dated",
      addedAt: "2026-09-10T08:30:00.000Z",
    });
    const bundle = sampleBundle({ articles: [dated] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(plan.articlesToWrite).toEqual([dated]);
    expect(plan.articlesToWrite[0]?.addedAt).toBe("2026-09-10T08:30:00.000Z");
  });

  it("a new stamp-less article (a legacy export) stays undated — no historical date is invented", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const legacy = sampleArticle({ id: "art-legacy" }); // no addedAt
    const bundle = sampleBundle({ articles: [legacy] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);

    expect(plan.articlesToWrite).toEqual([legacy]);
    expect(plan.articlesToWrite[0]?.addedAt).toBeUndefined();
  });

  it("article-revision overwrite with a stamp-less incoming row → the winner keeps the LOCAL addedAt (library history, not reader content)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-dated",
        revision: 1,
        addedAt: "2026-01-15T12:00:00.000Z",
      }),
    );

    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-dated", revision: 2 })], // no addedAt
    });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-revision": "overwrite" },
      false,
    );

    expect(plan.articlesToWrite).toHaveLength(1);
    expect(plan.articlesToWrite[0]?.revision).toBe(2); // incoming content won
    expect(plan.articlesToWrite[0]?.addedAt).toBe("2026-01-15T12:00:00.000Z"); // …the local date survives
  });

  it("article-revision overwrite with BOTH rows dated → the incoming stamp wins (the round-trip truth)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-dated",
        revision: 1,
        addedAt: "2026-01-15T12:00:00.000Z",
      }),
    );

    const bundle = sampleBundle({
      articles: [
        sampleArticle({ id: "art-dated", revision: 2, addedAt: "2026-09-01T00:00:00.000Z" }),
      ],
    });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-revision": "overwrite" },
      false,
    );

    expect(plan.articlesToWrite[0]?.addedAt).toBe("2026-09-01T00:00:00.000Z");
  });

  it("metadata-only take-incoming with a stamp-less incoming row → the written row keeps the LOCAL addedAt (never demoted to undated)", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { db } = await loadDb();
    await db.articles.put(
      sampleArticle({
        id: "art-meta",
        readerTitle: "Local Name",
        addedAt: "2026-02-20T00:00:00.000Z",
      }),
    );

    const incoming = sampleArticle({ id: "art-meta" }); // no addedAt, no overrides
    const bundle = sampleBundle({ articles: [incoming] });
    const preview = await detectImportPreview(bundle);

    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false, {
      metadataTakeIncoming: new Set(["art-meta"]),
    });

    expect(plan.articlesToWrite).toHaveLength(1);
    expect(plan.articlesToWrite[0]?.readerTitle).toBeUndefined(); // the explicit override removal still applies
    expect(plan.articlesToWrite[0]?.addedAt).toBe("2026-02-20T00:00:00.000Z");
  });
});

// ── Issue #144: another device's ingest of the same address ─────────────────
// Same id, same per-device revision number, different words. Import must
// classify it as content divergence (the reader's choice), and a position
// saved against the text this device does NOT keep must never replace the
// local one: its offsets name other words.
describe("#144 — the same revision number over a different ingest", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  /** The other device's copy of art-local: same id and revision, different
   * words and source hash. */
  function otherIngest(): CanonicalArticle {
    return sampleArticle({
      id: "art-local",
      revision: 1,
      provenance: {
        sourceUrl: "https://example.com/article",
        title: "Sample Article",
        author: "An Author",
        retrievedAt: "2026-08-20T00:00:00.000Z",
        originalHtmlHash: "sha256:" + "b".repeat(64),
      },
      blocks: [
        {
          kind: "paragraph",
          content: [{ text: "The page was rewritten before this copy was saved.", marks: [] }],
        },
      ],
    });
  }

  /** The other device's position on its copy, newer than the local one. */
  async function otherPosition(): Promise<LocationRecord> {
    const { textIdOf } = await import("../../../src/content/sameText");
    return sampleLocation({
      articleId: "art-local",
      revision: 1,
      graphemeOffset: 30,
      savedAt: "2026-08-20T12:00:00.000Z",
      textId: textIdOf(otherIngest()),
    });
  }

  it("classifies different words at the same revision as content divergence, not a revision conflict", async () => {
    const { detectImportPreview } = await loadConflicts();
    await seedLocalConflictSurface();
    const preview = await detectImportPreview(sampleBundle({ articles: [otherIngest()] }));
    expect(preview.conflicts.find((c) => c.kind === "article-content-divergence")?.count).toBe(1);
    expect(preview.conflicts.find((c) => c.kind === "article-revision")).toBeUndefined();
  });

  it("never lets a position on the skipped copy replace the local one, even when newer under overwrite", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();
    const bundle = sampleBundle({ articles: [otherIngest()], locations: [await otherPosition()] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, location: "overwrite" },
      false,
    );
    expect(plan.articlesToWrite).toEqual([]);
    expect(plan.locationsToWrite).toEqual([]);
    expect(plan.skipped.locations).toBe(1);
  });

  it("takes the newer position with its copy when the reader takes the incoming article", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();
    const incoming = await otherPosition();
    const bundle = sampleBundle({ articles: [otherIngest()], locations: [incoming] });
    const preview = await detectImportPreview(bundle);
    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, "article-content-divergence": "overwrite", location: "overwrite" },
      false,
    );
    expect(plan.articlesToWrite.map((a) => a.id)).toEqual(["art-local"]);
    expect(plan.locationsToWrite).toEqual([incoming]);
  });
});

// ── #144 follow-up: a legacy position whose text the bundle can't name ──────
//
// Import stamps a legacy record with the textId of the article it travelled
// with (stampLegacyTextIds), but only when that article is at the record's
// revision. A legacy position at another revision has no text in the bundle
// to identify, and a position has no quote to re-match, so it is refused and
// the preview says so — never written to be trusted by revision alone.
describe("#144 follow-up — legacy positions the bundle can't identify", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  /** A legacy (no textId) position at revision 1, riding a bundle whose
   * article is at revision 2 — its text is nowhere in the bundle. */
  function strandedBundle(): ExportBundle {
    return sampleBundle({
      articles: [sampleArticle({ id: "art-theirs", revision: 2 })],
      locations: [sampleLocation({ articleId: "art-theirs", revision: 1 })],
    });
  }

  it("refuses it in the plan and counts it in the preview", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const bundle = strandedBundle();
    const preview = await detectImportPreview(bundle);
    expect(preview.unverifiedLocations).toBe(1);
    expect(preview.added.locations).toBe(0);
    expect(preview.conflicts.find((c) => c.kind === "location")).toBeUndefined();
    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, location: "overwrite" },
      false,
    );
    expect(plan.locationsToWrite).toEqual([]);
    expect(plan.skipped.locations).toBe(1);
  });

  it("refuses it even when it would collide with a local position", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    await seedLocalConflictSurface();
    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-local", revision: 2 })],
      locations: [
        sampleLocation({
          articleId: "art-local",
          revision: 1,
          savedAt: "2026-12-01T00:00:00.000Z",
        }),
      ],
    });
    const preview = await detectImportPreview(bundle);
    expect(preview.unverifiedLocations).toBe(1);
    expect(preview.conflicts.find((c) => c.kind === "location")).toBeUndefined();
    const plan = await resolveImportPlan(
      bundle,
      preview,
      { ...ALL_SKIP, location: "overwrite" },
      false,
    );
    expect(plan.locationsToWrite).toEqual([]);
  });

  it("still imports a legacy position riding its article at the same revision", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-theirs", revision: 1 })],
      locations: [sampleLocation({ articleId: "art-theirs", revision: 1 })],
    });
    const preview = await detectImportPreview(bundle);
    expect(preview.unverifiedLocations).toBe(0);
    expect(preview.added.locations).toBe(1);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.locationsToWrite).toHaveLength(1);
  });

  it("still imports a legacy position on a bundled fixture at its revision", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const fixture = libraryFixtures[0]!;
    const bundle = sampleBundle({
      locations: [sampleLocation({ articleId: fixture.id, revision: fixture.revision })],
    });
    const preview = await detectImportPreview(bundle);
    expect(preview.unverifiedLocations).toBe(0);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.locationsToWrite).toHaveLength(1);
  });

  it("still imports a position that carries its own textId", async () => {
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const bundle = sampleBundle({
      articles: [sampleArticle({ id: "art-theirs", revision: 2 })],
      locations: [sampleLocation({ articleId: "art-theirs", revision: 1, textId: "t1-abc" })],
    });
    const preview = await detectImportPreview(bundle);
    expect(preview.unverifiedLocations).toBe(0);
    const plan = await resolveImportPlan(bundle, preview, ALL_SKIP, false);
    expect(plan.locationsToWrite).toHaveLength(1);
  });
});
