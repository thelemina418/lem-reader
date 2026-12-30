// src/portability/bundle.ts
// Plan 09-01 Task 2 — the versioned export/import bundle envelope.
//
// Locked decisions (09-CONTEXT.md):
//   - D9-01: the bundle is a ZIP archive (lem-reader-bundle-v1.zip) carrying
//     bundle.json (this envelope) + manifest.json (SHA-256 integrity).
//   - D9-04: envelope shape follows ARCHITECTURE Pattern 7. schemaVersion
//     is the PORT-01/02 versioning hook (now the 1|2 union — see the Phase
//     12 note below) — an importer that sees a higher schemaVersion refuses
//     ("exported by a newer Lem Reader version"); NO silent partial import.
//     appVersion is diagnostic only.
//   - D9-12: preferences are ALWAYS present in the bundle (the apply choice
//     is made at import, not export).
//   - Phase 12 (Plan 12-07) — the Phase 9 books-absence note is now the
//     FILLED contract Pattern 7 anticipated: books ride the bundle. The
//     envelope widens additively per 12-RESEARCH Pattern 6: schemaVersion is
//     the 1|2 UNION (the ReaderSettingsSchema v1|v2 read precedent) — a v1
//     bundle (no books key) hydrates exactly as before, a v3+ bundle
//     forward-rejects (D9-04 preserved; the validateBundle peek threshold
//     moved to > 2), and writers emit schemaVersion 2 with an ALWAYS-present
//     books array (empty on book-free libraries — the field's presence is
//     the v2 write contract). Book rows compose BookSchema — the record
//     shape is never re-declared here — and their chapters ride `articles`
//     as ordinary articles (ingestionMeta.bookId survives serialization;
//     book tags travel inside BookSchema.tags exactly as article tags do).
//   - Phase 17 (Plan 17-04) — the union widens again on the same 12-07
//     discipline: schemaVersion is the 1|2|3 UNION. A v3 bundle carries
//     reader-owned metadata overrides (readerTitle/readerAuthor) inside
//     each article record via ArticleSchema composition — no separate
//     block (D17-12). v1/v2 bundles parse exactly as before; a v4+ bundle
//     forward-rejects (D9-04 preserved; the validateBundle peek threshold
//     moved to > 3), and writers emit schemaVersion 3
//     (ExportImportService.buildBundleBytes).
//   - Phase 20 (Plan 20-05) — the fourth application of the union
//     discipline: schemaVersion is the 1|2|3|4 UNION. A v4 bundle carries
//     image assets as raw zip entries at assets/<articleId>/<assetId> with
//     per-asset sha256 in the assets metadata array (IMG-04). v1/v2/v3
//     bundles parse exactly as before (assets hydrates to undefined); a
//     v5+ bundle forward-rejects (D9-04 preserved; the validateBundle peek
//     threshold moved to > 4), and writers emit schemaVersion 4 with an
//     ALWAYS-present assets array (empty on an asset-free library — the
//     field's presence is the v4 write contract, the books precedent).
//     The zip FILENAME stays lem-reader-bundle-v1.zip (D9-01 — the
//     filename is not the version contract).
//   - Issue #37 (reading-history milestone) — the fifth application of the
//     union discipline: schemaVersion is the 1|2|3|4|5 UNION. A v5 bundle
//     carries the library's reading sessions as a readingSessions array
//     composing ReadingSessionRecordSchema — one append-only row per visit
//     keyed by the per-visit uuid (decision #24). v1..v4 bundles parse
//     exactly as before (readingSessions hydrates to undefined); a v6+
//     bundle forward-rejects (D9-04 preserved; the validateBundle peek
//     threshold moved to > 5), and writers emit schemaVersion 5 with an
//     ALWAYS-present readingSessions array (empty on a session-free
//     library — the presence-is-the-contract books/assets precedent).
//     Sessions MERGE on import by their own primary key — a new visit id
//     always writes, an id already present locally keeps the LOCAL row (no
//     duplication, no clobbering); no new ConflictKind and no reader
//     choice (the Phase 20 assets ride-along precedent — a visit row is
//     recorded history, not a reader-authored decision).
//   - Issue #121 (the Discover destination) — the sixth application of the
//     union discipline: schemaVersion is the 1|..|6 UNION. A v6 bundle
//     carries the library's feed subscriptions as a subscriptions array
//     composing SubscriptionRecordSchema — one row per subscribed feed
//     whose bounded recent-item previews ride INSIDE the row as its local
//     cache (import makes NO network request — restoring a cache never
//     re-fetches). v1..v5 bundles parse exactly as before (subscriptions
//     hydrates to undefined); a v7+ bundle forward-rejects (D9-04
//     preserved; the validateBundle peek threshold moved to > 6), and
//     writers emit schemaVersion 6 with an ALWAYS-present subscriptions
//     array (empty on a subscription-free library — the
//     presence-is-the-contract precedent). Subscriptions MERGE on import
//     by the NORMALIZED VALIDATED FEED URL — a feedUrl already present
//     locally keeps the LOCAL row (its local cache is never clobbered by
//     the incoming one); a new feedUrl always writes (under a minted id
//     when the incoming id collides locally with a DIFFERENT feed); no new
//     ConflictKind and no reader choice (the reading-sessions ride-along
//     precedent — a subscription is recorded data, not a reader-authored
//     conflict decision).
//   - Issue #211 (article notes) — the eighth application of the union
//     discipline: schemaVersion is the 1|..|8 UNION. A v8 bundle carries the
//     library's saved article notes as an articleNotes array composing
//     ArticleNoteSchema — one independent reflection per row keyed by its
//     own uuid primary key, with the articleId association riding the row
//     (never a highlight or passage selector — the parent spec's locked
//     decision). v1..v7 bundles parse exactly as before (articleNotes
//     hydrates to undefined); a v9+ bundle forward-rejects (D9-04
//     preserved; the validateBundle peek threshold moved to > 8), and
//     writers emit schemaVersion 8 with an ALWAYS-present articleNotes
//     array (empty on a note-free library — the presence-is-the-contract
//     precedent). Article notes merge through a dedicated
//     "article-note-id" ConflictKind with the established
//     skip/overwrite/keep-both semantics (the note-id precedent — a
//     reader-authored record with a reader decision, not ride-along
//     history), so conflicts preserve the chosen outcome, the row's tags,
//     and its article association.
//
//   - Issue #236 (stable structural destinations) — the NINTH application of
//     the union discipline: schemaVersion is the 1|..|9 UNION. A v9 bundle
//     carries structural snapshots (chapters + generated reading parts) the
//     way v3 carried reader overrides: INSIDE each article record via
//     ArticleSchema composition (article.structure) — NO separate envelope
//     block. v1..v8 bundles parse exactly as before (their articles carry no
//     structure and the reader derives it locally); a v10+ bundle
//     forward-rejects (D9-04 preserved; the validateBundle peek threshold
//     moved to > 9), and writers emit schemaVersion 9. The importer
//     validates revision/range compatibility of every incoming snapshot
//     against the winning row's canonical content BEFORE accepting it — an
//     invalid snapshot is stripped (never trusted, never a refusal; it is
//     always re-derivable).
//
//   - Issue #248 (collections round trip) — the TENTH application of the
//     union discipline: schemaVersion is the 1|..|10 UNION. A v10 bundle
//     carries the library's collections (CollectionSchema composition), the
//     shared per-TARGET completion records (CompletionRecordSchema), and the
//     collections' remembered active entries (CollectionActiveEntrySchema)
//     as three ALWAYS-present arrays — the presence-is-the-contract
//     books/assets/readingSessions/subscriptions/articleNotes precedent
//     (empty arrays on a collection-free library). The required structural
//     snapshots a work-chapter target needs ride the v9 mechanism (inside
//     each article row); the ordered entry identities, names, and targets
//     ride the Collection rows themselves. v1..v9 bundles parse exactly as
//     before (all three hydrate to undefined); a v11+ bundle forward-rejects
//     (D9-04 preserved; the validateBundle peek threshold moved to > 10),
//     and writers emit schemaVersion 10.
//
//   - Issue #41 (ADR 0012 — ordered highlight slots) — the ELEVENTH
//     application of the union discipline: schemaVersion is the 1|..|11
//     UNION. A v11 bundle's preferences block carries the ordered 1..10 slot
//     list with stable identities and the default as an identity (settings
//     schemaVersion 9). No new block: the change rides the preferences
//     block's own versioned schema. v1..v10 bundles parse exactly as before
//     — an older five-slot preferences block migrates pre-parse (generated
//     identities, the default mapped from its index); a v12+ bundle
//     forward-rejects (the validateBundle peek threshold moved to > 11),
//     and writers emit schemaVersion 11.
//
//   - Spec #68 / issue #77 (ADR 0014 — corrections are a layer over the
//     preserved original) — the TWELFTH application of the union
//     discipline: schemaVersion is the 1|..|12 UNION. A v12 bundle carries
//     the `corrections` block — one CorrectionsRecord per corrected
//     article, in its own block (corrections live in their own table,
//     never on the article row, so they never ride ArticleSchema). The
//     articles block still carries the ORIGINAL. v1..v11 bundles parse
//     exactly as before (the block hydrates to undefined and import never
//     touches local corrections); a v13+ bundle forward-rejects (the
//     validateBundle peek threshold reads BUNDLE_WRITER_VERSION), and
//     writers emit schemaVersion 12. Import re-applies every incoming
//     correction to the WINNING original through the engine; ones that
//     don't fit are kept as not applied, never stripped (conflicts.ts).
//
//   - Spec #81 / issue #83 (ADR 0015 — embeds as captured cards) — the
//     THIRTEENTH application: schemaVersion is the 1|..|13 UNION. No new
//     block: embed cards ride inside article rows (ArticleSchema gains the
//     embed-card block kind). The bump exists because an older build would
//     reject such an article at parse time; with it, the older build's
//     validateBundle peek gives its calm "made by a newer version" refusal
//     instead. v1..v12 bundles parse exactly as before (they hold no cards),
//     a v14+ bundle forward-rejects, and writers emit schemaVersion 13.
//
//   - Issue #144 (cross-device text identity) — the FOURTEENTH application:
//     schemaVersion is the 1|..|14 UNION. No new block: locations,
//     highlights and articles' structure snapshots gain an optional
//     `textId`. The bump exists because an older build strips the unknown
//     field at parse time, so its manifest recompute would call the bundle
//     corrupted; with it, the older build refuses calmly as "made by a newer
//     version". v1..v13 bundles parse exactly as before; their records
//     without a textId take the one of the article they travelled with
//     (src/portability/legacyTextIds.ts). A v15+ bundle forward-rejects, and
//     writers emit schemaVersion 14.
//
//   - Issue #169 (ADR 0022 — theme families with a Light/Dark appearance)
//     — the FIFTEENTH application: schemaVersion is the 1|..|15 UNION. No
//     new block: the preferences block carries the theme as a family plus
//     a required appearance (settings schemaVersion 10). The bump exists
//     because an older build would reject the new theme values at parse
//     time; with it, the older build refuses calmly as "made by a newer
//     version". v1..v14 bundles parse exactly as before — their flat theme
//     migrates pre-parse (src/settings/settingsMigration.ts); a v16+ bundle
//     forward-rejects, and writers emit schemaVersion 15.
//
//   - Issue #171 (ADR 0022 — named custom themes) — the SIXTEENTH
//     application: schemaVersion is the 1|..|16 UNION. No new block: the
//     preferences block carries the reader's named custom themes
//     (customThemes, each with a Light and a Dark version) and the device's
//     customThemeId in place of the two customLightTheme / customDarkTheme
//     records (settings schemaVersion 11). The bump exists because an older
//     build strips the unknown keys at parse time — losing every custom
//     theme and failing the manifest recompute; with it, the older build
//     refuses calmly as "made by a newer version". v1..v15 bundles parse
//     exactly as before — their two records merge pre-parse into one theme
//     named "Custom" (src/settings/settingsMigration.ts); a v17+ bundle
//     forward-rejects, and writers emit schemaVersion 16.
//
//   - Issue #208 (ADR 0023 — Contents review, PDF books) — the SEVENTEENTH
//     application: schemaVersion is the 1|..|17 UNION. No new block: books
//     may be PDF books (source "pdf-upload") carrying the reader's chapter
//     choice, and corrections may rename a heading. The bump exists because
//     an older build would reject both at parse time; with it, the older
//     build refuses calmly as "made by a newer version". v1..v16 bundles
//     parse exactly as before (they hold neither); a v18+ bundle
//     forward-rejects, and writers emit schemaVersion 17.
//
//   - Issue #234 (ADR 0027 — Printed pages) — the EIGHTEENTH application:
//     schemaVersion is the 1|..|18 UNION. A v18 bundle carries the
//     `keptFiles` block: one metadata row per PDF kept for Printed pages
//     (the raw bytes ride the zip at files/<ownerId>.pdf, re-verified on
//     import like an image asset), and articles/books may carry the
//     reader's printedPages / lastView choices. The bump exists because an
//     older build would strip both — silently dropping a file and a choice
//     the reader made; with it, the older build refuses calmly as "made by
//     a newer version". v1..v17 bundles parse exactly as before (the block
//     hydrates to undefined); a v19+ bundle forward-rejects, and writers
//     emit schemaVersion 18.
//
//   - Issue #243 (CONTEXT.md "Library name") — the NINETEENTH application:
//     schemaVersion is the 1|..|19 UNION. A v19 bundle carries everything
//     a v18 bundle does plus the reader's Library name as the top-level
//     `libraryName` field — absent when the library is unnamed (it reads as
//     the default, "My library"). It is library data, not a preference, so
//     it rides outside the preferences block and its apply choice; import
//     adopts it only into a library that has no name of its own
//     (src/persistence/libraryNameStore.ts). The bump exists because an
//     older build strips the unknown field at parse time and would import
//     without the name; with it, the older build refuses calmly as "made by
//     a newer version". v1..v18 bundles parse exactly as before (no name —
//     the local name is untouched); a v20+ bundle forward-rejects, and
//     writers emit schemaVersion 19.
//
//   - Issue #259 (CONTEXT.md "Mark unread") — the TWENTIETH application:
//     schemaVersion is the 1|..|20 UNION. No new block: completion rows may
//     carry `markedUnreadAt`, the moment the reader last returned that
//     reading to unread (visits begun before it no longer count toward in
//     progress). The bump exists because an older build strips the unknown
//     field at parse time — reviving given-up Time read and failing the
//     manifest recompute; with it, the older build refuses calmly as "made
//     by a newer version". v1..v19 bundles parse exactly as before (no row
//     carries a stamp); import keeps the later of the incoming and local
//     stamps (conflicts.ts). A v21+ bundle forward-rejects, and writers
//     emit schemaVersion 20.
//
//   - Bookmarks and skipped sections (CONTEXT.md) — the TWENTY-FIRST
//     application: schemaVersion is the 1|..|21 UNION. A v21 bundle carries
//     the `bookmarks` block, and highlight rows may carry `skips`. The bump
//     exists because an older build strips both at parse time, so its
//     manifest recompute would call the bundle corrupted; with it, the older
//     build refuses calmly as "made by a newer version". v1..v20 bundles
//     parse exactly as before (neither occurs); a v22+ bundle
//     forward-rejects, and writers emit schemaVersion 21.
//
// This module COMPOSES the existing record schemas — no record shape is
// re-declared here (REUSE-DO-NOT-FORK; the schemas are the STATE-04 trust
// boundary shared with every Dexie read/write path).
import { z } from "zod";
import {
  ArticleNoteSchema,
  ArticleSchema,
  BookmarkRecordSchema,
  BookSchema,
  CollectionActiveEntrySchema,
  CollectionSchema,
  CompletionRecordSchema,
  CorrectionsRecordSchema,
  HighlightRecordSchema,
  LibraryNameSchema,
  LocationRecordSchema,
  NoteRecordSchema,
  ReaderSettingsSchema,
  ReadingSessionRecordSchema,
  SubscriptionRecordSchema,
} from "../content/schema";

