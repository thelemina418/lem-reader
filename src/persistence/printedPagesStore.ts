// src/persistence/printedPagesStore.ts
// Issue #234 (ADR 0026, CONTEXT.md "Printed pages") — turning Printed pages
// on and off for a PDF article or PDF book, and remembering which view an
// article was last read in.
//
//   - On: the reader chooses the PDF they added; its fingerprint must match
//     the one saved then (the reprocessing check), or nothing changes. The
//     flag and the kept file land in ONE transaction. The same call gives a
//     device that received the article without its file the file back.
//   - Off: the kept file is deleted and the flag cleared, in ONE
//     transaction — Keepbook keeps a PDF only while Printed pages are on.
//     The article (or each chapter) goes back to opening in the text.
//
// A failed write changes nothing and says so; it never throws.
import { ArticleSchema, BookSchema, type Book, type CanonicalArticle } from "../content/schema";
import { db } from "./db";
import { keptFileRow, pdfFingerprint, sourceFingerprintOf } from "./keptFilesStore";
import { NOT_THE_ORIGINAL, NOT_THE_ORIGINAL_BOOK } from "./reprocessStore";

/** Whose Printed pages: a standalone PDF article, or a PDF book. */
export type PrintedPagesOwner =
  { kind: "article"; articleId: string } | { kind: "book"; bookId: string };

export type PrintedPagesResult = { ok: true } | { ok: false; message: string };

/** The calm copy when the write itself fails. */
export const PRINTED_PAGES_NOT_SAVED = "Printed pages could not be changed. Nothing was changed.";
/** The calm copy when the article or book is gone, or isn't a PDF. */
const NOT_AVAILABLE = "Printed pages are available only for a PDF in your library.";

/** A standalone PDF article (a PDF book's chapters follow their book). */
export function offersPrintedPages(article: CanonicalArticle): boolean {
  const meta = article.ingestionMeta;
  return meta?.source === "pdf" && meta.bookId === undefined;
}

async function loadOwner(
  owner: PrintedPagesOwner,
): Promise<{ article: CanonicalArticle } | { book: Book } | null> {
  if (owner.kind === "article") {
    const parsed = ArticleSchema.safeParse(await db.articles.get(owner.articleId));
    return parsed.success && offersPrintedPages(parsed.data) ? { article: parsed.data } : null;
  }
  const parsed = BookSchema.safeParse(await db.books.get(owner.bookId));
  return parsed.success && parsed.data.source === "pdf-upload" ? { book: parsed.data } : null;
}

/**
 * turnOnPrintedPages — keep `bytes` (the PDF the reader chose) and turn
 * Printed pages on. Refused calmly, with nothing written, when the file is
 * not the one the text came from.
 */
export async function turnOnPrintedPages(
  owner: PrintedPagesOwner,
  bytes: Uint8Array,
): Promise<PrintedPagesResult> {
  try {
    const loaded = await loadOwner(owner);
    if (loaded === null) return { ok: false, message: NOT_AVAILABLE };
    const saved = "article" in loaded ? loaded.article : loaded.book;
    const expected = sourceFingerprintOf(saved);
    if ((await pdfFingerprint(bytes)) !== expected) {
      return { ok: false, message: "article" in loaded ? NOT_THE_ORIGINAL : NOT_THE_ORIGINAL_BOOK };
    }
    const row = keptFileRow(saved.id, expected, bytes);
    await db.transaction("rw", [db.articles, db.books, db.keptFiles], async () => {
      if (owner.kind === "article") {
        if (!(await db.articles.get(owner.articleId))) throw new Error("gone");
        await db.articles.update(owner.articleId, { printedPages: true });
      } else {
        if (!(await db.books.get(owner.bookId))) throw new Error("gone");
        await db.books.update(owner.bookId, { printedPages: true });
      }
      await db.keptFiles.put(row);
    });
    return { ok: true };
  } catch {
    return { ok: false, message: PRINTED_PAGES_NOT_SAVED };
  }
}

/**
 * turnOffPrintedPages — delete the kept file and turn Printed pages off;
 * the article (or every chapter of the book) opens in the text again.
 */
export async function turnOffPrintedPages(owner: PrintedPagesOwner): Promise<PrintedPagesResult> {
  try {
    await db.transaction("rw", [db.articles, db.books, db.keptFiles], async () => {
      if (owner.kind === "article") {
        const row = await db.articles.get(owner.articleId);
        if (row) {
          const { printedPages: _on, lastView: _view, ...rest } = row;
          void _on;
          void _view;
          await db.articles.put(rest);
        }
        await db.keptFiles.delete(owner.articleId);
        return;
      }
      const book = await db.books.get(owner.bookId);
      if (book) {
        const { printedPages: _on, ...rest } = book;
        void _on;
        await db.books.put(rest);
      }
      const chapters = await db.articles.where("bookId").equals(owner.bookId).toArray();
      for (const chapter of chapters) {
        if (chapter.lastView === undefined) continue;
        const { lastView: _view, ...rest } = chapter;
        void _view;
        await db.articles.put(rest);
      }
      await db.keptFiles.delete(owner.bookId);
    });
    return { ok: true };
  } catch {
    return { ok: false, message: PRINTED_PAGES_NOT_SAVED };
  }
}

/**
 * saveLastView — remember the view an article was last read in. A partial
 * row update (never a whole-row put), so it can never clobber a concurrent
 * Reading details save. Best effort: a failed write leaves the article
 * opening in its earlier view, which is harmless.
 */
export async function saveLastView(
  articleId: string,
  view: "text" | "printed-pages",
): Promise<void> {
  try {
    await db.transaction("rw", db.articles, async () => {
      const row = await db.articles.get(articleId);
      if (!row) return;
      if (view === "printed-pages") {
        if (row.lastView !== "printed-pages") {
          await db.articles.update(articleId, { lastView: "printed-pages" });
        }
      } else if (row.lastView !== undefined) {
        const { lastView: _view, ...rest } = row;
        void _view;
        await db.articles.put(rest);
      }
    });
  } catch {
    // Best effort (see above).
  }
}
