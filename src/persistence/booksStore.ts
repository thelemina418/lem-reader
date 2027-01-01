// src/persistence/booksStore.ts
// Plan 12-03 Task 1 — Persistence seam for Book records + their chapter
// articles (Phase 12 ING-05, D12-01..D12-04). Mirrors the locationStore /
// settingsStore seam conventions: header citing the locked decisions,
// `import type` for types (verbatimModuleSyntax), discriminated load result
// on list reads, Zod-at-boundary on every read, classifyStorageError routing.
//
// Contracts (12-03-PLAN.md §must_haves truths):
//   1. saveBook writes the book row + ALL chapter article rows in ONE Dexie
//      transaction — a half-saved book is impossible (atomicity discipline;
//      the 12-PATTERNS Pitfall 11 #3 anti-pattern is per-row writes outside
//      a transaction). Puts only — no Zod, no crypto, no network inside the
//      transaction (the 09-04 applyImport closure rule).
//   2. removeBook cascades in ONE transaction: the book row + every
//      chapter's articles, highlights, notes, and location rows are ALL
//      deleted — zero rows remain across the stores (12-RESEARCH Pitfall 7:
//      stranded annotations). The collect-before-delete discipline comes
//      from DexieLibrarySource.remove (LibrarySource.ts L116-125): highlight
//      ids are collected BEFORE the highlights delete because in-transaction
//      reads see pre-delete state — querying after would return zero rows
//      and the notes cascade would orphan.
//   3. Zod-at-boundary on read (STATE-04): every books row passes
//      BookSchema.safeParse; corrupt rows are dropped calmly (the
//      locationStore loadAllLocations precedent — a single corrupt row never
//      blocks the rest of the library). Dexie-level throws route through
//      classifyStorageError (the shared errors.ts classifier).
//   4. hasBook is the dedupe-refuse primitive the add dialog calls BEFORE any
//      save (the D7-07 precedent, applied at book level: re-uploading
//      identical bytes produces the same content-hash book id and surfaces
//      the calm already-in-library copy instead of a second save).
//
// Threat register (12-03-PLAN.md `<threat_model>`):
//   - T-12-11 (Tampering, corrupt persisted book rows) → BookSchema
//     .safeParse per row on every booksStore read; corrupt rows dropped
//     calmly (listBooks) or surfaced as null (getBook).
//   - T-12-12 (Tampering, stranded annotations on book removal) →
//     removeBook's single-transaction cascade is proven by the zero-rows
//     test (tests/unit/persistence/books-store.test.ts).
import { db } from "./db";
import type { AssetRecordRow, KeptFileRecordRow } from "./db";
import { BookSchema, CORRECTIONS_SCHEMA_VERSION } from "../content/schema";
import type { Book, Correction, CorrectionsRecord } from "../content/schema";
import type { CanonicalArticle } from "../content/schema";
import type { ValidatedAsset } from "../ingestion/IngestionClient";
import { classifyStorageError } from "./errors";
// Issue #245 — the delete-time collection-reference cleanup rides this
// module's cascade transaction (ADR 0011 — deleting the book removes the
// entries that reference it or its chapters, inside the SAME boundary).
// Deliberately NOT the collectionsStore seam: it imports getBook from here,
// and the cleanup needs only db + schema (no cycle).
import { removeReferencesToDeletedWork } from "./collectionReferenceCleanup";
// Issue #246 — the shared-completion cleanup rides the same deletion
// transactions as the #245 reference strip.
import { removeCompletionsForDeletedWork } from "./completionsStore";

/**
 * Discriminated result of listing books from Dexie.
 * - `ok: true`  → the load succeeded; corrupt rows were dropped (STATE-04).
 * - `ok: false` → recovery routing required; `reason` selects the surface:
 *   - `"unavailable"`   → StorageBanner (storage full / blocked / denied)
 *   - `"unupgradeable"` → WipeConfirm (Dexie UpgradeError/VersionError)
 *   - `"corrupt"`       → reserved vocabulary parity with locationStore;
 *                          list reads drop corrupt rows, so this member is
 *                          never produced here (classifyStorageError never
 *                          returns it) — kept so callers switch one union.
 */
