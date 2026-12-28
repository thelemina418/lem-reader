// src/persistence/db.ts
// Reserved Dexie schema for Phase 2 (D-08). Phase 1 does NOT read or write
// through Dexie — fixtures are bundled JSON imported at build time, read via
// an in-memory ArticleRepository.
//
// CRITICAL (Pitfall 9): this `version(1)` declaration is shipped ONCE in
// Phase 1 and MUST NEVER be edited. Phase 2 extends the schema by appending a
// second version block WITHOUT touching this declaration. All slots
// are reserved now to minimize future version bumps.
//
// Index syntax: "primaryKey, index1, index2, &uniqueIndex, [compound+index]"
import { Dexie, type Table } from "dexie";
import type { BookmarkRecord } from "../content/schema";
import type { ArticleNote } from "./articleNotesStore";
import type {
  Book,
  Collection,
  CollectionActiveEntry,
  CompletionRecord,
  HighlightColor,
  FeedItemPreview,
} from "../content/schema";

/** Shape of a row in the `settings` store (composite reader-prefs record). */
export interface SettingsRecord {
  key: string; // "reader-prefs"
  value: unknown; // validated via ReaderSettingsSchema on read (settingsStore)
}

/** Shape of a row in the `location` store (STATE-01, compound key [articleId+revision]).
 * Dexie's `[articleId+revision]` store declaration creates a COMPOUND primary
 * key constructed from the row's `articleId` and `revision` properties — NOT
 * a field literally named "[articleId+revision]". The key is queried as the
 * array `[articleId, revision]` via db.location.get([id, rev]). */
export interface LocationRecordRow {
  schemaVersion: 1;
  articleId: string;
  revision: number;
  graphemeOffset: number;
  savedAt: string;
  /** Spec #68 / #71 — the text-stamp fingerprint of the substrate the
   * offset refers to (src/content/sameText.ts); absent = the original.
   * Non-indexed: no version bump. */
  fingerprint?: string;
  /** #144 — the original's cross-device text identity (non-indexed). */
  textId?: string;
}

/** Shape of a row in the `highlights` store (Phase 5 — ANNO-05/06/07, STATE-03).
 * Mirrors HighlightRecordSchema (src/content/schema.ts); the compound index
 * `[articleId+revision]` is queried as an array range for cross-revision
 * lookup (D5-01). The row does NOT carry a literal "[articleId+revision]"
 * field — Dexie derives the compound key from `articleId` + `revision`.
 * `tags` (issue #116), `color` (issue #118), and `customColor` (issue #196)
 * are plain non-indexed row fields — NO Dexie version bump (only INDEXED
 * properties require a version-block declaration; no query keys on
 * annotation tags, the named highlight color, or the custom snapshot; the
 * readerTitle precedent). */
export interface HighlightRecordRow {
  schemaVersion: 1;
  id: string;
  articleId: string;
  revision: number;
  /** Spec #68 / #71 — the substrate `position` refers to (absent = original). */
  fingerprint?: string;
  /** #144 — the original's cross-device text identity (non-indexed). */
  textId?: string;
  position: { start: number; end: number };
  quote: { prefix: string; exact: string; suffix: string };
  createdAt: string;
  tags?: string[];
  color?: HighlightColor;
  customColor?: string;
  skips?: { start: number; end: number }[];
}

/** Shape of a row in the `notes` store (Phase 5 — ANNO-02, STATE-03).
 * 1:1 with a HighlightRecord via the `highlightId` index. text is plain
 * string (never HTML — Pitfall 8). */
export interface NoteRecordRow {
  schemaVersion: 1;
  id: string;
  highlightId: string;
  text: string;
  updatedAt: string;
}

/** Shape of a row in the `noteDrafts` store (issue #178 — the note-write
 * recovery draft). ONE row per highlight whose note edit has not landed yet:
 * the write-through mirror of the annotation state hook's in-memory pending
 * draft, so recovery does not depend on a browser unload event. Mirrors
 * NoteDraftRecordSchema (src/content/schema.ts — the
 * HighlightRecordRow/HighlightRecordSchema twin discipline). The primary key
 * IS the highlightId — 1:1 with the highlight, the recovery scope itself; no
 * secondary index (a draft is only ever read/deleted by its own highlight).
 * Deliberately OUTSIDE the versioned export bundle (local-first recovery —
 * the exporter reads via loadAll* seams and never touches this store). */
