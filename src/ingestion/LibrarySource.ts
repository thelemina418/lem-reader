// src/ingestion/LibrarySource.ts
// Plan 07-06 — the Dexie-backed ArticleRepository + the composite repository
// that UNIONs in-memory fixtures with Dexie-persisted ingested articles.
// This is the D7-02 swap point: src/content/repository.ts now delegates to
// `compositeLibraryRepository`, so every existing caller (FixtureList L9,
// ArticleView L23) reads fixtures + ingested rows through the unchanged
// `listArticles` / `openArticle` wrappers.
//
// Three contracts (07-06-PLAN.md §must_haves truths):
//   1. DexieLibrarySource implements ArticleRepository (list/open) PLUS the
//      write-side surface: save(article), has(id), remove(id). The dedupe-
//      refuse check (D7-07) uses has(id) before save; remove uses a Dexie
//      transaction for the D5-12 cascade.
//   2. compositeLibraryRepository.list() UNIONs inMemoryRepository.list()
//      (fixtures) with DexieLibrarySource.list() (ingested). Ingested wins
//      on id collision — the reader's local library takes precedence over
//      bundled fixtures.
//   3. Zod-at-boundary on read (STATE-04): every Dexie row is validated
//      through `ArticleSchema.safeParse` before it leaves this module.
//      A single corrupt row is dropped (mirrors highlightsStore.ts L72-79).
//
// Threat register (07-06-PLAN.md `<threat_model>`):
//   - T-7-28 (Tampering, re-ingest overwrites article + orphans highlights)
//     → the add dialog calls has(id) BEFORE save; if has returns true, the
//     control surfaces "Already in your library." and never calls save.
//   - T-7-29 (Info Disclosure, cascade-delete misses highlights/notes/
//     locations) → remove(id) runs a Dexie transaction across all four
//     stores; commits atomically or rolls back.
import {
  STARTER_ARTICLE_ID,
  STARTER_CHOICE_KEY,
  isStarterRemoved,
} from "../persistence/starterArticleStore";
import { db } from "../persistence/db";
import type { AssetRecordRow, KeptFileRecordRow } from "../persistence/db";
// Issue #245 — the delete-time collection-reference cleanup rides this
// module's cascade transaction (ADR 0011 — deleting the work removes its
// references inside the SAME boundary).
import { removeReferencesToDeletedWork } from "../persistence/collectionReferenceCleanup";
// Issue #246 — the shared-completion cleanup rides the same deletion
// transactions as the #245 reference strip.
import { removeCompletionsForDeletedWork } from "../persistence/completionsStore";
import {
  ArticleSchema,
  CORRECTIONS_SCHEMA_VERSION,
  type CanonicalArticle,
  type Correction,
  type CorrectionsRecord,
} from "../content/schema";
import { bundledFixtures, libraryFixtures } from "../fixtures";
import type { ArticleRepository } from "../content/repository";
import type { ValidatedAsset } from "./IngestionClient";

/** Build immutable rows before opening a write transaction. */
function articleRowsForSave(article: CanonicalArticle, assets: ValidatedAsset[]) {
  const createdAt = new Date().toISOString();
  const stamped: CanonicalArticle =
    article.addedAt !== undefined ? article : { ...article, addedAt: createdAt };
  const rows: AssetRecordRow[] = assets.map((asset) => ({
    articleId: article.id,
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
  }));
  return { stamped, rows };
}

async function writeArticleRows(stamped: CanonicalArticle, rows: AssetRecordRow[]) {
  await db.assets.where("articleId").equals(stamped.id).delete();
  await db.articles.put(stamped);
  for (const row of rows) await db.assets.put(row);
}

/**
 * DexieLibrarySource — Dexie-backed ArticleRepository + write surface.
 *
 * list/open implement the read interface (Zod-at-boundary on read; corrupt
 * rows are dropped, never silently coerced). save/has/remove are the write
 * surface used by the add dialog (07-06 Task 2):
 *   - save(article): `db.articles.put(article)` — idempotent upsert by id.
 *   - saveIfAbsent(article, assets): atomic dedupe-refuse and insertion.
 *   - has(id): the D7-07 preflight dedupe-refuse check.
 *   - remove(id): D5-12 cascade-delete across articles + highlights + notes
 *     + location in a single Dexie transaction.
 */
