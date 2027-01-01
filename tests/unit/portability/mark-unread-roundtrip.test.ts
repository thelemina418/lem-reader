// tests/unit/portability/mark-unread-roundtrip.test.ts
// Issue #259 (CONTEXT.md "Mark unread") — a reading marked unread travels
// like any reading-state change. The bundle (v20) carries the completion
// row's `markedUnreadAt` stamp and the reset place (offset 0, a fresh
// savedAt); a fresh library re-lands both, so the reading stays unread
// there. On a merge the LATER stamp survives whichever row wins the
// newest-signal rule, and the reset place is newer than an older backup's
// position, so the backup cannot revive the place.
//
// Harness: tests/unit/portability/collections-roundtrip.spec.ts
// (fake-indexeddb via Dexie.dependencies at module top-level, wipeDatabase
// beforeEach, lazy module imports).
import { beforeEach, describe, expect, it } from "vitest";
import { zipSync, unzipSync, strFromU8 } from "fflate";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import {
  ArticleSchema,
  CompletionRecordSchema,
  LocationRecordSchema,
} from "../../../src/content/schema";
import type { CanonicalArticle, CompletionRecord } from "../../../src/content/schema";
import type { Overrides } from "../../../src/portability/conflicts";
import { computeManifest } from "../../../src/portability/manifest";
import { BUNDLE_WRITER_VERSION } from "../../../src/portability/bundle";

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
const loadDb = () => import("../../../src/persistence/db");

const article = (): CanonicalArticle =>
  ArticleSchema.parse({
    id: "art-mark-unread01",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/mark-unread",
      title: "Begun Then Unread",
      retrievedAt: "2026-10-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "6".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Some words to read.", marks: [] }] }],
    footnotes: [],
  });

const preferences = {
  schemaVersion: 2 as const,
  font: "serif" as const,
  size: 18 as const,
  measure: 58 as const,
  spacing: "comfortable" as const,
  theme: "paper" as const,
  appearance: "light" as const,
  readingMode: "paginated" as const,
};

const OVERWRITE: Overrides = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": "skip",
  location: "overwrite",
};

const row = (over: Partial<CompletionRecord>): CompletionRecord =>
  CompletionRecordSchema.parse({
    schemaVersion: 1,
    targetKey: "article:art-mark-unread01",
    target: { kind: "article", articleId: "art-mark-unread01" },
    finished: false,
    source: "reader",
    updatedAt: "2026-10-05T00:00:00.000Z",
    ...over,
  });

/** A current-version bundle file with the given completion + location rows. */
async function bundleFile(payload: {
  completions?: CompletionRecord[];
  locations?: unknown[];
}): Promise<File> {
  const { ExportBundleSchema } = await import("../../../src/portability/bundle");
  const bundle = ExportBundleSchema.parse({
    schemaVersion: BUNDLE_WRITER_VERSION,
    exportedAt: "2026-10-10T12:00:00.000Z",
    appVersion: "test",
    articles: [JSON.parse(JSON.stringify(article()))],
    locations: payload.locations ?? [],
    highlights: [],
    notes: [],
    preferences,
    fixtureIds: [],
    books: [],
    assets: [],
    readingSessions: [],
    subscriptions: [],
    articleNotes: [],
    starterRemoved: true,
    collections: [],
    completions: payload.completions ?? [],
    collectionActiveEntries: [],
    corrections: [],
    keptFiles: [],
  });
  const manifest = await computeManifest(bundle);
  return new File(
    [
      zipSync({
        "bundle.json": new TextEncoder().encode(JSON.stringify(bundle)),
        "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)),
      }),
    ],
    "x.zip",
  );
}

async function importFile(file: File) {
  const { validateBundle, applyImport } = await loadService();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const validated = await validateBundle(file);
  if (!validated.ok) throw new Error(`bundle invalid: ${JSON.stringify(validated.refusal)}`);
  const preview = await detectImportPreview(validated.bundle, []);
  const plan = await resolveImportPlan(validated.bundle, preview, OVERWRITE, false);
  await applyImport(plan);
  return plan;
}

