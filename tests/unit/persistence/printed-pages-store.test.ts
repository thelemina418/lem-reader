// Issue #234 (ADR 0027) — Printed pages on and off. Keepbook keeps a PDF
// only while Printed pages are on: turning them on needs the same file
// (fingerprint-checked) and keeps it with the flag in one transaction;
// turning them off deletes it; removing the article or book deletes it too.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { Blob as NodeBlob } from "node:buffer";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import { bytesToBase64 } from "../../../src/ingestion/ingestCopy";
import { sha256Hex } from "../../../src/portability/manifest";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
// The assets-cascade Blob-fidelity note: fake-indexeddb's structured clone
// degrades a jsdom Blob to a plain object, which the kept-file schema then
// (correctly) drops; Node's Blob survives the clone like a browser Blob.
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange, Blob: NodeBlob });

const PDF = new TextEncoder().encode("%PDF-1.4 a calm magazine issue %%EOF");
const OTHER = new TextEncoder().encode("%PDF-1.4 a different file %%EOF");

/** The server's fingerprint: sha256 over the base64 upload channel. */
async function serverFingerprint(bytes: Uint8Array): Promise<string> {
  return "sha256:" + (await sha256Hex(new TextEncoder().encode(bytesToBase64(bytes))));
}

async function pdfArticle(overrides: Record<string, unknown> = {}) {
  const hash = await serverFingerprint(PDF);
  return ArticleSchema.parse({
    id: "pdf-0123456789ab",
    revision: 1,
    lang: "en",
    provenance: {
      title: "A Calm Issue",
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: hash,
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Page one prose.", marks: [] }] }],
    ingestionMeta: {
      source: "pdf",
      origin: "upload",
      originalHtmlHash: hash,
      extractionConfidence: "high",
      blockPages: [1],
    },
    ...overrides,
  });
}

beforeEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.open();
});

afterEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.delete();
});

describe("Printed pages for a PDF article (issue #234)", () => {
  it("matches the server's fingerprint for the same bytes", async () => {
    const { pdfFingerprint } = await import("../../../src/persistence/keptFilesStore");
    expect(await pdfFingerprint(PDF)).toBe(await serverFingerprint(PDF));
  });

  it("turns on with the same file: keeps it and sets the flag", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const { getKeptFile } = await import("../../../src/persistence/keptFilesStore");
    const article = await pdfArticle();
    await db.articles.put(article);

    const result = await turnOnPrintedPages({ kind: "article", articleId: article.id }, PDF);
    expect(result).toEqual({ ok: true });
    expect(ArticleSchema.parse(await db.articles.get(article.id)).printedPages).toBe(true);
    const kept = await getKeptFile(article.id);
    expect(kept?.fingerprint).toBe(article.provenance.originalHtmlHash);
    expect(Array.from(new Uint8Array(await kept!.data.arrayBuffer()))).toEqual(Array.from(PDF));
  });

  it("refuses another file calmly and changes nothing", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const { NOT_THE_ORIGINAL } = await import("../../../src/persistence/reprocessStore");
    const article = await pdfArticle();
    await db.articles.put(article);

    const result = await turnOnPrintedPages({ kind: "article", articleId: article.id }, OTHER);
    expect(result).toEqual({ ok: false, message: NOT_THE_ORIGINAL });
    expect(Object.keys((await db.articles.get(article.id))!)).not.toContain("printedPages");
    expect(await db.keptFiles.count()).toBe(0);
  });

  it("is not offered for a non-PDF article", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const article = await pdfArticle();
    await db.articles.put({
      ...article,
      ingestionMeta: { ...article.ingestionMeta!, source: "markdown" },
    });
    const result = await turnOnPrintedPages({ kind: "article", articleId: article.id }, PDF);
    expect(result.ok).toBe(false);
    expect(await db.keptFiles.count()).toBe(0);
  });

  it("turns off: deletes the kept file, clears the flag and the remembered view", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages, turnOffPrintedPages, saveLastView } =
      await import("../../../src/persistence/printedPagesStore");
    const article = await pdfArticle();
    await db.articles.put(article);
    await turnOnPrintedPages({ kind: "article", articleId: article.id }, PDF);
    await saveLastView(article.id, "printed-pages");
    expect(ArticleSchema.parse(await db.articles.get(article.id)).lastView).toBe("printed-pages");

    expect(await turnOffPrintedPages({ kind: "article", articleId: article.id })).toEqual({
      ok: true,
    });
    const row = (await db.articles.get(article.id))!;
    expect(Object.keys(row)).not.toContain("printedPages");
    expect(Object.keys(row)).not.toContain("lastView");
    expect(await db.keptFiles.count()).toBe(0);
  });

  it("remembers the view an article was last read in, and forgets it for the text", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { saveLastView } = await import("../../../src/persistence/printedPagesStore");
    const article = await pdfArticle({ printedPages: true });
    await db.articles.put(article);
    await saveLastView(article.id, "printed-pages");
    expect((await db.articles.get(article.id))!.lastView).toBe("printed-pages");
    await saveLastView(article.id, "text");
    expect(Object.keys((await db.articles.get(article.id))!)).not.toContain("lastView");
  });

  it("deletes the kept file when the article is removed", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const { dexieLibrarySource } = await import("../../../src/ingestion/LibrarySource");
    const article = await pdfArticle();
    await db.articles.put(article);
    await turnOnPrintedPages({ kind: "article", articleId: article.id }, PDF);
    await dexieLibrarySource.remove(article.id);
    expect(await db.keptFiles.count()).toBe(0);
  });
});