export class DexieLibrarySource implements ArticleRepository {
  /**
   * list — return all Dexie-persisted articles (NOT fixtures). Each row is
   * validated through ArticleSchema.safeParse; corrupt rows are silently
   * dropped (mirrors highlightsStore.ts L72-79 — a single corrupt row must
   * not block the rest of the library). The compositeLibraryRepository
   * merges the result with fixtures separately.
   */
  async list(): Promise<CanonicalArticle[]> {
    const rows = await db.articles.toArray();
    const valid: CanonicalArticle[] = [];
    for (const row of rows) {
      const parsed = ArticleSchema.safeParse(row);
      if (parsed.success) {
        valid.push(parsed.data);
      }
      // else: drop the corrupt row silently — STATE-04 says never coerce.
    }
    return valid;
  }

  /**
   * open — return one article by id, or null. Validates the row on read.
   */
  async open(id: string): Promise<CanonicalArticle | null> {
    const row = await db.articles.get(id);
    if (!row) return null;
    const parsed = ArticleSchema.safeParse(row);
    return parsed.success ? parsed.data : null;
  }

  /**
   * save — atomic article+assets upsert by id (Phase 20 — D20-04/D20-15:
   * a saved article is always complete). The article row AND its asset rows
   * land in ONE Dexie read-write transaction over articles + assets; an
   * asset-put failure (e.g. QuotaExceeded) rolls back the article put too.
   * `article` and `assets` are validated by construction (the only producer
   * is IngestionClient's re-validation chain). Throws propagate to the
   * caller (addToLibrary), which reports a storage failure as `failed`.
   *
   * Upsert replacement (D20-07): the article's OLD asset rows are
   * range-deleted inside the SAME transaction before the new puts — a
   * re-ingest where a previously-accepted figure now refuses leaves no
   * orphan blob. The default `assets = []` keeps every existing call site
   * (url/paste/markdown/pdf paths — real asset wiring is 20-04 scope)
   * compiling and behaving unchanged.
   *
   * The `createdAt` stamp and every Blob are built BEFORE the transaction
   * opens (the saveBook stamp-before-transaction discipline — the closure
   * stays a pure put/delete sequence: no Zod, no crypto, no network inside,
   * the 09-04 rule).
   *
   * Issue #114 — the article's IMMUTABLE `addedAt` is stamped HERE, before
   * the transaction (the saveBook addedAt mechanism, mirrored exactly): the
   * moment the row first enters the library. A caller-supplied addedAt
   * (a re-save of an already-dated row) survives verbatim — the stamp never
   * moves. The stamp rides the export bundle (ArticleSchema composition), so
   * Recently added ordering survives a round trip.
   */
  async save(article: CanonicalArticle, assets: ValidatedAsset[] = []): Promise<void> {
    const { stamped, rows } = articleRowsForSave(article, assets);
    await db.transaction("rw", db.articles, db.assets, async () => {
      await writeArticleRows(stamped, rows);
    });
  }

  /** Insert once under the same write lock as the existence check.
   * Concurrent ingests cannot replace the winner's content or assets.
   *
   * Issue #208 — the corrections Contents review made (heading edits, ADR
   * 0014) land in the SAME transaction: the article is never saved without
   * the changes the reader asked for, nor they without it.
   *
   * Issue #234 (ADR 0027) — a PDF added to open in Printed pages keeps its
   * file: the kept-file row lands in the SAME transaction, so the article
   * never claims Printed pages without its file. */
  async saveIfAbsent(
    article: CanonicalArticle,
    assets: ValidatedAsset[] = [],
    corrections: readonly Correction[] = [],
    keptFile?: KeptFileRecordRow,
  ): Promise<boolean> {
    const { stamped, rows } = articleRowsForSave(article, assets);
    const record: CorrectionsRecord | null =
      corrections.length > 0
        ? {
            schemaVersion: CORRECTIONS_SCHEMA_VERSION,
            articleId: article.id,
            corrections: [...corrections],
            updatedAt: new Date().toISOString(),
          }
        : null;
    return db.transaction(
      "rw",
      [db.articles, db.assets, db.corrections, db.keptFiles],
      async () => {
        if (await db.articles.get(article.id)) return false;
        await writeArticleRows(stamped, rows);
        if (record !== null) await db.corrections.put(record);
        if (keptFile !== undefined) await db.keptFiles.put(keptFile);
        return true;
      },
    );
  }

