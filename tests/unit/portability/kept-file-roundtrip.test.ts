// tests/unit/portability/kept-file-roundtrip.test.ts
// Issue #234 (ADR 0027) — a PDF kept for Printed pages is part of its
// article: it travels in export/import with the reader's printedPages and
// lastView choices and the article's page evidence (ingestionMeta.
// blockPages). A bundle that arrives without the file still lands the
// article (the device then says so and asks for the file); tampered bytes
// refuse as corrupted; and an identical local article adopts the choice
// with the file (a choice is gained on import, never lost).
//
// Pipeline under test (real seams, no mocks): save → buildBundle →
// validateBundle → resolveImportPlan → applyImport → read back.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { Blob as NodeBlob } from "node:buffer";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { bytesToBase64 } from "../../../src/ingestion/ingestCopy";
import { sha256Hex } from "../../../src/portability/manifest";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
// Node's Blob survives fake-indexeddb's structured clone (the
// assets-cascade Blob-fidelity note); a jsdom Blob would not.
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange, Blob: NodeBlob });

async function wipeDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

const PDF = new TextEncoder().encode("%PDF-1.4 the quarterly, as printed %%EOF");

async function fingerprintOf(bytes: Uint8Array): Promise<string> {
  return "sha256:" + (await sha256Hex(new TextEncoder().encode(bytesToBase64(bytes))));
}

async function pdfIssue(extra: Partial<CanonicalArticle> = {}): Promise<CanonicalArticle> {
  const hash = await fingerprintOf(PDF);
  return ArticleSchema.parse({
    id: "pdf-issue-0123456789ab",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Quarterly",
      retrievedAt: "2026-11-01T00:00:00.000Z",
      originalHtmlHash: hash,
    },
    blocks: [
      { kind: "paragraph", content: [{ text: "Cover lines.", marks: [] }] },
      { kind: "paragraph", content: [{ text: "The river story.", marks: [] }] },
    ],
    footnotes: [],
    ingestionMeta: {
      source: "pdf",
      origin: "upload",
      originalHtmlHash: hash,
      extractionConfidence: "high",
      extractionWarnings: [],
      blockPages: [1, 2],
    },
    ...extra,
  });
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

async function exportLibrary(article: CanonicalArticle, keep: boolean): Promise<Uint8Array> {
  const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
  const { keptFileRow } = await import("../../../src/persistence/keptFilesStore");
  const { buildBundle } = await import("../../../src/portability/ExportImportService");
  await dexieLibrarySource.saveIfAbsent(
    article,
    [],
    [],
    keep ? keptFileRow(article.id, article.provenance.originalHtmlHash, PDF) : undefined,
  );
  return (await buildBundle()).bytes;
}

async function importInto(bytes: Uint8Array) {
  const { validateBundle, applyImport } =
    await import("../../../src/portability/ExportImportService");
  const { detectImportPreview, resolveImportPlan } =
    await import("../../../src/portability/conflicts");
  const validation = await validateBundle(
    new File([new Uint8Array(bytes)], "bundle.zip", { type: "application/zip" }),
  );
  if (!validation.ok) return validation;
  const preview = await detectImportPreview(validation.bundle, validation.assets);
  const plan = await resolveImportPlan(
    validation.bundle,
    preview,
    ALL_SKIP,
    false,
    undefined,
    validation.assets,
    validation.keptFiles,
  );
  await applyImport(plan);
  return validation;
}

/** Rewrite one zip entry (or drop it with `null`). */
function withEntry(bytes: Uint8Array, name: string, value: Uint8Array | null): Uint8Array {
  const entries = unzipSync(bytes);
  if (value === null) delete entries[name];
  else entries[name] = new Uint8Array(value);
  return zipSync(entries);
}