describe("Mark unread export/import (issue #259)", () => {
  beforeEach(wipeDatabase);

  it("round-trips the Mark unread stamp and the reset place onto a fresh library", async () => {
    const { db } = await loadDb();
    const { markArticleUnread } = await import("../../../src/persistence/markUnread");
    const { buildBundle, validateBundle } = await loadService();
    await db.articles.put(article());
    await db.location.put(
      LocationRecordSchema.parse({
        schemaVersion: 1,
        articleId: "art-mark-unread01",
        revision: 1,
        graphemeOffset: 9,
        savedAt: "2026-10-01T00:00:00.000Z",
      }),
    );
    await markArticleUnread("art-mark-unread01", new Date("2026-10-06T00:00:00.000Z"));
    const marked = await db.completions.get("article:art-mark-unread01");
    expect(marked?.markedUnreadAt).toBe("2026-10-06T00:00:00.000Z");

    const entries = unzipSync((await buildBundle()).bytes);
    const json = JSON.parse(strFromU8(entries["bundle.json"]!)) as {
      schemaVersion: number;
      completions: CompletionRecord[];
    };
    expect(json.schemaVersion).toBe(21);
    expect(json.completions[0]?.markedUnreadAt).toBe("2026-10-06T00:00:00.000Z");

    await db.articles.clear();
    await db.location.clear();
    await db.completions.clear();
    const validated = await validateBundle(new File([zipSync(entries)], "x.zip"));
    expect(validated.ok).toBe(true);
    await importFile(new File([zipSync(entries)], "x.zip"));

    expect(await db.completions.get("article:art-mark-unread01")).toEqual(marked);
    const [place] = await db.location.toArray();
    expect(place?.graphemeOffset).toBe(0);
    expect(place?.savedAt).toBe("2026-10-06T00:00:00.000Z");
  });

  it("an older backup's position never revives the place a Mark unread reset", async () => {
    const { db } = await loadDb();
    const { markArticleUnread } = await import("../../../src/persistence/markUnread");
    await db.articles.put(article());
    await db.location.put({
      schemaVersion: 1,
      articleId: "art-mark-unread01",
      revision: 1,
      graphemeOffset: 9,
      savedAt: "2026-10-01T00:00:00.000Z",
    });
    await markArticleUnread("art-mark-unread01", new Date("2026-10-06T00:00:00.000Z"));
    await importFile(
      await bundleFile({
        locations: [
          {
            schemaVersion: 1,
            articleId: "art-mark-unread01",
            revision: 1,
            graphemeOffset: 9,
            savedAt: "2026-10-02T00:00:00.000Z",
          },
        ],
      }),
    );
    const [place] = await db.location.toArray();
    expect(place?.graphemeOffset).toBe(0);
  });

  it("a newer incoming row without a stamp wins but keeps the local stamp", async () => {
    const { db } = await loadDb();
    await db.articles.put(article());
    await db.completions.put(
      row({ updatedAt: "2026-10-05T00:00:00.000Z", markedUnreadAt: "2026-10-05T00:00:00.000Z" }),
    );
    const plan = await importFile(
      await bundleFile({
        completions: [row({ finished: true, updatedAt: "2026-10-07T00:00:00.000Z" })],
      }),
    );
    expect(plan.completionsToWrite).toHaveLength(1);
    const merged = await db.completions.get("article:art-mark-unread01");
    expect(merged?.finished).toBe(true);
    expect(merged?.updatedAt).toBe("2026-10-07T00:00:00.000Z");
    expect(merged?.markedUnreadAt).toBe("2026-10-05T00:00:00.000Z");
  });

  it("an older incoming row with a later stamp leaves the local row standing, gaining the stamp", async () => {
    const { db } = await loadDb();
    await db.articles.put(article());
    await db.completions.put(row({ finished: true, updatedAt: "2026-10-09T00:00:00.000Z" }));
    await importFile(
      await bundleFile({
        completions: [
          row({
            updatedAt: "2026-10-08T00:00:00.000Z",
            markedUnreadAt: "2026-10-08T00:00:00.000Z",
          }),
        ],
      }),
    );
    const merged = await db.completions.get("article:art-mark-unread01");
    expect(merged?.finished).toBe(true);
    expect(merged?.updatedAt).toBe("2026-10-09T00:00:00.000Z");
    expect(merged?.markedUnreadAt).toBe("2026-10-08T00:00:00.000Z");
  });

  it("an incoming row with an earlier stamp changes nothing", async () => {
    const { db } = await loadDb();
    await db.articles.put(article());
    const local = row({
      updatedAt: "2026-10-09T00:00:00.000Z",
      markedUnreadAt: "2026-10-09T00:00:00.000Z",
    });
    await db.completions.put(local);
    const plan = await importFile(
      await bundleFile({
        completions: [
          row({
            updatedAt: "2026-10-03T00:00:00.000Z",
            markedUnreadAt: "2026-10-03T00:00:00.000Z",
          }),
        ],
      }),
    );
    expect(plan.completionsToWrite).toEqual([]);
    expect(await db.completions.get("article:art-mark-unread01")).toEqual(local);
  });

  it("a v19 bundle (no stamps) still imports", async () => {
    const { ExportBundleSchema } = await import("../../../src/portability/bundle");
    const parsed = ExportBundleSchema.safeParse({
      ...JSON.parse(
        strFromU8(
          unzipSync(new Uint8Array(await (await bundleFile({})).arrayBuffer()))["bundle.json"]!,
        ),
      ),
      schemaVersion: 19,
    });
    expect(parsed.success).toBe(true);
  });
});