  /** Remember a successfully resolved URL without changing article content.
   * Optional provenance metadata survives export/import; older rows need no
   * migration because no store or index changes. Removed rows stay removed. */
  async rememberSourceUrl(articleId: string, url: string): Promise<void> {
    await db.transaction("rw", db.articles, async () => {
      const article = await this.open(articleId);
      if (!article || article.provenance.sourceUrl === url) return;
      const aliases = article.provenance.sourceAliases ?? [];
      if (aliases.includes(url)) return;
      await db.articles.update(articleId, {
        provenance: { ...article.provenance, sourceAliases: [...aliases, url] },
      });
    });
  }

  /**
   * has — the D7-07 dedupe-refuse check. The add dialog calls this
   * BEFORE save; if has returns true, the control surfaces
   * "Already in your library." and refuses the re-ingest.
   */
  async has(id: string): Promise<boolean> {
    return (await db.articles.get(id)) !== undefined;
  }

  /**
   * remove — D5-12 cascade-delete: removes the article AND every highlight,
   * note, location, asset, and reading-session row keyed to it, in a single
   * Dexie transaction. The transaction guarantees atomicity — either every
   * related row commits the delete, or all roll back (Pitfall 10 — no
   * orphaned highlights/notes; Phase 20 extends the same guarantee to
   * article-owned asset blobs — D20-15; issue #34 extends it to reading
   * sessions — removing the article removes its sessions, no ghosts).
   *
   * The compound-index range queries (highlights/location) mirror
   * highlightsStore.ts L66-69 and locationStore.ts: the `[articleId+revision]`
   * compound index is queried as an array range covering every revision of
   * the article. Notes cascade through their `highlightId` FK: collect the
   * to-be-deleted highlight ids, then delete every note whose highlightId
   * is in that set (issue #178: the highlights' note-write recovery drafts
   * ride the same set). Assets and reading sessions cascade through their
   * `articleId` index — ONE range delete line each inside this same
   * transaction (D17-13 shape).
   *
   * Issue #245 — collection-reference cleanup joins the boundary: the
   * transaction now also lists db.collections, and removeReferencesTo-
   * DeletedWork strips every collection entry referencing this article —
   * whole-work `article` entries AND `work-chapter` chapter targets (the
   * work's structure dies with the article) — before any content row
   * moves (ADR 0011: deleting the work removes its references; the confirm
   * dialog named exactly these collections via findCollectionsReferencing-
   * Work, which asks the ONE entryReferencesDeletedWork rule the cleanup
   * runs). A failure in either half rolls back BOTH: content deletion and
   * reference cleanup commit together or not at all. Unrelated collections
   * and surviving entries (their order, their updatedAt) are untouched;
   * a collection emptied by the strip survives as an empty collection.
   */
  async remove(id: string): Promise<void> {
    // The readonly-ARRAY overload: ELEVEN tables exceed the tuple overloads,
    // which stop at five (the saveBook/removeBook 12-07 precedent — the
    // standardized form).
    await db.transaction(
      "rw",
      [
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
        db.settings,
        db.collections,
        db.completions,
        db.pdfRepairs,
        db.corrections,
        db.keptFiles,
      ],
      async () => {
        // Issue #245 — the collection-reference strip runs FIRST, inside
        // this same transaction: a collections write failure aborts before
        // any content row moves, and a content failure rolls the strip
        // back — no half-deleted content/membership either way.
        await removeReferencesToDeletedWork({ kind: "article", articleId: id });

        // Issue #246 — the shared-completion strip joins the same boundary
        // (the booksStore.removeBook placement): the article's completion
        // row and its work-chapter rows go WITH the deletion — no orphaned
        // completion rows outliving their reading.
        await removeCompletionsForDeletedWork({ kind: "article", articleId: id });

        // Collect the to-be-deleted highlight ids BEFORE deleting them so
        // the notes cascade has the FK set. Within a Dexie transaction,
        // reads see the in-transaction state — querying AFTER the highlights
        // delete would return zero rows and the notes would orphan.
        const highlightIds = (
          await db.highlights
            .where("[articleId+revision]")
            .between([id, 0], [id, Number.MAX_SAFE_INTEGER])
            .primaryKeys()
        ).map((k) => (Array.isArray(k) ? k[0] : k));

        await db.articleNotes.where("articleId").equals(id).delete();
        await db.bookmarks.where("articleId").equals(id).delete();
        await db.articleNoteDrafts.where("articleId").equals(id).delete();
        await db.articles.delete(id);
        await db.pdfRepairs.delete(id);
        // Spec #68 / #71 — the article's corrections go with it (ADR 0014).
        await db.corrections.delete(id);
        // Issue #234 (ADR 0027) — a PDF kept for its Printed pages goes too.
        await db.keptFiles.delete(id);
        if (id === STARTER_ARTICLE_ID) {
          await db.settings.put({ key: STARTER_CHOICE_KEY, value: true });
        }

        // Highlights: delete every row for this article across all revisions.
        await db.highlights
          .where("[articleId+revision]")
          .between([id, 0], [id, Number.MAX_SAFE_INTEGER])
          .delete();

        // Notes: cascade through the collected highlight ids. The highlights'
        // primary key is the plain string `id` (not the compound
        // `[articleId+revision]` index), so .primaryKeys() returns string[].
        // The defensive map() guards against compound PKs in case a future
        // schema change alters the highlights primary key.
        if (highlightIds.length > 0) {
          await db.notes.where("highlightId").anyOf(highlightIds).delete();
          // Issue #178 — the highlights' note-write recovery drafts ride the
          // same confirmed deletion: the noteDrafts primary key IS the
          // highlightId, so the same id set bulk-deletes their rows (no
          // orphaned drafts outliving their highlights).
          await db.noteDrafts.bulkDelete(highlightIds);
        }

        // Location: delete every saved location for this article.
        await db.location
          .where("[articleId+revision]")
          .between([id, 0], [id, Number.MAX_SAFE_INTEGER])
          .delete();

        // Assets: every article-owned blob goes with the article (D20-15) —
        // the v6 articleId index range delete, same transaction.
        await db.assets.where("articleId").equals(id).delete();

        // Reading sessions: every visit row goes with the article (issue
        // #34 — no ghost history) — the v7 articleId index range delete,
        // same transaction.
        await db.readingSessions.where("articleId").equals(id).delete();
      },
    );
  }
}