export type BooksLoadResult =
  { ok: true; books: Book[] } | { ok: false; reason: "unavailable" | "corrupt" | "unupgradeable" };

/**
 * A Book with `addedAt` optional — the saveBook parameter shape. Callers
 * that parsed a full Book (the add dialog via ingestEpub) pass it through
 * unchanged; callers that hand-build a record may omit `addedAt` and
 * saveBook stamps it (see saveBook).
 */
export type BookInput = Omit<Book, "addedAt"> & { addedAt?: string };

/**
 * BookAsset — one chapter-owned asset for the saveBook path: a
 * ValidatedAsset with the owning chapter's articleId attached (the flat
 * list keyed by articleId, consistent with the 20-06 book envelope shape —
 * assets span multiple chapter articles, so each entry carries its owner).
 */
export type BookAsset = ValidatedAsset & { articleId: string };

/**
 * listBooks — load every Book row, Zod-validated (STATE-04). Corrupt rows
 * are dropped silently (T-12-11); a single malformed row must not block the
 * library. Never throws — a Dexie-level failure routes through
 * classifyStorageError into the discriminated `{ok: false, reason}` arm so
 * the library surface can route recovery (the locationStore precedent).
 */
export async function listBooks(): Promise<BooksLoadResult> {
  try {
    const rows = await db.books.toArray();
    const valid: Book[] = [];
    for (const row of rows) {
      const parsed = BookSchema.safeParse(row);
      if (parsed.success) {
        valid.push(parsed.data);
      }
      // else: drop the corrupt row silently — STATE-04 says never coerce.
    }
    return { ok: true, books: valid };
  } catch (e) {
    return { ok: false, reason: classifyStorageError(e) };
  }
}

/**
 * getBook — load one Book by id, or null when absent OR corrupt (the
 * safeParse-on-read discipline; a corrupt row must never masquerade as a
 * readable book). Dexie-level throws propagate to the caller, mirroring
 * DexieLibrarySource.open.
 */
export async function getBook(id: string): Promise<Book | null> {
  const row = await db.books.get(id);
  if (!row) return null;
  const parsed = BookSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
}

/**
 * hasBook — the book-level dedupe-refuse check (D7-07 precedent). The
 * the add dialog calls this BEFORE saveBook; if it returns true, the control
 * surfaces "Already in your library." and never calls saveBook (no
 * overwrite, no orphaned chapter annotations).
 */
export async function hasBook(id: string): Promise<boolean> {
  return (await db.books.get(id)) !== undefined;
}

/**
 * saveBook — write a book + ALL its chapter articles (+ chapter-owned asset
 * rows) in ONE Dexie transaction (atomicity discipline — a half-saved book
 * is impossible; Phase 20 extends it to assets — a chapter's blobs land
 * with the chapter or not at all, D20-04/D20-15).
 *
 * The closure is puts-only: no Zod, no crypto, no network inside the
 * transaction (the 09-04 applyImport closure rule). `book`, `articles`, and
 * `assets` are validated by construction (the add dialog's only producer is
 * ingestEpub, which runs the IngestionResponseSchema + per-article
 * ArticleSchema.parse loop + the asset re-validation chain on the network
 * read — STATE-04 defense-in-depth).
 *
 * `addedAt` and every asset `createdAt` are stamped BEFORE the transaction
 * opens (the stamp-before-transaction discipline) so the closure stays a
 * pure put/delete sequence.
 *
 * Per-chapter asset upsert (D20-07, mirroring the article upsert): each
 * chapter's OLD asset rows are range-deleted inside the SAME transaction
 * before the new puts — a re-upload leaves no orphan blob. The default
 * `assets = []` keeps every existing call site compiling and behaving
 * unchanged (real book-asset wiring is 20-06 scope).
 *
 * The transaction uses Dexie's readonly-ARRAY overload (not the tuple
 * form): the 20-05 import path will grow to SEVEN tables — beyond the tuple
 * overloads, which stop at five — so the array form is the standardized
 * shape here (the applyImport 12-07 precedent).
 *
 * A throw (e.g. QuotaExceeded) propagates to the caller (addToLibrary),
 * which reports a storage failure as `failed` (issue #250); the transaction
 * guarantees NO partial write ever landed.
 */
