// Issue #234 (ADR 0026) — the add-time choice to open a PDF in Printed
// pages. Never chosen for the reader: without it a PDF saves exactly as
// before. With it, Keepbook keeps the file in the same save (one per book),
// and the article (or every chapter) opens in Printed pages.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/ingestion/IngestionClient", () => ({
  ingestUrl: vi.fn(),
  ingestHtml: vi.fn(),
  ingestMarkdown: vi.fn(),
  ingestPdf: vi.fn(),
  ingestEpub: vi.fn(),
  ingestPastedTranscript: vi.fn(),
  browserPreferredLanguages: vi.fn(),
  IngestionError: class IngestionError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  },
}));
vi.mock("../../../src/ingestion/LibrarySource", () => ({
  dexieLibrarySource: { has: vi.fn(), open: vi.fn(), saveIfAbsent: vi.fn() },
}));
vi.mock("../../../src/persistence/booksStore", () => ({ hasBook: vi.fn(), saveBook: vi.fn() }));
vi.mock("../../../src/ingestion/pdfClient", () => ({ renderPdfCover: vi.fn() }));

import { ingestPdf } from "../../../src/ingestion/IngestionClient";
import { dexieLibrarySource } from "../../../src/ingestion/LibrarySource";
import { saveBook } from "../../../src/persistence/booksStore";
import { renderPdfCover } from "../../../src/ingestion/pdfClient";
import { addToLibrary } from "../../../src/ingestion/addToLibrary";
import { pdfFingerprint } from "../../../src/persistence/keptFilesStore";
import { ArticleSchema } from "../../../src/content/schema";
import { evidence, pdfArticle } from "./pdfBookFixture";

const BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
const pdfFile = () => new File([BYTES], "calm.pdf");

async function articleOfBytes() {
  const hash = await pdfFingerprint(BYTES);
  const base = pdfArticle();
  return ArticleSchema.parse({
    ...base,
    provenance: { ...base.provenance, originalHtmlHash: hash },
    ingestionMeta: { ...base.ingestionMeta, originalHtmlHash: hash },
  });
}

beforeEach(async () => {
  vi.mocked(ingestPdf)
    .mockReset()
    .mockResolvedValue({
      article: await articleOfBytes(),
      assets: [],
      confidence: "high",
      pdf: evidence(),
    } as never);
  vi.mocked(dexieLibrarySource.has).mockReset().mockResolvedValue(false);
  vi.mocked(dexieLibrarySource.open).mockReset().mockResolvedValue(null);
  vi.mocked(dexieLibrarySource.saveIfAbsent).mockReset().mockResolvedValue(true);
  vi.mocked(saveBook).mockReset().mockResolvedValue(undefined);
  vi.mocked(renderPdfCover).mockReset().mockResolvedValue(null);
});

describe("adding a PDF to open in Printed pages (issue #234)", () => {
  it("saves a PDF without the choice exactly as before, keeping no file", async () => {
    await addToLibrary({ kind: "file", file: pdfFile() });
    const [saved, , , kept] = vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]!;
    expect(Object.keys(saved)).not.toContain("printedPages");
    expect(Object.keys(saved)).not.toContain("lastView");
    expect(kept).toBeUndefined();
  });

  it("keeps the file in the same save and opens the article in Printed pages", async () => {
    const outcome = await addToLibrary({ kind: "file", file: pdfFile(), printedPages: true });
    expect(outcome.outcome).toBe("saved-article");
    const [saved, , , kept] = vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]!;
    expect(saved.printedPages).toBe(true);
    expect(saved.lastView).toBe("printed-pages");
    expect(kept?.ownerId).toBe(saved.id);
    expect(kept?.fingerprint).toBe(saved.provenance.originalHtmlHash);
    expect(kept?.byteLength).toBe(BYTES.byteLength);
  });

  it("keeps one file for a PDF book and opens every chapter in Printed pages", async () => {
    const outcome = await addToLibrary({
      kind: "file",
      file: pdfFile(),
      asBook: true,
      printedPages: true,
    });
    expect(outcome.outcome).toBe("saved-book");
    const [book, chapters, , , , kept] = vi.mocked(saveBook).mock.calls[0]!;
    expect(book.printedPages).toBe(true);
    expect(chapters.every((c) => c.lastView === "printed-pages")).toBe(true);
    expect(kept?.ownerId).toBe(book.id);
    expect(kept?.fingerprint).toBe(book.originalFileHash);
  });

  it("refuses calmly, saving nothing, when the server's fingerprint is not the file's", async () => {
    vi.mocked(ingestPdf).mockResolvedValue({
      article: pdfArticle(),
      assets: [],
      confidence: "high",
    } as never);
    const outcome = await addToLibrary({ kind: "file", file: pdfFile(), printedPages: true });
    expect(outcome).toEqual({ outcome: "refused", reason: "server-error" });
    expect(dexieLibrarySource.saveIfAbsent).not.toHaveBeenCalled();
  });
});