export interface NoteDraftRecordRow {
  schemaVersion: 1;
  highlightId: string; // primary key — FK → HighlightRecord.id (the recovery scope)
  text: string; // reader-authored; plain string (never HTML — Pitfall 8)
  updatedAt: string; // ISO-8601 — the staleness key against a newer landed note
}

/** Shape of a row in the `assets` store (Phase 20 — IMG-03/IMG-04, D20-15).
 * Article-owned image blobs whose lifecycle is exactly the owning article's:
 * saved together (one transaction), replaced together on re-ingest, deleted
 * together. Mirrors AssetRecordSchema (src/persistence/assetsStore.ts — the
 * HighlightRecordRow/HighlightRecordSchema twin discipline). The compound
 * primary key `[articleId+assetId]` is queried as the array
 * `[articleId, assetId]` via db.assets.bulkGet (the v1 location
 * [articleId+revision] precedent — NOT a field literally named
 * "[articleId+assetId]"), and the `articleId` index powers the
 * single-transaction range deletes in DexieLibrarySource.remove / removeBook
 * / the re-ingest upsert replacement (D20-07 — no orphan blobs). */
export interface AssetRecordRow {
  articleId: string; // FK → articles.id
  assetId: string; // img-<12hex> content-hash (the assetRef body)
  contentType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";
  byteLength: number;
  data: Blob; // IndexedDB-native blob storage → createObjectURL-direct
  createdAt: string; // ISO-8601
}

/** Shape of a row in the `keptFiles` store (issue #234 — ADR 0027). The
 * original PDF of an article (ownerId = the article id) or of a PDF book
 * (ownerId = the book id), kept ONLY while the reader has Printed pages
 * turned on for it: turning them off deletes the row, and removing the
 * article or book deletes it with them. Mirrors KeptFileRecordSchema
 * (src/persistence/keptFilesStore.ts — the AssetRecordRow twin discipline).
 * `fingerprint` is the source fingerprint saved when it was added (the
 * article's originalHtmlHash, the book's originalFileHash), so a kept file
 * is always the file the text came from. */
export interface KeptFileRecordRow {
  ownerId: string; // FK → articles.id or books.id
  contentType: "application/pdf";
  fingerprint: string;
  byteLength: number;
  data: Blob;
  keptAt: string; // ISO-8601
}

/** Shape of a row in the `readingSessions` store (issue #34 — reading-history
 * milestone). ONE append-only row per visit (decision #24): mirrors
 * ReadingSessionRecordSchema (src/content/schema.ts — the
 * HighlightRecordRow/HighlightRecordSchema twin discipline). The row is
 * upserted by its per-visit `id` primary key as the visit's totals refine
 * (flush discipline) — never duplicated per visit, never deleted except by
 * the article cascade. The `articleId` index powers the single-transaction
 * range deletes in DexieLibrarySource.remove / removeBook (the v6 assets
 * precedent), and the `startedAt` index powers recency reads for the future
 * stats surfaces. */
export interface ReadingSessionRecordRow {
  schemaVersion: 1;
  id: string; // crypto.randomUUID() — the per-visit primary key
  articleId: string; // FK → articles.id
  startedAt: string; // ISO-8601
  endedAt: string; // ISO-8601 — last flushed moment of the visit
  startOffset: number; // D-05 canonical grapheme offset
  endOffset: number; // D-05 canonical grapheme offset
  activeSeconds: number; // idle-capped active time (integer seconds)
}

/** Shape of a row in the `subscriptions` store (issue #121 — the Discover
 * destination). ONE row per subscribed feed: mirrors SubscriptionRecordSchema
 * (src/content/schema.ts — the HighlightRecordRow/HighlightRecordSchema twin
 * discipline). The primary key is the per-subscription uuid; the `feedUrl`
 * index (the NORMALIZED validated feed URL) powers the dedupe-refuse lookup
 * before every save and the import merge ("merges a duplicate by normalized
 * validated feed URL"). The bounded recent-item previews ride the row as its
 * local cache — refreshed only by the Discover surface's explicit refresh
 * moments (issue #123); nothing re-fetches on import. */
export interface SubscriptionRecordRow {
  schemaVersion: 1;
  id: string; // crypto.randomUUID() — the per-subscription primary key
  feedUrl: string; // normalized — the merge/dedupe key
  title: string; // the feed's own name
  description?: string;
  items: FeedItemPreview[];
  subscribedAt: string; // ISO-8601
  lastFetchedAt?: string; // ISO-8601 — last SUCCESSFUL fetch (issue #123)
}