/**
 * AssetExportMeta — one exported image asset's metadata row (IMG-04 /
 * 20-RESEARCH Pattern 6). The RAW bytes never live in bundle.json — they
 * ride the zip as the `entry` named here, and the importer re-verifies
 * byteLength + sha256 against this metadata (mismatch → corrupted, the
 * never-throw refusal channel). Field notes:
 *   - assetId is the assetRef BODY (img-<12 lowercase hex> — the shared
 *     img-<12hex> contract with src/content/schema.ts assetRef and
 *     assetsStore's AssetRecordSchema; duplicated here as a VALUE-level
 *     regex because bundle.ts must stay free of persistence/db imports).
 *   - contentType is the closed five-type sniff gate (D20-08/D20-10) —
 *     the same set AssetRecordSchema locks.
 *   - sha256 is hex-64 lowercase of the entry's raw bytes.
 *   - entry is the canonical SERVICE-GENERATED zip path
 *     assets/<articleId>/<assetId>; the importer requires the exact
 *     canonical construction from the row's own ids (never trusts a
 *     bundle-supplied free-text path — T-20-20).
 */
export const AssetExportMetaSchema = z.object({
  articleId: z.string().min(1),
  assetId: z.string().regex(/^img-[a-z0-9]{12}$/),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]),
  byteLength: z.number().int().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  entry: z.string().regex(/^assets\/[^/]+\/img-[a-z0-9]{12}$/),
});
export type AssetExportMeta = z.infer<typeof AssetExportMetaSchema>;