export async function saveBook(
  book: BookInput,
  articles: CanonicalArticle[],
  assets: BookAsset[] = [],
  cover?: ValidatedAsset,
  corrections: ReadonlyMap<string, readonly Correction[]> = new Map(),
  keptFile?: KeptFileRecordRow,
): Promise<void> {
  const stamped: Book = book.addedAt
    ? (book as Book)
    : { ...book, addedAt: new Date().toISOString() };
  // Issue #114 — chapters are articles too: each chapter row receives the
  // SAME immutable addedAt stamp the single-article save path applies
  // (LibrarySource.save), BEFORE the transaction (puts-only closure rule).
  // A caller-supplied addedAt survives verbatim — the stamp never moves.
  // The book's own addedAt remains the library-list sort key (chapters never
  // render top-level, D12-01); the per-chapter stamp keeps a partially-
  // imported chapter honest if it ever surfaces standalone.
  const addedAt = new Date().toISOString();
  const stampedArticles: CanonicalArticle[] = articles.map((article) =>
    article.addedAt !== undefined ? article : { ...article, addedAt },
  );
  // Stamp + row-build BEFORE the transaction (puts-only closure rule);
  // group the flat asset list per owning chapter article.
  const createdAt = new Date().toISOString();
  const rowsByArticle = new Map<string, AssetRecordRow[]>();
  for (const asset of assets) {
    const list = rowsByArticle.get(asset.articleId) ?? [];
    list.push({
      articleId: asset.articleId,
      assetId: asset.assetId,
      contentType: asset.contentType,
      byteLength: asset.byteLength,
      // TS 7 BlobPart strictness (the 09-01 BufferSource lesson): copy
      // into a fresh ArrayBuffer-backed Uint8Array (the Blob constructor
      // copies the bytes anyway).
      data: new Blob([new Uint8Array(asset.bytes)], {
        type: asset.contentType,
      }),
      createdAt,
    });
    rowsByArticle.set(asset.articleId, list);
  }
  // Issue #207 — the cover is an asset of the BOOK (articleId = book id),
  // saved in the same transaction, replacing any earlier cover row.
  const coverRow: AssetRecordRow | undefined =
    cover !== undefined && stamped.coverAssetId === cover.assetId
      ? {
          articleId: stamped.id,
          assetId: cover.assetId,
          contentType: cover.contentType,
          byteLength: cover.byteLength,
          data: new Blob([new Uint8Array(cover.bytes)], { type: cover.contentType }),
          createdAt,
        }
      : undefined;
  // Issue #208 — the corrections Contents review made on chapters (ADR
  // 0014), one record per chapter, in the same transaction.
  const correctionRows: CorrectionsRecord[] = stampedArticles
    .filter((article) => (corrections.get(article.id) ?? []).length > 0)
    .map((article) => ({
      schemaVersion: CORRECTIONS_SCHEMA_VERSION,
      articleId: article.id,
      corrections: [...corrections.get(article.id)!],
      updatedAt: createdAt,
    }));
  const tables = [
    db.books,
    db.articles,
    db.assets,
    ...(correctionRows.length > 0 ? [db.corrections] : []),
    ...(keptFile !== undefined ? [db.keptFiles] : []),
  ];
  await db.transaction("rw", tables, async () => {
    await db.books.put(stamped);
    // Issue #234 (ADR 0027) — a PDF book added to open in Printed pages
    // keeps its one file, in the same transaction as the book.
    if (keptFile !== undefined) await db.keptFiles.put(keptFile);
    for (const row of correctionRows) await db.corrections.put(row);
    await db.assets.where("articleId").equals(stamped.id).delete();
    if (coverRow !== undefined) await db.assets.put(coverRow);
    for (const article of stampedArticles) {
      // Denormalize the top-level `bookId` onto the stored row so the v5
      // Dexie index ("...,*tags, bookId") can serve grouping reads
      // (D12-01) + removeBook's live-truth cascade. The CANONICAL contract
      // stays `ingestionMeta.bookId` — ArticleSchema's z.object strips the
      // unknown top-level key on every read, so the stored row parses
      // byte-identically through the Zod-at-boundary discipline.
      await db.articles.put({ ...article, bookId: stamped.id });
      // Per-chapter asset upsert replacement (D20-07) — same transaction.
      await db.assets.where("articleId").equals(article.id).delete();
      for (const row of rowsByArticle.get(article.id) ?? []) {
        await db.assets.put(row);
      }
    }
  });
}

