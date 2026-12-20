// tests/unit/portability/kept-file-over-cap.test.ts
// Issue #235 (ADR 0028) — a bundle whose kept PDF is over this build's PDF
// cap is not corrupt: it came from a build that accepts larger files (a
// stale tab or offline copy opening a newer export). Import refuses it with
// its own honest reason, never "corrupted", and imports nothing — the way
// import already treats one bad kept-file entry.
//
// The cap is lowered for this file only, so a tiny fixture stands in for a
// 100 MB+ PDF without allocating one.
import { beforeEach, describe, expect, it, vi } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { Blob as NodeBlob } from "node:buffer";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { bytesToBase64 } from "../../../src/ingestion/ingestCopy";
import { sha256Hex } from "../../../src/portability/manifest";

const SMALL_CAP = 16;
vi.mock("../../../src/ingestion/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/ingestion/types")>()),
  PDF_MAX_BYTES: 16,
}));

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange, Blob: NodeBlob });

const PDF = new TextEncoder().encode("%PDF-1.4 a magazine issue, as printed %%EOF");

async function pdfIssue(): Promise<CanonicalArticle> {
  const hash = "sha256:" + (await sha256Hex(new TextEncoder().encode(bytesToBase64(PDF))));
  return ArticleSchema.parse({
    id: "pdf-issue-0123456789ab",
    revision: 1,
    lang: "en",
    printedPages: true,
    provenance: {
      title: "Quarterly",
      retrievedAt: "2026-11-01T00:00:00.000Z",
      originalHtmlHash: hash,
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Cover lines.", marks: [] }] }],
    footnotes: [],
    ingestionMeta: {
      source: "pdf",
      origin: "upload",
      originalHtmlHash: hash,
      extractionConfidence: "high",
      extractionWarnings: [],
      blockPages: [1],
    },
  });
}

beforeEach(async () => {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
});

describe("import of a kept PDF over this build's cap (issue #235)", () => {
  it("refuses as too large for this version, never as corrupted", async () => {
    expect(PDF.byteLength).toBeGreaterThan(SMALL_CAP);
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const { keptFileRow } = await import("../../../src/persistence/keptFilesStore");
    const { buildBundle, validateBundle } =
      await import("../../../src/portability/ExportImportService");
    const article = await pdfIssue();
    await dexieLibrarySource.saveIfAbsent(
      article,
      [],
      [],
      keptFileRow(article.id, article.provenance.originalHtmlHash, PDF),
    );
    const { bytes } = await buildBundle();

    const validation = await validateBundle(
      new File([new Uint8Array(bytes)], "bundle.zip", { type: "application/zip" }),
    );
    expect(validation).toEqual({
      ok: false,
      refusal: { kind: "kept-file-too-large", byteLength: PDF.byteLength },
    });
  });
});