/**
 * KeptFileExportMeta — one exported kept PDF's metadata row (issue #234,
 * ADR 0027). The raw bytes ride the zip as `entry`; the importer
 * re-verifies byteLength, sha256 and the source fingerprint against the
 * bytes, and attaches the file only to a written article or book whose
 * saved fingerprint it matches. Field notes:
 *   - ownerId is the article id, or the PDF book id (the id charset of
 *     both record grammars).
 *   - fingerprint is the source fingerprint the owner saved when it was
 *     added (originalHtmlHash / originalFileHash).
 *   - entry is the canonical SERVICE-GENERATED path files/<ownerId>.pdf
 *     (never a bundle-supplied free-text path — the T-20-20 rule).
 */
export const KeptFileExportMetaSchema = z.object({
  ownerId: z.string().regex(/^[a-z0-9-]+$/),
  contentType: z.literal("application/pdf"),
  fingerprint: z.string().min(1),
  byteLength: z.number().int().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  entry: z.string().regex(/^files\/[a-z0-9-]+\.pdf$/),
});
export type KeptFileExportMeta = z.infer<typeof KeptFileExportMetaSchema>;

export const ExportBundleSchema = z
  .object({
    // PORT-01/02 versioning hook — the 1|..|10 union reads all ten
    // generations; v11+ forward-rejects (D9-04). Phase 17 (17-04): v3 carries
    // reader-owned metadata overrides (readerTitle/readerAuthor) inside each
    // article row via ArticleSchema composition (D17-12). Phase 20 (20-05):
    // v4 carries the assets metadata array (raw bytes ride the zip). Issue
    // #37: v5 carries the readingSessions array. Issue #121: v6 carries the
    // subscriptions array (previews ride inside each row). Issue #236: v9
    // articles may carry the structural snapshot (article.structure — the
    // v3 overrides mechanism, no separate block). Issue #248: v10 carries
    // the collections/completions/collectionActiveEntries arrays.
    schemaVersion: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
      z.literal(7),
      z.literal(8),
      z.literal(9),
      z.literal(10),
      z.literal(11),
      z.literal(12),
      z.literal(13),
      z.literal(14),
      z.literal(15),
      z.literal(16),
      z.literal(17),
      z.literal(18),
      z.literal(19),
      z.literal(20),
      z.literal(21),
    ]),
    exportedAt: z.string().datetime(), // ISO-8601
    appVersion: z.string(), // diagnostic only (D9-04)
    articles: z.array(ArticleSchema), // Dexie articles ONLY — fixtures never serialize
    locations: z.array(LocationRecordSchema),
    highlights: z.array(HighlightRecordSchema),
    notes: z.array(NoteRecordSchema),
    preferences: ReaderSettingsSchema, // always present (D9-12)
    fixtureIds: z.array(z.string()), // ids of bundled fixtures the reader's records reference
    // Phase 12 (Plan 12-07) — absent on v1 bundles (hydrates to undefined);
    // ALWAYS present on v2 writes (empty array on book-free libraries).
    books: z.array(BookSchema).optional(),
    // Phase 20 (Plan 20-05) — absent on v1/v2/v3 bundles (hydrates to
    // undefined); ALWAYS present on v4 writes (empty array on asset-free
    // libraries — the presence-is-the-contract books precedent).
    assets: z.array(AssetExportMetaSchema).optional(),
    // Issue #37 — absent on v1..v4 bundles (hydrates to undefined); ALWAYS
    // present on v5 writes (empty array on a session-free library — the
    // presence-is-the-contract books/assets precedent). Composes
    // ReadingSessionRecordSchema — one append-only row per visit (decision
    // #24); the per-visit uuid primary key is the merge key at import.
    readingSessions: z.array(ReadingSessionRecordSchema).optional(),
    // Issue #121 — absent on v1..v5 bundles (hydrates to undefined); ALWAYS
    // present on v6 writes (empty array on a subscription-free library — the
    // presence-is-the-contract precedent). Composes SubscriptionRecordSchema
    // — one row per subscribed feed whose bounded recent-item previews ride
    // INSIDE the row as its local cache; the NORMALIZED feed URL is the merge
    // key at import (a duplicate feedUrl keeps the LOCAL row and its cache).
    subscriptions: z.array(SubscriptionRecordSchema).optional(),
    // Required on v7; older bundles leave the destination choice untouched.
    starterRemoved: z.boolean().optional(),
    // Issue #211 — absent on v1..v7 bundles (hydrates to undefined); ALWAYS
    // present on v8 writes (empty array on a note-free library — the
    // presence-is-the-contract books/assets/readingSessions/subscriptions
    // precedent). Composes ArticleNoteSchema — one independent reflection
    // per row, keyed by its own uuid primary key; the articleId association
    // rides the row (never a highlight or passage selector — the parent
    // spec's locked decision). The id is the merge/conflict key at import
    // (the note-id precedent — a reader-authored record, not ride-along
    // history).
    articleNotes: z.array(ArticleNoteSchema).optional(),
    // Issue #248 — absent on v1..v9 bundles (hydrates to undefined); ALWAYS
    // present on v10 writes (empty arrays on a collection-free library —
    // the presence-is-the-contract precedent). Each composes its OWN
    // persisted record schema — the record shapes are never re-declared
    // here (REUSE-DO-NOT-FORK): collections carry the reader's ordered
    // arrangements (names, entry identities, whole-article/book/chapter
    // targets — ADR 0011: references, never owned content); completions
    // carry the shared per-target finished truth (the computed targetKey is
    // the merge key at import); collectionActiveEntries carry the
    // navigation-only Continue memory (validated against the written
    // collection's CURRENT entries at import). Targets are validated
    // against the WINNING post-import library in conflicts.ts — an invalid
    // collection is refused + reported at the boundary, never written.
    collections: z.array(CollectionSchema).optional(),
    completions: z.array(CompletionRecordSchema).optional(),
    collectionActiveEntries: z.array(CollectionActiveEntrySchema).optional(),
    // Spec #68 / issue #77 — absent on v1..v11 bundles (hydrates to
    // undefined); ALWAYS present on v12 writes (empty array on a
    // correction-free library — the presence-is-the-contract precedent).
    // Composes CorrectionsRecordSchema — one row per corrected article,
    // keyed by articleId, holding the ORDERED corrections list. Outcomes
    // never ride: import re-derives them against the winning original.
    corrections: z.array(CorrectionsRecordSchema).optional(),
    // Issue #234 (ADR 0027) — absent on v1..v17 bundles (hydrates to
    // undefined); ALWAYS present on v18+ writes (empty array when no PDF is
    // kept — the presence-is-the-contract precedent). Metadata only: the
    // bytes ride the zip.
    keptFiles: z.array(KeptFileExportMetaSchema).optional(),
    // Issue #243 — the reader's Library name. Absent on v1..v18 bundles and
    // on a v19 export of an unnamed library (the default is never stored or
    // exported — its absence IS the default).
    libraryName: LibraryNameSchema.optional(),
    // Bookmarks — absent on v1..v20 bundles; ALWAYS present on v21 writes
    // (empty array when there are none).
    bookmarks: z.array(BookmarkRecordSchema).optional(),
  })
  .refine((bundle) => bundle.schemaVersion < 7 || bundle.starterRemoved !== undefined, {
    message: "Version 7 bundles must include the starter article choice",
    path: ["starterRemoved"],
  });
export type ExportBundle = z.infer<typeof ExportBundleSchema>;

/** The schemaVersion writers emit — and the newest one the importer reads
 * (anything above it forward-refuses at the validateBundle peek). The ONE
 * place a version bump changes; tests read it instead of a literal. */
export const BUNDLE_WRITER_VERSION = 21 as const;

/** The D9-01 locked download filename for the whole-library zip export. */
export const BUNDLE_FILENAME = "keepbook-bundle-v1.zip";