/**
 * dexieLibrarySource — the module-level singleton. The add dialog (Task 2)
 * imports this directly to call has/save; compositeLibraryRepository uses
 * it internally for list/open.
 */
export const dexieLibrarySource = new DexieLibrarySource();

/**
 * compositeLibraryRepository — the D7-02 swap target. UNIONs in-memory
 * fixtures (the v1.0 corpus, bundled JSON) with Dexie-persisted ingested
 * articles. The module-level wrappers in src/content/repository.ts
 * (listArticles / openArticle) delegate to this composite, so FixtureList
 * and ArticleView read fixtures + ingested rows through the unchanged
 * single-import surface.
 *
 * id collision: ingested wins (the reader's local library takes precedence
 * over a bundled fixture). The merge iterates ingested first, fixtures
 * second; the `seen` set dedupes by id, so the first-seen (ingested) wins.
 */
export const compositeLibraryRepository: ArticleRepository = {
  async list() {
    const [starterRemoved, ingestedList] = await Promise.all([
      isStarterRemoved(),
      dexieLibrarySource.list(),
    ]);
    const seen = new Set<string>();
    const merged: CanonicalArticle[] = [];
    // Ingested first — wins on id collision (D7-07: reader's local library
    // takes precedence over bundled fixtures).
    for (const a of [...ingestedList, ...libraryFixtures]) {
      if (starterRemoved && a.id === STARTER_ARTICLE_ID) continue;
      if (!seen.has(a.id)) {
        seen.add(a.id);
        merged.push(a);
      }
    }
    return merged;
  },

  async open(id) {
    if (id === STARTER_ARTICLE_ID && (await isStarterRemoved())) return null;
    const ingested = await dexieLibrarySource.open(id);
    if (ingested) return ingested;
    return bundledFixtures.find((a) => a.id === id) ?? null;
  },
};