describe("a kept PDF travels with its article (issue #234)", () => {
  beforeEach(wipeDatabase);

  it("re-lands the file, the reader's choices and the page evidence on a fresh library", async () => {
    const article = await pdfIssue({ printedPages: true, lastView: "printed-pages" });
    const bytes = await exportLibrary(article, true);
    const bundle = JSON.parse(strFromU8(unzipSync(bytes)["bundle.json"]!));
    expect(bundle.schemaVersion).toBe(21);
    expect(bundle.keptFiles).toHaveLength(1);
    expect(bundle.keptFiles[0].entry).toBe(`files/${article.id}.pdf`);

    await wipeDatabase();
    const validation = await importInto(bytes);
    expect(validation.ok).toBe(true);
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const { getKeptFile } = await import("../../../src/persistence/keptFilesStore");
    const landed = await dexieLibrarySource.open(article.id);
    expect(landed?.printedPages).toBe(true);
    expect(landed?.lastView).toBe("printed-pages");
    expect(landed?.ingestionMeta?.blockPages).toEqual([1, 2]);
    const kept = await getKeptFile(article.id);
    expect(Array.from(new Uint8Array(await kept!.data.arrayBuffer()))).toEqual(Array.from(PDF));
    expect(kept!.fingerprint).toBe(article.provenance.originalHtmlHash);
  });

  it("never exports a file for an article with Printed pages off", async () => {
    const article = await pdfIssue();
    const bytes = await exportLibrary(article, true);
    const entries = unzipSync(bytes);
    expect(JSON.parse(strFromU8(entries["bundle.json"]!)).keptFiles).toEqual([]);
    expect(Object.keys(entries).some((name) => name.startsWith("files/"))).toBe(false);
  });

  it("lands the article without its file when the bundle lacks it", async () => {
    const article = await pdfIssue({ printedPages: true });
    const bytes = withEntry(await exportLibrary(article, true), `files/${article.id}.pdf`, null);
    await wipeDatabase();
    const validation = await importInto(bytes);
    expect(validation.ok).toBe(true);
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const { getKeptFile } = await import("../../../src/persistence/keptFilesStore");
    expect((await dexieLibrarySource.open(article.id))?.printedPages).toBe(true);
    expect(await getKeptFile(article.id)).toBeNull();
  });

  it("refuses tampered file bytes as corrupted", async () => {
    const article = await pdfIssue({ printedPages: true });
    const tampered = new TextEncoder().encode("%PDF-1.4 not the same file at all %%EOF");
    const bytes = withEntry(
      await exportLibrary(article, true),
      `files/${article.id}.pdf`,
      tampered,
    );
    await wipeDatabase();
    const validation = await importInto(bytes);
    expect(validation).toEqual({
      ok: false,
      refusal: { kind: "corrupted", failedBlocks: ["keptFiles"] },
    });
  });

  it("turns Printed pages on for an identical local article, with the file", async () => {
    const article = await pdfIssue({ printedPages: true });
    const bytes = await exportLibrary(article, true);
    await wipeDatabase();
    // This device holds the same article with Printed pages off.
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const { printedPages: _on, ...off } = article;
    void _on;
    await dexieLibrarySource.saveIfAbsent(ArticleSchema.parse(off));
    await importInto(bytes);
    const { getKeptFile } = await import("../../../src/persistence/keptFilesStore");
    expect((await dexieLibrarySource.open(article.id))?.printedPages).toBe(true);
    expect(await getKeptFile(article.id)).not.toBeNull();
  });

  it("still imports a v17 bundle with no kept-files block", async () => {
    const article = await pdfIssue();
    const bytes = await exportLibrary(article, false);
    const entries = unzipSync(bytes);
    const bundle = JSON.parse(strFromU8(entries["bundle.json"]!));
    const manifest = JSON.parse(strFromU8(entries["manifest.json"]!));
    delete bundle.keptFiles;
    delete manifest.blocks.keptFiles;
    bundle.schemaVersion = 17;
    entries["bundle.json"] = strToU8(JSON.stringify(bundle));
    entries["manifest.json"] = strToU8(JSON.stringify(manifest));
    await wipeDatabase();
    const validation = await importInto(zipSync(entries));
    expect(validation.ok).toBe(true);
  });
});
