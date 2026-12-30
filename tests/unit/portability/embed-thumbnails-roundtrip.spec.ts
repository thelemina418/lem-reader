// tests/unit/portability/embed-thumbnails-roundtrip.spec.ts
// Spec #81 / issue #86 — embed card thumbnails are stored assets, so they
// leave and re-enter the device exactly as figure images do: exported as
// asset entries, restored on import, and a missing one is caught by the
// same no-broken-refs gate that catches a missing figure image. Harness is
// bundle-v4.spec.ts's (fake-indexeddb via Dexie.dependencies, Node Blob,
// lazy module imports).
import { beforeEach, describe, expect, it } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import type { Overrides } from "../../../src/portability/conflicts";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";

// Dexie 4 captures `indexedDB` + `IDBKeyRange` on `Dexie.dependencies` at
// dexie-module-load time — the documented Dexie + Node test pattern.
Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

// Blob-fidelity harness (20-03 discipline — assets-cascade.spec.ts L40-52):
// Node's Blob IS a host object to the global structuredClone fake-indexeddb
// uses, so seeded asset rows survive the Dexie round-trip for the writer's
// row.data.arrayBuffer() read.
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

// Lazy imports — the modules under test must see a populated
// Dexie.dependencies + the Node Blob global at module-body time.
async function loadService() {
  return await import("../../../src/portability/ExportImportService");
}
async function loadConflicts() {
  return await import("../../../src/portability/conflicts");
}
async function loadDb() {
  return await import("../../../src/persistence/db");
}

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const CARD_ARTICLE_ID = "art-card-thumb-rt01";
const THUMB_ASSET_ID = "img-abcdef012345";
const FIGURE_ARTICLE_ID = "art-figure-rt09";
const FIGURE_ASSET_ID = "img-0123456789ab";

const provenance = (title: string) => ({
  title,
  retrievedAt: "2026-08-31T00:00:00.000Z",
  originalHtmlHash: "sha256:" + "e".repeat(64),
});
const prose = {
  kind: "paragraph" as const,
  content: [{ text: "A paragraph precedes the media so anchors resolve.", marks: [] }],
};

function cardArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: CARD_ARTICLE_ID,
    revision: 1,
    lang: "en",
    provenance: provenance("Card Thumbnail Round Trip"),
    blocks: [
      prose,
      {
        kind: "embed-card",
        embedKind: "video",
        provider: { id: "youtube", name: "YouTube" },
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        title: [{ text: "A captured talk", marks: [] }],
        thumbnail: {
          src: `asset:${THUMB_ASSET_ID}`,
          originalSrc: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          alt: "",
          width: 1,
          height: 1,
        },
        capture: "captured",
      },
    ],
    footnotes: [],
  });
}

function figureArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: FIGURE_ARTICLE_ID,
    revision: 1,
    lang: "en",
    provenance: provenance("Figure Companion"),
    blocks: [
      prose,
      {
        kind: "figure",
        alt: "A tiny square",
        src: `asset:${FIGURE_ASSET_ID}`,
        width: 1,
        height: 1,
        caption: [],
      },
    ],
    footnotes: [],
  });
}

async function seedAsset(articleId: string, assetId: string): Promise<Uint8Array> {
  const { db } = await loadDb();
  const bytes = new Uint8Array(Buffer.from(TINY_PNG_BASE64, "base64"));
  await db.assets.put({
    articleId,
    assetId,
    contentType: "image/png",
    byteLength: bytes.byteLength,
    data: new Blob([bytes], { type: "image/png" }),
    createdAt: "2026-08-31T00:00:00.000Z",
  });
  return bytes;
}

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

/** Export the current library, wipe the device, and import the bundle. */
async function exportWipeImport() {
  const { buildBundle, validateBundle, applyImport } = await loadService();
  const { detectImportPreview, resolveImportPlan } = await loadConflicts();
  const bytes = (await buildBundle()).bytes;
  await wipeDatabase();
  const result = await validateBundle(new File([new Uint8Array(bytes)], "x.zip"));
  if (!result.ok) throw new Error(`bundle refused: ${JSON.stringify(result)}`);
  const preview = await detectImportPreview(result.bundle, result.assets);
  const plan = await resolveImportPlan(
    result.bundle,
    preview,
    ALL_SKIP,
    false,
    undefined,
    result.assets,
  );
  await applyImport(plan);
  return { preview, plan };
}

describe("embed card thumbnails round-trip through export/import (issue #86)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("a card's stored thumbnail is exported and restored byte-identical, still referenced", async () => {
    const { db } = await loadDb();
    await db.articles.put(cardArticle());
    const bytes = await seedAsset(CARD_ARTICLE_ID, THUMB_ASSET_ID);

    const { preview } = await exportWipeImport();
    expect(preview.danglingAssetArticles).toBe(0);

    const { db: after } = await loadDb();
    const article = await after.articles.get(CARD_ARTICLE_ID);
    expect(article).toEqual(cardArticle());
    const row = await after.assets.get([CARD_ARTICLE_ID, THUMB_ASSET_ID]);
    expect(row).toBeDefined();
    expect(new Uint8Array(await row!.data.arrayBuffer())).toEqual(bytes);
  });

  it("a missing thumbnail is detected on import exactly as a missing figure image is", async () => {
    const { db } = await loadDb();
    // Both articles reference an asset the library does not hold, so the
    // export carries neither.
    await db.articles.put(cardArticle());
    await db.articles.put(figureArticle());

    const { preview, plan } = await exportWipeImport();
    expect(preview.danglingAssetArticles).toBe(2);
    expect(plan.skipped.articles).toBe(2);
    const { db: after } = await loadDb();
    expect(await after.articles.get(CARD_ARTICLE_ID)).toBeUndefined();
    expect(await after.articles.get(FIGURE_ARTICLE_ID)).toBeUndefined();
  });
});