/**
 * removeBook — full cascade in ONE Dexie transaction over books + articles
 * + highlights + notes + location + assets + readingSessions (12-RESEARCH
 * Pitfall 7 — no stranded annotations; Phase 20 adds the chapter-owned
 * asset blobs to the same single transaction — D20-15/D17-13; issue #34
 * adds the per-chapter reading-session rows — no ghost history). Deletes,
 * in order:
 *
 *   1. reads the book row (its chapterArticleIds are the declared TOC) and
 *      UNIONS it with every live article row carrying bookId === id — live
 *      truth wins over the declared list so a partial import (book row
 *      saved, TOC stale) still cascades completely;
 *   2. collects the to-be-deleted highlight ids PER CHAPTER before any
 *      delete (in-transaction reads see pre-delete state — the
 *      collect-before-delete discipline from DexieLibrarySource.remove);
 *   3. deletes highlights, notes (by collected highlightId — issue #178:
 *      the highlights' note-write recovery drafts ride the same id set),
 *      locations (compound [articleId+revision] range), assets (the v6
 *      articleId index range delete) and reading sessions (the v7
 *      articleId index range delete — issue #34) — one line each per
 *      chapter in the same loop — then the chapter article rows, and
 *      finally the book row. Between 1 and 2, issue #245's collection-
 *      reference strip rewrites every collection row whose entries named
 *      the book or its chapters (the delete order note in the body).
 *
 * The transaction uses Dexie's readonly-ARRAY overload: ELEVEN tables exceed
 * the tuple overloads, which stop at five (the applyImport 12-07 precedent
 * — the standardized form saveBook also adopted in Phase 20).
 *
 * Removing a book id that does not exist is a calm no-op (the transaction
 * simply deletes nothing).
 *
 * Issue #245 — collection-reference cleanup joins the SAME boundary: the
 * transaction now also lists db.collections, and removeReferencesToDeleted-
 * Work strips every collection entry naming this book — whole-book `book`
 * entries AND every `book-chapter` target of its chapters (matched by
 * bookId or by chapter-article id, the live-truth chapter set above) —
 * before any content row moves. The confirm dialog named exactly these
 * collections (findCollectionsReferencingWork over the SAME live-truth
 * chapter set, via deletedBookWork). Either half failing rolls back both;
 * unrelated collections and surviving entries (order, stamps) are
 * untouched, and a collection emptied by the strip survives empty.
 */