export class LemReaderDB extends Dexie {
  // Declared table properties give TypeScript a handle on the stores reserved
  // by the version blocks below. Without these, `db.settings.get(...)` would
  // fail tsc (Phase 2 Plan 02 settingsStore + Plan 03 locationStore need the
  // typed access). 02-PATTERNS.md line 106 notes Phase 2 may add these (LOW
  // risk — runtime behavior is unaffected; Dexie already resolves the stores
  // by name from the version declarations).
  // Local recovery snapshots are independent of ordinary article writes and
  // export/import. One unconsumed repair per work; never evicted implicitly.
  pdfRepairs!: Table<{ articleId: string; value: unknown }, string>;
  // Spec #68 / issue #71 (ADR 0014): the corrections table — ONE row per
  // article, keyed by articleId, holding the ordered corrections list
  // (CorrectionsRecordSchema, validated on every read by correctionsStore).
  // Never written into the article row; deleted with the article.
  corrections!: Table<{ articleId: string } & Record<string, unknown>, string>;
  // Bookmarks: one row per marked place (BookmarkRecordSchema).
  bookmarks!: Table<BookmarkRecord, string>;
  articleNotes!: Table<ArticleNote, string>;
  articleNoteDrafts!: Table<ArticleNote, string>;
  settings!: Table<SettingsRecord, string>;
  location!: Table<LocationRecordRow, [string, number]>;
  articles!: Table<
    {
      id: string;
      revision: number;
      source?: string;
      addedAt?: string;
      ingestionMeta?: unknown;
      provenance?: unknown;
      blocks?: unknown;
      footnotes?: unknown;
      lang?: string;
      tags?: string[];
      // Phase 12 (ING-05): the bookId FK → books.id powers grouping reads
      // (D12-01). Additive-optional — existing rows parse unchanged (Pitfall 9).
      bookId?: string;
      // Phase 17 (META-01, D17-12): reader-owned display overrides stored as
      // plain row fields. NO Dexie version bump: only INDEXED properties
      // require a version-block declaration (Dexie design — object stores
      // accept any row properties), and no Phase 17 query keys on overrides
      // (search is the in-memory haystack). The ingestionMeta precedent
      // landed bumpless the same way; the v1..v5 blocks below stay
      // byte-unchanged and there is NO upgrade callback (Pitfall 9;
      // 17-RESEARCH OQ3 Option A).
      readerTitle?: string;
      readerAuthor?: string;
      // The same bumpless mechanism extended: reader-owned display overrides
      // for the provenance date and source link. Plain non-indexed row
      // fields — NO Dexie version bump (only INDEXED properties require a
      // version-block declaration; no query keys on overrides).
      readerPublishedAt?: string;
      readerSourceUrl?: string;
      // Issue #236 — the optional structural snapshot rides the row as a
      // plain non-indexed field (the readerPublishedAt precedent): NO Dexie
      // version bump (only INDEXED properties require a version-block
      // declaration), no query keys on it. Validated through
      // ArticleSchema/WorkStructureSchema at every read seam.
      structure?: unknown;
      // Spec #68 / #78 — a PDF-repaired original's text identity (plain
      // non-indexed field, NO version bump; see ArticleSchema).
      repairStamp?: string;
      // Issue #234 (ADR 0027) — Printed pages on, and the view last read
      // in: reader choices, plain non-indexed fields (NO version bump).
      printedPages?: true;
      lastView?: "printed-pages";
    },
    string
  >;
  // Phase 5: real row types replace the Phase 1 placeholder annotations
  // (LOW risk — runtime-unaffected; Dexie resolves stores by name from the
  // version declarations, not from TS types). Mirrors the Phase 02-02
  // definite-assignment precedent. NO Dexie version bump (Pitfall 9 — the v1/v2
  // declaration blocks below are byte-unchanged; the v1 store declarations
  // for highlights and notes are already sufficient — NO new version block is
  // added this phase).
  highlights!: Table<HighlightRecordRow, string>;
  notes!: Table<NoteRecordRow, string>;
  // Phase 12 (ING-05, Plan 12-03): the books table is typed by Book
  // (z.infer of BookSchema — src/content/schema.ts is the single source of
  // truth). Definite-assignment annotation mirrors the Phase 02-02
  // precedent; runtime-unaffected (Dexie resolves stores by name from the
  // version declarations below).
  books!: Table<Book, string>;
  // Phase 20 (IMG-03/IMG-04, Plan 20-03): the assets table stores article-
  // owned image blobs keyed by the compound [articleId+assetId] primary key
  // (the location [articleId+revision] precedent). Definite-assignment
  // annotation mirrors the books! precedent above; runtime-unaffected
  // (Dexie resolves the store by name from the v6 declaration below).
  assets!: Table<AssetRecordRow, [string, string]>;
  // Issue #34 (reading-history milestone): the readingSessions table stores
  // one append-only row per visit keyed by the per-visit uuid. Definite-
  // assignment annotation mirrors the assets! precedent; runtime-unaffected
  // (Dexie resolves the store by name from the v7 declaration below).
  readingSessions!: Table<ReadingSessionRecordRow, string>;
  // Issue #121 (the Discover destination): the subscriptions table stores
  // one row per subscribed feed keyed by the per-subscription uuid. The
  // `feedUrl` index powers the dedupe-refuse lookup + the import merge by
  // normalized feed URL. Definite-assignment annotation mirrors the
  // readingSessions! precedent; runtime-unaffected (Dexie resolves the
  // store by name from the v8 declaration below).
  subscriptions!: Table<SubscriptionRecordRow, string>;
  // Issue #178 (the note-write recovery draft): the noteDrafts table stores
  // one local-only row per highlight whose note edit has not landed yet,
  // keyed by the highlightId itself. Definite-assignment annotation mirrors
  // the subscriptions! precedent; runtime-unaffected (Dexie resolves the
  // store by name from the v9 declaration below).
  noteDrafts!: Table<NoteDraftRecordRow, string>;
  // Issue #242 (collections): the collections table stores one row per
  // reader-named collection, keyed by the per-collection uuid, with the
  // ordered entries riding the record (the BookSchema.chapterArticleIds
  // ordered-array precedent — ADR 0011: collections reference, never own).
  // Typed directly by Collection (z.infer of CollectionSchema — schema.ts is
  // the single source of truth; the books! Table<Book> precedent).
  collections!: Table<Collection, string>;
  // Issue #246 (shared completion): the completions table stores ONE row per
  // reading target (the ADR 0011 non-ownership discipline — completion lives
  // on the target, never on a membership), keyed by the COMPUTED
  // completionTargetKey string (content/completion.ts — the same
  // normalization that makes a book-chapter target and its chapter article
  // ONE reading). Typed directly by CompletionRecord (z.infer of
  // CompletionRecordSchema — schema.ts is the single source of truth).
  completions!: Table<CompletionRecord, string>;
  // Issue #247 (Continue collection): the collectionActiveEntries table
  // stores ONE row per collection — the remembered ACTIVE entry, keyed by
  // the collection id itself (1:1 with the collection — the recovery scope
  // is the collection; the v9 noteDrafts highlightId-keyed precedent).
  // NAVIGATION CONTEXT ONLY: the row carries a stable entry id and no
  // offset, so it can never become a second saved passage position (ADR
  // 0011/0001). Typed directly by CollectionActiveEntry (z.infer of
  // CollectionActiveEntrySchema — schema.ts is the single source of truth).
  collectionActiveEntries!: Table<CollectionActiveEntry, string>;
  // Issue #234 (ADR 0027): a PDF kept for Printed pages, one row per owning
  // article or PDF book, keyed by that owner's id (v16 below).
  keptFiles!: Table<KeptFileRecordRow, string>;

