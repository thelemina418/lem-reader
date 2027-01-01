// tests/unit/portability/outline-chapters-roundtrip.test.ts
// Issue #134 — PDF outline chapter evidence (ingestionMeta.outlineChapters,
// issue #121) survives a versioned backup: export → fresh library → import →
// read back. An article that never had the key round-trips with the key
// ABSENT (not present-but-undefined), so legacy and non-PDF rows stay as they
// were.
//
// Pipeline under test (the real seams, no mocks), copied from
// added-at-roundtrip.test.ts:
//   save (DexieLibrarySource.save) → buildBundle → validateBundle →
//   resolveImportPlan → applyImport → dexieLibrarySource.open.
import { beforeEach, describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import { deriveWorkStructure, structureSourceOf } from "../../../src/content/structure";
import type { z } from "zod";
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

async function loadLibrarySource() {
  return await import("../../../src/ingestion/LibrarySource");
}
async function loadService() {
  return await import("../../../src/portability/ExportImportService");
}
async function loadConflicts() {
  return await import("../../../src/portability/conflicts");
}

type ArticleInput = z.input<typeof ArticleSchema>;

const heading = (text: string) => ({
  kind: "heading" as const,
  level: 2,
  content: [{ text, marks: [] }],
});
const para = (text: string) => ({ kind: "paragraph" as const, content: [{ text, marks: [] }] });

const OUTLINE = [
  { blockIndex: 0, title: "Letters" },
  { blockIndex: 2, title: "The Long Feature" },
];
// Issue #191 — the entries that placed nowhere ride the same row.
const UNPLACED = [{ title: "Back Cover", depth: 0 }];

function pdfIssue(): CanonicalArticle {
  return ArticleSchema.parse({
    id: "pdf-issue-0123456789ab",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Magazine Issue",
      retrievedAt: "2026-11-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "d".repeat(64),
    },
    blocks: [
      heading("Letters"),
      para("Readers write in."),
      heading("The Long Feature"),
      para("The feature begins."),
    ],
    footnotes: [],
    ingestionMeta: {
      source: "pdf",
      origin: "upload",
      originalHtmlHash: "sha256:" + "d".repeat(64),
      extractionConfidence: "high",
      extractionWarnings: [],
      outlineChapters: OUTLINE,
      unplacedOutlineEntries: UNPLACED,
    },
  } satisfies ArticleInput);
}

function urlArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: "art-no-outline",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/no-outline",
      title: "No Outline",
      retrievedAt: "2026-11-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "e".repeat(64),
    },
    blocks: [para("A plain web article.")],
    footnotes: [],
    ingestionMeta: {
      source: "url",
      origin: "url",
      sourceUrl: "https://example.com/no-outline",
      originalHtmlHash: "sha256:" + "e".repeat(64),
      fetchedAt: "2026-11-01T00:00:00.000Z",
      extractionConfidence: "high",
      extractionWarnings: [],
    },
  } satisfies ArticleInput);
}

const ALL_SKIP = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": "skip",
  location: "skip",
} as const;

describe("outlineChapters survive export → import (issue #134)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("re-lands a PDF's outline chapters unchanged and keeps the key absent where it never was", async () => {
    // ── Device A. ──
    const { dexieLibrarySource } = await loadLibrarySource();
    const { buildBundle } = await loadService();
    const pdf = pdfIssue();
    const plain = urlArticle();
    await dexieLibrarySource.save(pdf);
    await dexieLibrarySource.save(plain);
    const { bytes } = await buildBundle();

    // ── Device B: a fresh library imports the bundle. ──
    await wipeDatabase();
    const { validateBundle, applyImport } = await loadService();
    const { detectImportPreview, resolveImportPlan } = await loadConflicts();
    const { dexieLibrarySource: freshSource } = await loadLibrarySource();

    const validation = await validateBundle(
      new File([new Uint8Array(bytes)], "lem-reader-bundle.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const inBundle = new Map(validation.bundle.articles.map((a) => [a.id, a]));
    expect(inBundle.get(pdf.id)?.ingestionMeta?.outlineChapters).toEqual(OUTLINE);
    expect(inBundle.get(pdf.id)?.ingestionMeta?.unplacedOutlineEntries).toEqual(UNPLACED);
    expect(Object.keys(inBundle.get(plain.id)?.ingestionMeta ?? {})).not.toContain(
      "outlineChapters",
    );

    const preview = await detectImportPreview(validation.bundle);
    const plan = await resolveImportPlan(
      validation.bundle,
      preview,
      ALL_SKIP,
      false,
      undefined,
      validation.assets,
    );
    await applyImport(plan);

    const importedPdf = await freshSource.open(pdf.id);
    expect(importedPdf?.ingestionMeta?.outlineChapters).toEqual(OUTLINE);
    expect(importedPdf?.ingestionMeta?.unplacedOutlineEntries).toEqual(UNPLACED);
    // The evidence still yields the same chapters on the new device.
    expect(deriveWorkStructure(structureSourceOf(importedPdf!))).toEqual(
      deriveWorkStructure(structureSourceOf(pdf)),
    );

    const importedPlain = await freshSource.open(plain.id);
    expect(importedPlain?.ingestionMeta).toBeDefined();
    expect(Object.keys(importedPlain!.ingestionMeta!)).not.toContain("outlineChapters");
    expect(Object.keys(importedPlain!.ingestionMeta!)).not.toContain("unplacedOutlineEntries");
  });
});
