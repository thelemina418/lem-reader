// tests/unit/portability/export-backup-count.test.ts
// Issue #156 — the export reports the back-up reminder's item count over
// exactly the rows it carried (articles other than the starter, highlights,
// highlight notes, article notes), so a finished export resets the reminder
// against what the file holds. Real seams, fake-indexeddb (the
// highlight-tags-roundtrip harness).
import { beforeEach, describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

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

function sampleArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: "art-backup-count",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/backup-count",
      title: "Backup Count Article",
      author: "An Author",
      retrievedAt: "2026-09-10T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "d".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Round trip body text.", marks: [] }] }],
    footnotes: [],
    ingestionMeta: {
      source: "url",
      origin: "url",
      sourceUrl: "https://example.com/backup-count",
      originalHtmlHash: "sha256:" + "d".repeat(64),
      fetchedAt: "2026-09-10T00:00:00.000Z",
      extractionConfidence: "high",
      extractionWarnings: [],
    },
  });
}

const TAGGED_HIGHLIGHT = {
  schemaVersion: 1 as const,
  id: "hl-tagged-1",
  articleId: "art-backup-count",
  revision: 1,
  position: { start: 0, end: 18 },
  quote: { prefix: "", exact: "Round trip body text.", suffix: "" },
  createdAt: "2026-09-10T00:00:00.000Z",
  tags: ["essays", "to-revisit"],
  // #118's field with its schema default — a parsed record always carries it.
  color: "default" as const,
};

const TAGGED_NOTE = {
  schemaVersion: 1 as const,
  id: "nt-tagged-1",
  highlightId: "hl-tagged-1",
  text: "The note shares the highlight's tags — none of its own.",
  updatedAt: "2026-09-10T00:00:00.000Z",
};

describe("buildBundle reports the back-up item count (issue #156)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("is zero for an empty library", async () => {
    const { buildBundle } = await import("../../../src/portability/ExportImportService");
    expect((await buildBundle()).backupItemCount).toBe(0);
  });

  it("counts the article, its highlight and the highlight's note", async () => {
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const { saveHighlight } = await import("../../../src/persistence/highlightsStore");
    const { saveNote } = await import("../../../src/persistence/notesStore");
    await dexieLibrarySource.save(sampleArticle());
    await saveHighlight(TAGGED_HIGHLIGHT);
    await saveNote(TAGGED_NOTE);
    const { buildBundle } = await import("../../../src/portability/ExportImportService");
    expect((await buildBundle()).backupItemCount).toBe(3);
  });
});