export async function removeBook(id: string): Promise<void> {
  await db.transaction(
    "rw",
    [
      db.books,
      db.articles,
      db.highlights,
      db.notes,
      db.noteDrafts,
      db.articleNotes,
      db.bookmarks,
      db.articleNoteDrafts,
      db.location,
      db.assets,
      db.readingSessions,
      db.collections,
      db.completions,
      db.corrections,
      db.keptFiles,
    ],
    async () => {
      const book = await db.books.get(id);

      // Chapter set = declared TOC ∪ live bookId carriers (live truth —
      // tolerant of partial imports).
      const chapterIds = new Set<string>(book?.chapterArticleIds ?? []);
      const liveChapterIds = await db.articles.where("bookId").equals(id).primaryKeys();
      for (const key of liveChapterIds) {
        chapterIds.add(String(key));
      }

      // Issue #245 — the collection-reference strip runs FIRST, inside this
      // same transaction (the remove() placement discipline: a collections
      // write failure aborts before any content row moves, and a content
      // failure rolls the strip back).
      await removeReferencesToDeletedWork({
        kind: "book",
        bookId: id,
        chapterArticleIds: [...chapterIds],
      });

      // Issue #246 — the shared-completion strip joins the same boundary:
      // the book's completion row and every declared chapter's completion
      // row go WITH the deletion (no orphaned completion rows outliving
      // their readings; the #245 placement discipline — cleanup commits or
      // rolls back with the content).
      await removeCompletionsForDeletedWork({
        kind: "book",
        bookId: id,
        chapterArticleIds: [...chapterIds],
      });

      // Collect highlight ids BEFORE deleting (in-transaction reads see
      // pre-delete state — LibrarySource.ts L116-125 discipline). The
      // highlights primary key is the plain string `id`; the defensive
      // Array.isArray map guards compound PKs (same as LibrarySource).
      const highlightIds: string[] = [];
      for (const chapterId of chapterIds) {
        const ids = await db.highlights
          .where("[articleId+revision]")
          .between([chapterId, 0], [chapterId, Number.MAX_SAFE_INTEGER])
          .primaryKeys();
        for (const k of ids) {
          highlightIds.push(Array.isArray(k) ? String(k[0]) : String(k));
        }
      }

      // Highlights + locations + assets + reading sessions: every row for
      // each chapter across ALL revisions (compound-index array ranges; the
      // assets v6 + reading-sessions v7 articleId index range deletes ride
      // the same loop — D20-15 / issue #34).
      for (const chapterId of chapterIds) {
        await db.articleNotes.where("articleId").equals(chapterId).delete();
        await db.bookmarks.where("articleId").equals(chapterId).delete();
        await db.articleNoteDrafts.where("articleId").equals(chapterId).delete();
        await db.highlights
          .where("[articleId+revision]")
          .between([chapterId, 0], [chapterId, Number.MAX_SAFE_INTEGER])
          .delete();
        await db.location
          .where("[articleId+revision]")
          .between([chapterId, 0], [chapterId, Number.MAX_SAFE_INTEGER])
          .delete();
        await db.assets.where("articleId").equals(chapterId).delete();
        await db.readingSessions.where("articleId").equals(chapterId).delete();
        // Spec #68 / #71 — each chapter's corrections go with it.
        await db.corrections.delete(chapterId);
      }

      // Notes: cascade through the collected highlight ids.
      if (highlightIds.length > 0) {
        await db.notes.where("highlightId").anyOf(highlightIds).delete();
        // Issue #178 — the highlights' note-write recovery drafts ride the
        // same confirmed deletion (the noteDrafts primary key IS the
        // highlightId — no orphaned drafts outlive the book's highlights).
        await db.noteDrafts.bulkDelete(highlightIds);
      }

      // Issue #207 — the book's own assets (its cover) go with it.
      await db.assets.where("articleId").equals(id).delete();
      // Issue #234 (ADR 0027) — the book's PDF kept for Printed pages too.
      await db.keptFiles.delete(id);

      // Chapter articles, then the book row itself.
      await db.articles.bulkDelete([...chapterIds]);
      await db.books.delete(id);
    },
  );
}

// Book tags are written by the book's Reading details (issue #221 — its ONE
// books-table put, routed through tagsStore's routeToStoredCasing); there is
// no separate book-tag write here.