  constructor() {
    super("lem-reader");
    this.version(1).stores({
      // Phase 2: saved articles (may mirror fixture imports + future user imports)
      articles: "id, revision",
      // Phase 2: reader preferences (theme, typography, mode)
      settings: "key",
      // Phase 2: STATE-01 reading location, keyed by [articleId+revision]
      location: "[articleId+revision]",
      // Phase 5: ANNO highlights; compound key for orphan detection
      highlights: "id, [articleId+revision]",
      // Phase 5: ANNO notes attached to highlights
      notes: "id, highlightId",
    });
    // ── Phase 2 (STATE-04 anchor + Pitfall 9): the second version block is an APPEND ──
    // The first version declaration above is byte-unchanged (Pitfall 9 — never
    // edit a shipped version block; that breaks the upgrade chain for any
    // client that already opened it). Re-declaring the same reserved stores
    // at the second version is a schema no-op in Dexie ≥3 (the slots were
    // already declared in the first block); the new version anchors the
    // STATE-04 migration hook and gives a clean place to evolve the stores in
    // later phases. The first block wrote ZERO records (Phase 1 reads bundled
    // JSON only), so no data migration is needed.
    this.version(2).stores({
      articles: "id, revision",
      settings: "key",
      location: "[articleId+revision]",
    });
    // ── Phase 7 (D7-02 + Pitfall 9): the third version block is an APPEND. ──
    // v1/v2 byte-unchanged. v3 adds `source` + `addedAt` indexes to `articles`
    // for filter-by-origin (compositeLibraryRepository in 07-06) and
    // sort-by-recency. NO `.upgrade()` callback — additive indexes only; Dexie
    // re-indexes on next open without row migration. The articles store wrote
    // ZERO records in v1/v2 (fixtures are bundled JSON imported at build time,
    // read via an in-memory ArticleRepository — see src/content/repository.ts);
    // v3 is the first version that writes user rows (ingested articles from
    // Phase 7's /api/ingest pipeline). The remaining stores (settings,
    // location, highlights, notes) are re-declared at their existing shapes
    // because Dexie requires the full stores object at each version; their
    // values match v2 verbatim. The table-property type annotation widening at
    // L68 mirrors the documented Phase 5 highlights/notes transition
    // (PATTERNS.md L403-407 — definite-assignment annotation, runtime-unaffected).
    this.version(3).stores({
      articles: "id, revision, source, addedAt",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
    });
    // ── Phase 8 (D8-05 + Pitfall 9): the fourth version block is an APPEND. ──
    // v1/v2/v3 byte-unchanged. v4 adds the `*tags` multi-entry index on
    // `articles` for Plan 03's chip-filter derivation + Plan 04's tag-edit
    // surface (D8-05 — document-tag namespace). The `*tags` syntax (per
    // RESEARCH §Pattern 2 L393) declares a MULTI-ENTRY index: a row carrying
    // `tags: ["essay", "philosophy"]` produces two index entries so
    // `db.articles.where("tags").equals("essay")` finds it. NO `.upgrade()`
    // callback — additive index only; Dexie re-indexes on next open (mirrors
    // the v3 additive-index precedent at L131-137). Existing v3 rows hydrate
    // `tags: undefined`/`[]` via the ArticleSchema `.default([])` mechanism
    // landed in Plan 01 (Pitfall 9 — additive; the absent field is filled on
    // Zod read, NOT written back to the row). D8-08 (auto-prune): a tag no
    // longer carried by any article disappears from `loadAllTags()` on the
    // next read — the `*tags` index makes future Dexie-only queries possible
    // but the current `loadAllTags` implementation uses `toArray()` + an
    // in-memory Set for simplicity (see src/ingestion/library/tagsStore.ts).
    // The remaining stores are re-declared at their existing shapes because
    // Dexie requires the full stores object at each version; their values
    // match v3 verbatim.
    this.version(4).stores({
      articles: "id, revision, source, addedAt, *tags",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
    });
    // ── Phase 12 (D12-01..D12-04 + Pitfall 9): the fifth version block is an
    // APPEND. ──
    // v1/v2/v3/v4 byte-unchanged. v5 adds the `bookId` index on `articles`
    // (grouping reads — D12-01 expandable book rows key on it) plus the NEW
    // `books` store ("id, title, *tags" — the *tags multi-entry index powers
    // D12-04 book-tag filtering, mirroring the v4 articles *tags mechanism).
    // NO `.upgrade()` callback — additive indexes + a new store that starts
    // EMPTY; Dexie re-indexes on next open without row migration (the v3/v4
    // additive precedent at L132-164). Existing v4 article rows simply omit
    // `bookId` (absent from the index — additive, Pitfall 9); the books
    // store bootstraps empty until the first .epub upload saves into it
    // (12-03 booksStore.saveBook). The remaining stores are re-declared at
    // their existing shapes because Dexie requires the full stores object at
    // each version; their values match v4 verbatim.
    this.version(5).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
    });
    // ── Phase 20 (D20-15 + Pitfall 9): the sixth version block is an
    // APPEND. ──
    // v1..v5 byte-unchanged. v6 adds the NEW `assets` store — article-owned
    // image blobs (IMG-03/IMG-04): compound primary key [articleId+assetId]
    // (the v1 location [articleId+revision] precedent) + the `articleId`
    // index powering the one-transaction range deletes in
    // DexieLibrarySource.remove / removeBook / the re-ingest upsert
    // replacement (D20-07 — a figure that now refuses leaves no orphan
    // blob). NO `.upgrade()` callback — a new store that starts EMPTY; Dexie
    // creates it on next open without row migration (the v3/v4/v5 additive
    // precedent). The remaining stores are re-declared at their existing
    // shapes because Dexie requires the full stores object at each version;
    // their values match v5 verbatim.
    this.version(6).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
      assets: "[articleId+assetId], articleId",
    });
    // ── Issue #34 (reading-history milestone + Pitfall 9): the seventh
    // version block is an APPEND. ──
    // v1..v6 byte-unchanged. v7 adds the NEW `readingSessions` store — one
    // append-only row per visit (decision #24): primary key `id` (the
    // per-visit uuid), the `articleId` index powering the cascade range
    // deletes in DexieLibrarySource.remove / removeBook (a session's
    // lifecycle is exactly its article's — the v6 assets/D20-15 precedent),
    // and the `startedAt` index for recency reads. NO `.upgrade()` callback —
    // a new store that starts EMPTY; Dexie creates it on next open without
    // row migration (the v3/v4/v5/v6 additive precedent). The v6 → v7
    // upgrade therefore preserves every existing row untouched (articles,
    // highlights, notes, locations, books, assets, settings) — proven by
    // tests/unit/persistence/reading-sessions-migration.spec.ts. The
    // remaining stores are re-declared at their existing shapes because
    // Dexie requires the full stores object at each version; their values
    // match v6 verbatim.
    this.version(7).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
      assets: "[articleId+assetId], articleId",
      readingSessions: "id, articleId, startedAt",
    });
    // ── Issue #121 (the Discover destination + Pitfall 9): the eighth
    // version block is an APPEND. ──
    // v1..v7 byte-unchanged. v8 adds the NEW `subscriptions` store — one row
    // per subscribed feed (issue #121): primary key `id` (the
    // per-subscription uuid), the `feedUrl` index powering the
    // dedupe-refuse lookup before every save and the import merge ("merges
    // a duplicate by normalized validated feed URL"). NO `.upgrade()`
    // callback — a new store that starts EMPTY; Dexie creates it on next
    // open without row migration (the v3/v4/v5/v6/v7 additive precedent).
    // The v7 → v8 upgrade therefore preserves every existing row untouched
    // (articles, highlights, notes, locations, books, assets, settings,
    // reading sessions) — proven by
    // tests/unit/persistence/subscriptions-migration.spec.ts. The remaining
    // stores are re-declared at their existing shapes because Dexie
    // requires the full stores object at each version; their values match
    // v7 verbatim.
    this.version(8).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
      assets: "[articleId+assetId], articleId",
      readingSessions: "id, articleId, startedAt",
      subscriptions: "id, feedUrl",
    });
    // ── Issue #178 (the note-write recovery draft + Pitfall 9): the ninth
    // version block is an APPEND. ──
    // v1..v8 byte-unchanged. v9 adds the NEW `noteDrafts` store — one
    // local-only recovery draft per highlight whose note edit has not
    // landed yet (issue #178): primary key `highlightId` (1:1 with the
    // highlight — the recovery scope itself), no secondary index (a draft
    // is only ever read/deleted by its own highlight). NO `.upgrade()`
    // callback — a new store that starts EMPTY; Dexie creates it on next
    // open without row migration (the v3..v8 additive precedent). The
    // v8 → v9 upgrade therefore preserves every existing row untouched
    // (articles, highlights, notes, locations, books, assets, settings,
    // reading sessions, subscriptions) — proven by
    // tests/unit/persistence/note-drafts-migration.spec.ts. The store is
    // deliberately OUTSIDE the versioned export bundle (local-first
    // recovery): the exporter reads via loadAll* seams and the importer's
    // puts-only apply never touches it. The remaining stores are
    // re-declared at their existing shapes because Dexie requires the full
    // stores object at each version; their values match v8 verbatim.
    this.version(9).stores({
      articles: "id, revision, source, addedAt, *tags, bookId",
      settings: "key",
      location: "[articleId+revision]",
      highlights: "id, [articleId+revision]",
      notes: "id, highlightId",
      books: "id, title, *tags",
      assets: "[articleId+assetId], articleId",
      readingSessions: "id, articleId, startedAt",
      subscriptions: "id, feedUrl",
      noteDrafts: "highlightId",
    });
    // Additive stores; passage notes and every prior schema remain unchanged.
    this.version(10).stores({
      articleNotes: "id, articleId",
      articleNoteDrafts: "id, articleId",
    });
    // ── Issue #242 (collections + Pitfall 9): the eleventh version block is
    // an APPEND. ──
    // v1..v10 byte-unchanged. v11 adds the NEW `collections` store — one row
    // per reader-named collection (issue #242): primary key `id` (the
    // per-collection uuid), the `updatedAt` index powering the collections-
    // list recency sort. NO `.upgrade()` callback — a new store that starts
    // EMPTY; Dexie creates it on next open without row migration (the
    // v3..v9 additive precedent, and the v10 delta-declaration precedent:
    // only the new store is declared — Dexie ≥3 inherits every unmentioned
    // store from the prior version unchanged). The v10 → v11 upgrade
    // therefore preserves every existing row untouched (articles, highlights,
    // notes, locations, books, assets, settings, reading sessions,
    // subscriptions, note drafts, article notes) — proven by
    // tests/unit/persistence/collections-migration.spec.ts.
    this.version(11).stores({
      collections: "id, updatedAt",
    });
    // ── Issue #246 (shared completion + Pitfall 9): the twelfth version
    // block is an APPEND. ──
    // v1..v11 byte-unchanged. v12 adds the NEW `completions` store — one
    // row per reading target (issue #246): primary key `targetKey` (the
    // computed completionTargetKey identity), no secondary index (a record
    // is only ever read by its target's key, or folded wholesale for the
    // snapshot). NO `.upgrade()` callback — a new store that starts EMPTY;
    // Dexie creates it on next open without row migration (the v3..v10
    // additive precedent, and the v11 delta-declaration precedent: only the
    // new store is declared — Dexie ≥3 inherits every unmentioned store
    // from the prior version unchanged). The v11 → v12 upgrade therefore
    // preserves every existing row untouched — proven by
    // tests/unit/persistence/completions-migration.spec.ts.
    this.version(12).stores({
      completions: "targetKey",
    });
    // ── Issue #247 (Continue collection + Pitfall 9): the thirteenth
    // version block is an APPEND. ──
    // v1..v12 byte-unchanged. v13 adds the NEW `collectionActiveEntries`
    // store — one row per collection (issue #247): primary key `collectionId`
    // (1:1 with the collection), no secondary index (a record is only ever
    // read/written by its own collection, or swept by that collection's
    // deletion). NO `.upgrade()` callback — a new store that starts EMPTY;
    // Dexie creates it on next open without row migration (the v3..v11
    // additive precedent, and the v11/v12 delta-declaration precedent: only
    // the new store is declared — Dexie ≥3 inherits every unmentioned store
    // from the prior version unchanged). The v12 → v13 upgrade therefore
    // preserves every existing row untouched — proven by
    // tests/unit/persistence/collection-active-entries-migration.spec.ts.
    this.version(13).stores({
      collectionActiveEntries: "collectionId",
    });
    this.version(14).stores({
      pdfRepairs: "articleId",
    });
    // Spec #68 / issue #71 — the corrections store: primary key `articleId`
    // (1:1 with the article), no secondary index. Delta declaration, NO
    // `.upgrade()` callback — a new store that starts EMPTY; every existing
    // row survives untouched (tests/unit/persistence/corrections-migration.spec.ts).
    this.version(15).stores({
      corrections: "articleId",
    });
    // Issue #234 (ADR 0027) — the kept-files store: primary key `ownerId`
    // (an article id or a PDF book id, 1:1 with its owner), no secondary
    // index. Delta declaration, NO `.upgrade()` callback — a new store that
    // starts EMPTY; every existing row survives untouched
    // (tests/unit/persistence/kept-files-migration.spec.ts).
    this.version(16).stores({
      keptFiles: "ownerId",
    });
    // The bookmarks store: primary key `id`, with `articleId` for one
    // reading's bookmarks. Delta declaration, NO `.upgrade()` callback — a
    // new store that starts EMPTY; every existing row survives untouched
    // (tests/unit/persistence/bookmarks-migration.spec.ts).
    this.version(17).stores({
      bookmarks: "id, articleId",
    });
  }
}

export const db = new LemReaderDB();