describe("Printed pages for a PDF book (issue #234)", () => {
  async function pdfBook() {
    const hash = await serverFingerprint(PDF);
    const chapter = ArticleSchema.parse({
      ...(await pdfArticle()),
      id: "pdfbook-0123456789ab-c00",
      ingestionMeta: {
        source: "pdf",
        origin: "upload",
        originalHtmlHash: `${hash}#start`,
        extractionConfidence: "high",
        bookId: "pdfbook-0123456789ab",
        chapterIndex: 0,
      },
    });
    const book = BookSchema.parse({
      id: "pdfbook-0123456789ab",
      title: "A Calm Book",
      language: "en",
      chapterArticleIds: [chapter.id],
      source: "pdf-upload",
      originalFileHash: hash,
      addedAt: "2026-12-01T00:00:00.000Z",
    });
    return { book, chapter };
  }

  it("keeps one file for the book, and deletes it when turned off", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages, turnOffPrintedPages } =
      await import("../../../src/persistence/printedPagesStore");
    const { book, chapter } = await pdfBook();
    await db.books.put(book);
    await db.articles.put({ ...chapter, bookId: book.id, lastView: "printed-pages" });

    expect(await turnOnPrintedPages({ kind: "book", bookId: book.id }, PDF)).toEqual({ ok: true });
    expect((await db.books.get(book.id))!.printedPages).toBe(true);
    expect((await db.keptFiles.get(book.id))?.ownerId).toBe(book.id);

    await turnOffPrintedPages({ kind: "book", bookId: book.id });
    expect(Object.keys((await db.books.get(book.id))!)).not.toContain("printedPages");
    expect(Object.keys((await db.articles.get(chapter.id))!)).not.toContain("lastView");
    expect(await db.keptFiles.count()).toBe(0);
  });

  it("refuses a file that is not the book's", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const { NOT_THE_ORIGINAL_BOOK } = await import("../../../src/persistence/reprocessStore");
    const { book } = await pdfBook();
    await db.books.put(book);
    expect(await turnOnPrintedPages({ kind: "book", bookId: book.id }, OTHER)).toEqual({
      ok: false,
      message: NOT_THE_ORIGINAL_BOOK,
    });
  });

  it("deletes the book's kept file when the book is removed", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { turnOnPrintedPages } = await import("../../../src/persistence/printedPagesStore");
    const { removeBook } = await import("../../../src/persistence/booksStore");
    const { book, chapter } = await pdfBook();
    await db.books.put(book);
    await db.articles.put({ ...chapter, bookId: book.id });
    await turnOnPrintedPages({ kind: "book", bookId: book.id }, PDF);
    await removeBook(book.id);
    expect(await db.keptFiles.count()).toBe(0);
  });
});
