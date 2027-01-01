// Issue #134 — reprocessing and PDF outline chapter evidence
// (ingestionMeta.outlineChapters, issue #121). Reprocessing RE-DERIVES
// ingestion evidence: the new revision carries the fresh ingest's
// ingestionMeta wholesale (adoptCandidate), never the saved record's. So the
// fresh outline lands, and a stale saved outline cannot leak into a revision
// whose fresh ingest found none.
//
// The UI routes PDF articles to their own repair flow (pdfRepairStore), but
// previewReprocess/applyReprocess are source-agnostic, so the rule is pinned
// here at the store seam. Harness copied from reprocess-upload.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import {
  ArticleSchema,
  type CanonicalArticle,
  type OutlineChapter,
  type UnplacedOutlineEntry,
} from "../../../src/content/schema";
import type { IngestionSuccess } from "../../../src/ingestion/IngestionClient";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange });

const heading = (text: string) => ({
  kind: "heading" as const,
  level: 2,
  content: [{ text, marks: [] }],
});
const para = (text: string) => ({ kind: "paragraph" as const, content: [{ text, marks: [] }] });

const STALE = [
  { blockIndex: 0, title: "Old Letters" },
  { blockIndex: 2, title: "Old Feature" },
];
const FRESH = [
  { blockIndex: 0, title: "Letters" },
  { blockIndex: 2, title: "The Long Feature" },
  { blockIndex: 4, title: "Reviews" },
];

const saved = ArticleSchema.parse({
  id: "pdf-issue-0123456789ab",
  revision: 1,
  lang: "en",
  provenance: {
    title: "Magazine Issue",
    retrievedAt: "2026-11-01T00:00:00Z",
    originalHtmlHash: "sha256:pdf-bytes",
  },
  blocks: [
    heading("Old Letters"),
    para("Readers write in."),
    heading("Old Feature"),
    para("The feature begins."),
  ],
  ingestionMeta: {
    source: "pdf",
    origin: "upload",
    originalHtmlHash: "sha256:pdf-bytes",
    extractionConfidence: "high",
    outlineChapters: STALE,
    unplacedOutlineEntries: [{ title: "Old Back Cover", depth: 0 }],
  },
  addedAt: "2026-11-01T00:00:00Z",
});

function freshIngest(
  outlineChapters: OutlineChapter[] | undefined,
  unplacedOutlineEntries?: UnplacedOutlineEntry[],
): IngestionSuccess {
  const {
    outlineChapters: _saved,
    unplacedOutlineEntries: _savedUnplaced,
    ...meta
  } = saved.ingestionMeta!;
  void _saved;
  void _savedUnplaced;
  const article: CanonicalArticle = ArticleSchema.parse({
    ...saved,
    addedAt: undefined,
    id: "pdf-issue-fresh",
    provenance: { ...saved.provenance, retrievedAt: "2026-12-01T00:00:00Z" },
    blocks: [
      heading("Letters"),
      para("Readers write in."),
      heading("The Long Feature"),
      para("The feature begins."),
      heading("Reviews"),
      para("Books of the month."),
    ],
    ingestionMeta: {
      ...meta,
      ...(outlineChapters !== undefined ? { outlineChapters } : {}),
      ...(unplacedOutlineEntries !== undefined ? { unplacedOutlineEntries } : {}),
    },
  });
  return { article, confidence: { state: "confident" }, assets: [] };
}

beforeEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.open();
  await db.articles.put(saved);
});

afterEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.delete();
});

describe("reprocessing and PDF outline chapters (issue #134)", () => {
  it("takes the fresh ingest's outline chapters, not the saved ones", async () => {
    const { previewReprocess, applyReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const { db } = await import("../../../src/persistence/db");

    const preview = await previewReprocess(saved.id, freshIngest(FRESH));
    expect(preview.proposed.ingestionMeta?.outlineChapters).toEqual(FRESH);
    await applyReprocess(preview, { acceptConsequences: true });

    const after = ArticleSchema.parse(await db.articles.get(saved.id));
    expect(after.revision).toBe(2);
    expect(after.ingestionMeta?.outlineChapters).toEqual(FRESH);
  });

  it("drops stale saved chapters when the fresh ingest found no outline", async () => {
    const { previewReprocess, applyReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const { db } = await import("../../../src/persistence/db");

    const preview = await previewReprocess(saved.id, freshIngest(undefined));
    await applyReprocess(preview, { acceptConsequences: true });

    const after = ArticleSchema.parse(await db.articles.get(saved.id));
    expect(after.revision).toBe(2);
    expect(Object.keys(after.ingestionMeta ?? {})).not.toContain("outlineChapters");
  });

  it("takes the fresh ingest's unplaced outline entries and drops stale ones (issue #191)", async () => {
    const { previewReprocess, applyReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const { db } = await import("../../../src/persistence/db");

    const fresh = [{ title: "Back Cover", depth: 0 }];
    const preview = await previewReprocess(saved.id, freshIngest(FRESH, fresh));
    expect(preview.proposed.ingestionMeta?.unplacedOutlineEntries).toEqual(fresh);
    await applyReprocess(preview, { acceptConsequences: true });
    const after = ArticleSchema.parse(await db.articles.get(saved.id));
    expect(after.ingestionMeta?.unplacedOutlineEntries).toEqual(fresh);

    // A fresh ingest that placed every entry records none.
    const placed = await previewReprocess(saved.id, freshIngest(FRESH));
    expect(Object.keys(placed.proposed.ingestionMeta ?? {})).not.toContain(
      "unplacedOutlineEntries",
    );
  });
});

describe("reprocessing and each block's page (issue #234)", () => {
  it("takes the fresh ingest's block pages, and gives a legacy article its first", async () => {
    const { previewReprocess } = await import("../../../src/persistence/reprocessStore");
    // `saved` predates #234 and has no page evidence; the fresh ingest does.
    expect(Object.keys(saved.ingestionMeta!)).not.toContain("blockPages");
    const fresh = freshIngest(FRESH);
    const withPages = ArticleSchema.parse({
      ...fresh.article,
      ingestionMeta: { ...fresh.article.ingestionMeta, blockPages: [1, 1, 2, 2, 3, 3] },
    });
    const preview = await previewReprocess(saved.id, { ...fresh, article: withPages });
    expect(preview.proposed.ingestionMeta?.blockPages).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it("never carries saved block pages the fresh ingest no longer has", async () => {
    const { previewReprocess } = await import("../../../src/persistence/reprocessStore");
    const { db } = await import("../../../src/persistence/db");
    await db.articles.put({
      ...saved,
      ingestionMeta: { ...saved.ingestionMeta!, blockPages: [9, 9, 9, 9] },
    });
    const preview = await previewReprocess(saved.id, freshIngest(FRESH));
    expect(Object.keys(preview.proposed.ingestionMeta ?? {})).not.toContain("blockPages");
  });
});
