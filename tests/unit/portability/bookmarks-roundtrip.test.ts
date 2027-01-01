// tests/unit/portability/bookmarks-roundtrip.test.ts
// Bookmarks and skipped sections (CONTEXT.md) travel in the backup (v21), and
// a backup written before either still opens.
import { beforeEach, describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ArticleSchema } from "../../../src/content/schema";
import type {
  BookmarkRecord,
  CanonicalArticle,
  HighlightRecord,
} from "../../../src/content/schema";
import type { Overrides, PerKindOverride } from "../../../src/portability/conflicts";
import { computeManifest } from "../../../src/portability/manifest";
import { ExportBundleSchema } from "../../../src/portability/bundle";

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

const loadService = () => import("../../../src/portability/ExportImportService");
const loadConflicts = () => import("../../../src/portability/conflicts");
const loadDb = async () => (await import("../../../src/persistence/db")).db;

const article = (): CanonicalArticle =>
  ArticleSchema.parse({
    id: "art-bookmarked",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/bookmarked",
      title: "Marked",
      retrievedAt: "2026-10-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "6".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Some words to read.", marks: [] }] }],
    footnotes: [],
  });

const bookmark = (over: Partial<BookmarkRecord> = {}): BookmarkRecord => ({
  schemaVersion: 1,
  id: "b1",
  articleId: "art-bookmarked",
  revision: 1,
  position: { start: 0, end: 19 },
  quote: { prefix: "", exact: "Some words to read.", suffix: "" },
  note: "Come back here",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...over,
});

const highlight: HighlightRecord = {
  schemaVersion: 1,
  id: "h1",
  articleId: "art-bookmarked",
  revision: 1,
  position: { start: 0, end: 19 },
  quote: { prefix: "", exact: "Some words to read.", suffix: "" },
  createdAt: "2026-12-01T00:00:00.000Z",
  tags: [],
  color: "default",
  skips: [{ start: 5, end: 10 }],
};

const overrides = (choice: PerKindOverride): Overrides => ({
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": choice,
  location: "skip",
});

async function exported(): Promise<Uint8Array> {
  return (await (await loadService()).buildBundle()).bytes;
}

async function importBytes(bytes: Uint8Array, choice: PerKindOverride = "skip") {
  const { validateBundle, applyImport } = await loadService();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const validated = await validateBundle(new File([new Uint8Array(bytes)], "x.zip"));
  if (!validated.ok) throw new Error(`refused: ${JSON.stringify(validated.refusal)}`);
  const preview = await detectImportPreview(validated.bundle, []);
  const plan = await resolveImportPlan(validated.bundle, preview, overrides(choice), false);
  await applyImport(plan);
  return { preview, plan };
}

describe("bookmarks and skipped sections in a backup", () => {
  beforeEach(wipeDatabase);

  it("both land on a fresh library as they were", async () => {
    const db = await loadDb();
    await db.articles.put(article());
    await db.bookmarks.put(bookmark());
    await db.highlights.put(highlight);
    const bytes = await exported();
    await Promise.all([db.articles.clear(), db.bookmarks.clear(), db.highlights.clear()]);

    const { preview } = await importBytes(bytes);
    expect(preview.incoming.bookmarks).toBe(1);
    expect(preview.added.bookmarks).toBe(1);
    expect(await db.bookmarks.toArray()).toEqual([bookmark()]);
    expect((await db.highlights.get("h1"))?.skips).toEqual([{ start: 5, end: 10 }]);
  });

  it("a bookmark already here is kept, replaced or doubled as chosen", async () => {
    const db = await loadDb();
    await db.articles.put(article());
    await db.bookmarks.put(bookmark());
    const bytes = await exported();
    await db.bookmarks.put(bookmark({ note: "Changed since" }));

    const skipped = await importBytes(bytes);
    expect(skipped.preview.conflicts.map((c) => [c.kind, c.count])).toContainEqual([
      "bookmark-id",
      1,
    ]);
    expect(skipped.plan.skipped.bookmarks).toBe(1);
    expect((await db.bookmarks.toArray()).map((b) => b.note)).toEqual(["Changed since"]);

    await importBytes(bytes, "keep-both");
    expect((await db.bookmarks.toArray()).map((b) => b.note).sort()).toEqual([
      "Changed since",
      "Come back here",
    ]);

    await importBytes(bytes, "overwrite");
    expect((await db.bookmarks.get("b1"))?.note).toBe("Come back here");
  });

  it("one whose reading is nowhere is left out and counted", async () => {
    const db = await loadDb();
    await db.articles.put(article());
    await db.bookmarks.put(bookmark({ articleId: "art-gone" }));
    const bytes = await exported();
    await db.bookmarks.clear();
    const { preview, plan } = await importBytes(bytes);
    expect(preview.detachedBookmarks).toBe(1);
    expect(plan.skipped.bookmarks).toBe(1);
    expect(await db.bookmarks.count()).toBe(0);
  });

  it("a backup from before bookmarks still opens; a tampered one doesn't", async () => {
    const db = await loadDb();
    await db.articles.put(article());
    await db.bookmarks.put(bookmark());
    const entries = unzipSync(await exported());
    const raw = JSON.parse(strFromU8(entries["bundle.json"]!)) as Record<string, unknown>;
    const { bookmarks: _bookmarks, ...older } = raw;
    const old = ExportBundleSchema.parse({ ...older, schemaVersion: 20 });
    const { bookmarks: _hash, ...blocks } = (await computeManifest(old)).blocks;
    const { validateBundle } = await loadService();
    const zip = (bundle: unknown, claimed: unknown) =>
      new File(
        [
          zipSync({
            "bundle.json": strToU8(JSON.stringify(bundle)),
            "manifest.json": strToU8(JSON.stringify({ algorithm: "sha256", blocks: claimed })),
          }) as Uint8Array<ArrayBuffer>,
        ],
        "x.zip",
      );
    expect((await validateBundle(zip(old, blocks))).ok).toBe(true);
    // The same missing hash on a current backup that has bookmarks.
    expect((await validateBundle(zip(raw, blocks))).ok).toBe(false);
  });
});
