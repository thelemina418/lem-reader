// src/portability/ExportImportService.ts
// Plan 09-04 — the PORT-01/PORT-02 service core: the serialize →
// parse/validate → atomic-apply pipeline over the 09-01..09-03 substrate.
//
// Locked decisions (09-CONTEXT.md):
//   - D9-01: the bundle is a ZIP carrying bundle.json + manifest.json.
//   - D9-02: fflate is the zip library; fflate exposes entry names
//     unsanitized, so the Zip Slip guard (zipSlip.ts) is app-level and runs
//     on EVERY entry before any use (wired into validateBundle below).
//   - D9-03: SHA-256 integrity manifest; the importer recomputes per block
//     and refuses on mismatch — the transaction never starts.
//   - D9-04: schemaVersion z.literal(1); a NEWER schemaVersion is peeked
//     BEFORE the full schema parse and refused calmly (no Zod error wall,
//     no silent partial import).
//   - D9-05: export delivery (Blob + <a download>) lives in download.ts +
//     the 09-05 UI — this module produces the bytes.
//   - D9-12: preferences are ALWAYS exported (always-present in the
//     envelope); the apply choice is made at import.
//
// Pitfalls honored (09-RESEARCH.md):
//   - Pitfall 11 #2 (validate-before-write): validateBundle surfaces ALL
//     Zod issues as a list, never only the first, and every refusal returns
//     BEFORE any transaction can start.
//   - Pitfall 11 #7 / SC#4 (data minimization): page numbers and any
//     page-derived data never enter the bundle — offsets are grapheme
//     positions into normalizeText by construction (the record schemas
//     carry no page field at all).
//   - Pitfall 1 (no async-non-Dexie work inside the Dexie transaction):
//     applyImport's closure contains ONLY awaited db.*.put calls; the
//     ResolvedImportPlan from 09-03 is fully-computed data.
//
// fflate import discipline (D9-02, tree-shaking per the fflate README):
// ONLY the four named identifiers zipSync, unzipSync, strToU8, strFromU8
// may ever be imported from "fflate" in src/ — nothing else.
import {
  STARTER_CHOICE_KEY,
  isStarterRemoved,
  isStarterRemovedAfterImport,
} from "../persistence/starterArticleStore";
import {
  LIBRARY_NAME_KEY,
  libraryNameToImport,
  loadLibraryName,
} from "../persistence/libraryNameStore";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { bundledFixtures } from "../fixtures";
import { dexieLibrarySource } from "../ingestion/LibrarySource";
import { db } from "../persistence/db";
import type { AssetRecordRow, KeptFileRecordRow, LocationRecordRow } from "../persistence/db";
import { listBooks } from "../persistence/booksStore";
import { requestPersistentStorageOnce } from "../persistence/persistentStorage";
import { loadAllHighlights } from "../persistence/highlightsStore";
import { loadAllNotes } from "../persistence/notesStore";
import { loadAllArticleNotes } from "../persistence/articleNotesStore";
import { loadAllBookmarks } from "../persistence/bookmarksStore";
import { loadAllLocations } from "../persistence/locationStore";
import { loadAllReadingSessions } from "../persistence/readingSessionsStore";
import { loadAllSubscriptions } from "../persistence/subscriptionsStore";
import { loadAllCompletions } from "../persistence/completionsStore";
import { listCollections } from "../persistence/collectionsStore";
import { loadAllCollectionActiveEntries } from "../persistence/collectionActiveEntriesStore";
import { loadAllCorrectionRecords } from "../persistence/correctionsStore";
import { loadSettings } from "../persistence/settingsStore";
import { MAX_ARTICLE_ASSET_BYTES, MAX_ASSET_BYTES, PDF_MAX_BYTES } from "../ingestion/types";
import { DEFAULT_SETTINGS } from "../settings/defaults";
import {
  hasLegacyLibrarySort,
  hasLegacyTheme,
  migrateReaderSettings,
} from "../settings/settingsMigration";
import { BUNDLE_WRITER_VERSION, ExportBundleSchema } from "./bundle";
// Issue #45 — the build identity (version + commit) lives with the channel.
import { resolveAppVersion } from "../channel/channel";
import type { ExportBundle, AssetExportMeta, KeptFileExportMeta } from "./bundle";
import { computeManifest, emptyBlockHash, sha256Hex } from "./manifest";
import type { Manifest } from "./manifest";
import { isSafeEntryName } from "./zipSlip";
import { stampLegacyTextIds } from "./legacyTextIds";
import type {
  ResolvedImportPlan,
  ValidatedImportAsset,
  ValidatedImportKeptFile,
} from "./conflicts";
import { loadAllAssets } from "../persistence/assetsStore";
import { backupItemCount } from "../ingestion/library/readerContent";
import { loadAllKeptFiles, pdfFingerprint } from "../persistence/keptFilesStore";
import { bookCoverAssetIds } from "../ingestion/library/effectiveMetadata";

// ── Export side (PORT-01) ────────────────────────────────────────────────────

/**
 * buildBundle — read the record sources (five Phase-9 sources + books
 * since Phase 12 + assets since Phase 20 + reading sessions since issue
 * #37) through the Zod-validated loaders (STATE-04 — never raw db.* reads,
 * never N+1 per-article loaders), derive fixtureIds, self-check the
 * envelope, and zip bundle.json (pretty, human-debuggable — negligible
 * after DEFLATE) + manifest.json (minified).
 *
 * Returns the zipped bytes PLUS the article count of the EXACT set the
 * bundle serialized (Issue #8): the count rides the build's own read — the
 * settings panel's export summary never re-lists the library and can never
 * disagree with the file it just handed the reader. Dexie articles ONLY —
 * fixtures never ride the bundle.
 *
 * fixtureIds (D9-04): the ids of bundled fixtures the reader's records
 * actually reference — highlights.articleId, locations.articleId, and notes
 * via their OWNING highlight's articleId (notes reference highlights, not
 * articles). Fixtures themselves NEVER serialize (ARCHITECTURE L615); on
 * import, 09-03's Pattern 8 lookup re-resolves fixture-keyed highlights
 * against the receiving build's bundled fixture copies.
 *
 * The ExportBundleSchema.parse call is the exporter's SELF-CHECK: it
 * validates its own output before zipping. A throw here is an export-side
 * bug surfaced to the caller (the 09-05 UI catches and reports calmly) —
 * it can never produce a half-valid bundle.
 */
export interface ExportBuild {
  /** The zipped bundle bytes (bundle.json + manifest.json + assets). */
  bytes: Uint8Array<ArrayBuffer>;
  /** How many article rows the bundle carries (the same `articles` array
   * the envelope was parsed from — Dexie rows, fixtures never ride). */
  articleCount: number;
  /** Issue #156 — the back-up reminder's item count over the same rows
   * (`backupItemCount`: articles other than the starter, highlights,
   * highlight notes and article notes), so a finished export resets the
   * reminder against exactly what it carried. */
  backupItemCount: number;
}

export async function buildBundle(): Promise<ExportBuild> {
  const [
    articles,
    highlights,
    notes,
    articleNotes,
    locations,
    settingsResult,
    booksResult,
    assetRows,
    readingSessions,
    subscriptions,
    starterRemoved,
    collectionsResult,
    completions,
    collectionActiveEntries,
    correctionRecords,
    keptFileRows,
    libraryName,
    bookmarks,
  ] = await Promise.all([
    dexieLibrarySource.list(), // Dexie articles ONLY — fixtures never ride
    loadAllHighlights(),
    loadAllNotes(),
    // Issue #211 — saved article notes ride the v8 bundle. Plain-array
    // whole-library read with the calm corrupt-row drop (the
    // loadAllNotes/loadAllHighlights precedent); drafts stay LOCAL-ONLY
    // device state (the NoteDraftRecord discipline) and never serialize.
    loadAllArticleNotes(),
    loadAllLocations(),
    loadSettings(), // ok ⇒ settings (first run yields DEFAULT_SETTINGS);
    // !ok ⇒ storage trouble — still export, with defaults (D9-12
    // always-present; the reader's records must not be hostage to a
    // settings-read failure).
    listBooks(), // Phase 12 (12-07) — Book records ride the v2 bundle.
    // Same D9-12-shaped tolerance as settings: !ok ⇒ storage trouble —
    // still export the records that DID read (books: []; chapters keep
    // riding articles with ingestionMeta.bookId, so machine B re-groups
    // them only if the book row also traveled — the never-silent ethos is
    // served by refusing to hostage the whole export to one store read).
    loadAllAssets(), // Phase 20 (20-05) — asset blobs ride the v4 bundle.
    // Plain-array whole-library read with calm corrupt-row drops (the
    // loadAllHighlights precedent): one drifted row never blocks the
    // reader's export.
    loadAllReadingSessions(), // Issue #37 — visit history rides the v5 bundle.
    // Plain-array whole-library read with calm corrupt-row drops (the
    // loadAllHighlights/loadAllLocations precedent) — a single corrupt
    // history row never blocks the reader's export.
    loadAllSubscriptions(), // Feed subscriptions ride the v6 bundle.
    isStarterRemoved(), // The explicit starter choice rides the v7 bundle.
    // Plain-array whole-library read with calm corrupt-row drops (the
    // loadAllReadingSessions precedent); the bounded previews ride INSIDE
    // each row — the bundle carries the cache, import never re-fetches.
    // Issue #248: the collection state rides the v10 bundle. listCollections
    // is the Zod-validated seam (corrupt rows dropped calmly); the same
    // D9-12-shaped tolerance as books: a !ok read still exports — the
    // reader's records are never hostage to one store read.
    listCollections(),
    // Plain-array whole-library reads with calm corrupt-row drops (the
    // loadAllCompletions/loadAllCollectionActiveEntries discipline) — one
    // drifted row never blocks the reader's export.
    loadAllCompletions(), // Shared target completion rides the v10 bundle.
    loadAllCollectionActiveEntries(), // Continue memories ride the v10 bundle.
    // Spec #68 / #77 — corrections ride the v12 bundle beside their
    // originals. Validated whole-table read with calm corrupt-row drops.
    loadAllCorrectionRecords(),
    // Issue #234 (ADR 0027) — PDFs kept for Printed pages ride the v18
    // bundle (the assets read discipline: corrupt rows dropped calmly).
    loadAllKeptFiles(),
    // Issue #243 — the Library name rides the v19 bundle (null = unnamed;
    // the field is then left out — the default is never exported).
    loadLibraryName(),
    loadAllBookmarks(),
  ]);
  const preferences = settingsResult.ok ? settingsResult.settings : DEFAULT_SETTINGS;
  // Writers ALWAYS emit the books field on v2 (empty array on a book-free
  // library) — the field's presence is the v2 write contract (bundle.ts).
  const books = booksResult.ok ? booksResult.books : [];

  // Phase 20 (20-05, IMG-04): the asset export set — only rows whose owning
  // article rides the bundle. Fixtures never serialize and a stray row for
  // a removed article drops here (minimization — it would only become an
  // inert orphan entry on import). Blob → bytes → sha256 all happen HERE,
  // outside any transaction (there is none on the export path; the note
  // keeps the 09-04 no-crypto-in-closures rule explicit for future edits).
  const articleIds = new Set(articles.map((a) => a.id));
  // Issue #207 — a book's cover is an asset owned by the BOOK id; it rides
  // with its book exactly as figures ride with their article.
  for (const book of books) articleIds.add(book.id);
  const exportAssetRows = assetRows.filter((row) => articleIds.has(row.articleId));
  const assetEntries: Record<string, Uint8Array> = {};
  const assets: AssetExportMeta[] = [];
  for (const row of exportAssetRows) {
    // ArrayBuffer-backed view (TS 7 BufferSource — the 09-01 lesson); a
    // fresh copy so the hashed bytes are exactly the zipped bytes.
    const bytes = new Uint8Array(await row.data.arrayBuffer());
    // Entry names are SERVICE-GENERATED from validated id fields only —
    // never bundle-supplied free text (T-20-20; both ids are regex-locked
    // by the store seam + AssetExportMetaSchema).
    const entry = `assets/${row.articleId}/${row.assetId}`;
    assetEntries[entry] = bytes;
    assets.push({
      articleId: row.articleId,
      assetId: row.assetId,
      contentType: row.contentType,
      byteLength: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      entry,
    });
  }

  // Issue #234 (ADR 0027) — a kept PDF rides with the article or book that
  // keeps it, and only while Printed pages are on for it (a stray row for a
  // removed owner, or one whose owner turned them off, drops here — the
  // assets minimization precedent). The bytes ride the zip at a
  // SERVICE-GENERATED name built from the regex-locked owner id.
  const printedOwners = new Set<string>([
    ...articles.filter((a) => a.printedPages === true).map((a) => a.id),
    ...books.filter((b) => b.printedPages === true).map((b) => b.id),
  ]);
  const keptFileEntries: Record<string, Uint8Array> = {};
  const keptFiles: KeptFileExportMeta[] = [];
  for (const row of keptFileRows) {
    if (!printedOwners.has(row.ownerId)) continue;
    const bytes = new Uint8Array(await row.data.arrayBuffer());
    const entry = `files/${row.ownerId}.pdf`;
    keptFileEntries[entry] = bytes;
    keptFiles.push({
      ownerId: row.ownerId,
      contentType: row.contentType,
      fingerprint: row.fingerprint,
      byteLength: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      entry,
    });
  }

  // fixtureIds: referenced article ids ∩ bundled fixture ids. Issue #211:
  // an article note references its article DIRECTLY (no owning highlight —
  // never a synthesized passage attachment), so its articleId joins the
  // referenced set alongside highlights/locations/passage-note owners.
  // Issue #248: a collection entry targets its reading DIRECTLY (ADR 0011 —
  // a reference, never owned content), so article and book-chapter target
  // ids join the referenced set too — a fixture-anchored collection entry
  // keeps its fixture marked as referenced exactly like a fixture-backed
  // highlight does.
  const highlightById = new Map(highlights.map((h) => [h.id, h]));
  const referenced = new Set<string>();
  for (const h of highlights) referenced.add(h.articleId);
  for (const l of locations) referenced.add(l.articleId);
  for (const an of articleNotes) referenced.add(an.articleId);
  for (const b of bookmarks) referenced.add(b.articleId);
  for (const n of notes) {
    const owner = highlightById.get(n.highlightId);
    if (owner !== undefined) referenced.add(owner.articleId);
  }
  for (const c of collectionsResult.ok ? collectionsResult.collections : []) {
    for (const e of c.entries) {
      if (e.target.kind === "article" || e.target.kind === "book-chapter") {
        referenced.add(e.target.articleId);
      }
    }
  }
  // Corrections ride only with an article that rides (fixtures have no row
  // and are not correctable; a stray row for a removed article drops here —
  // the assets minimization precedent).
  const corrections = correctionRecords.filter((r) => articleIds.has(r.articleId));
  const fixtureIds = bundledFixtures.filter((f) => referenced.has(f.id)).map((f) => f.id);
  const collections = collectionsResult.ok ? collectionsResult.collections : [];

  const bundle = ExportBundleSchema.parse({
    // Phase 12 (12-07) + Phase 17 (17-04) + Phase 20 (20-05) + issue #37 +
    // issue #121 + issue #211 + issue #236 + issue #248: Version 10 carries
    // collections/completions/collectionActiveEntries as three ALWAYS-present
    // arrays (empty on a collection-free library — the presence-is-the-
    // contract books/assets precedent); versions 1–9 remain readable.
    // Version 7 preserves starter removal. Issue #41: version 11 marks the
    // preferences block's ordered slot list with stable identities (settings
    // schemaVersion 9) — no new block. Issue #77: version 12 carries the
    // corrections block (BUNDLE_WRITER_VERSION).
    schemaVersion: BUNDLE_WRITER_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: resolveAppVersion(),
    articles,
    locations,
    highlights,
    notes,
    // Issue #211 — ALWAYS present on v8 writes (empty array on a note-free
    // library) — the field's presence is the v8 write contract (the
    // books/assets/readingSessions/subscriptions precedent).
    articleNotes,
    preferences,
    fixtureIds,
    books,
    // ALWAYS present on v4 writes (empty array on an asset-free library) —
    // the field's presence is the v4 write contract (the books precedent).
    assets,
    // ALWAYS present on v5 writes (empty array on a session-free library) —
    // the field's presence is the v5 write contract (the books/assets
    // precedent).
    readingSessions,
    // ALWAYS present on v6 writes (empty array on a subscription-free
    // library) — the field's presence is the v6 write contract (the
    // books/assets/readingSessions precedent).
    subscriptions,
    // ALWAYS present on v10 writes (empty arrays on a collection-free
    // library) — the field's presence is the v10 write contract (the
    // books/assets/readingSessions/subscriptions/articleNotes precedent).
    collections,
    completions,
    collectionActiveEntries,
    // ALWAYS present on v12 writes (empty array on a correction-free
    // library) — the presence-is-the-contract precedent.
    corrections,
    // ALWAYS present on v18+ writes (empty array when no PDF is kept).
    keptFiles,
    starterRemoved,
    ...(libraryName !== null ? { libraryName } : {}),
    // ALWAYS present on v21+ writes (empty array when there are none).
    bookmarks,
  });

  const manifest = await computeManifest(bundle);
  // The SAME zipSync call carries the text entries (strToU8 values) and the
  // raw asset entries (Uint8Array values) — the A5 Wave-0 proof in
  // bundle-v4.spec.ts locks fflate's mixed-value behavior byte-exact.
  const bytes = zipSync({
    "bundle.json": strToU8(JSON.stringify(bundle, null, 2)),
    "manifest.json": strToU8(JSON.stringify(manifest)),
    ...assetEntries,
    ...keptFileEntries,
  });
  return {
    bytes,
    articleCount: articles.length,
    backupItemCount: backupItemCount({ articles, highlights, notes, articleNotes }),
  };
}

// ── Import validation side (PORT-02, pre-write) ──────────────────────────────

/** The seven calm-reportable refusal kinds (09-RESEARCH Code Examples). The
 * 09-05 UI maps each kind to one locked .status string — this union is the
 * entire failure vocabulary of the import pipeline. */
export type ImportRefusal =
  | { kind: "not-a-zip" }
  | { kind: "unsafe-entry"; name: string }
  | { kind: "missing-entry"; name: string }
  | { kind: "newer-schema-version"; bundleVersion: number }
  | { kind: "invalid"; issues: string[] } // ALL Zod issues, never just the first (Pitfall 11 #2)
  | { kind: "corrupted"; failedBlocks: string[] } // manifest mismatches, by block name
  // Issue #235 (ADR 0028) — a kept PDF over this build's cap: a newer build
  // exported it (a stale tab or offline copy is importing). Not corruption.
  | { kind: "kept-file-too-large"; byteLength: number };

/** validateBundle's result: the validated bundle + recomputed manifest + the
 * per-asset rows that verified against their zip entries (Phase 20 20-05 —
 * entry bytes included; rows whose entry was missing or bomb-filtered are
 * simply absent, and the no-broken-refs gate in conflicts.ts turns that
 * absence into the honest per-article skip), or a specific refusal. The
 * `{ ok, … } | { ok, refusal }` shape follows the settingsStore/
 * locationStore discriminated-result convention (never throw to the
 * reader). */
export type BundleValidationResult =
  | {
      ok: true;
      bundle: ExportBundle;
      manifest: Manifest;
      assets: ValidatedImportAsset[];
      /** Issue #234 — the kept PDFs whose zip entries verified. */
      keptFiles: ValidatedImportKeptFile[];
    }
  | { ok: false; refusal: ImportRefusal };

/** Decompression-bomb cap (T-9-02): an entry DECLARING an uncompressed
 * originalSize above this is never inflated — fflate's filter skips it
 * before any allocation. 200 MiB is far above any honest prototype-scale
 * bundle and far below memory trouble. */
const MAX_ENTRY_ORIGINAL_SIZE = 200_000_000;

/**
 * validateBundle — the pre-write validation pipeline, in this exact order
 * (each stage's refusal short-circuits everything after it — and NO stage
 * writes anything; the Dexie transaction in applyImport can only start
 * after this returns ok):
 *
 *   1. unzipSync over the file bytes with the fflate filter capping
 *      f.originalSize at MAX_ENTRY_ORIGINAL_SIZE (bomb guard). Any throw →
 *      not-a-zip.
 *   2. isSafeEntryName on EVERY entry key — one bad name refuses the WHOLE
 *      bundle (SC#2 hard gate; fflate exposes names unsanitized, D9-02).
 *   3. Required entries bundle.json + manifest.json → missing-entry.
 *   4. JSON.parse + PEEK schemaVersion: a number > 3 → newer-schema-version
 *      BEFORE the full schema parse (the calm refusal instead of a Zod
 *      error wall — 09-RESEARCH anti-pattern; v3 bundles parse normally
 *      since Phase 17 17-04 — overrides ride them; v2 since Phase 12).
 *   5. ExportBundleSchema.safeParse → invalid with ALL issues mapped to
 *      "path: message" strings.
 *   6. computeManifest over the parsed bundle, compared block-by-block
 *      against the claimed manifest → corrupted with the failed names.
 *
 * Prototype-pollution safety (T-9-14): JSON.parse itself does not invoke
 * setters, and z.object strips unknown keys by default — including
 * underscore-prefixed `__proto__`-style keys in Zod 4 — so the parsed
 * bundle the caller receives carries ONLY schema-known fields. Literal
 * enums (schemaVersion, kinds, theme, …) reject every unexpected value;
 * any problem surfaces loudly through the issues list, never silently.
 */
export async function validateBundle(file: File): Promise<BundleValidationResult> {
  // 1. Unzip with the bomb cap. A filtered (over-cap) entry is skipped by
  //    fflate without ever being inflated — if that entry was required, the
  //    pipeline refuses below with missing-entry rather than allocating.
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (f) => f.originalSize <= MAX_ENTRY_ORIGINAL_SIZE,
    });
  } catch {
    return { ok: false, refusal: { kind: "not-a-zip" } };
  }

  // 2. SC#2 hard gate — EVERY entry, no exceptions, before any entry use.
  for (const name of Object.keys(entries)) {
    if (!isSafeEntryName(name)) {
      return { ok: false, refusal: { kind: "unsafe-entry", name } };
    }
  }

  // 3. Required entries.
  const bundleBytes = entries["bundle.json"];
  const manifestBytes = entries["manifest.json"];
  if (bundleBytes === undefined || manifestBytes === undefined) {
    return {
      ok: false,
      refusal: {
        kind: "missing-entry",
        name: bundleBytes === undefined ? "bundle.json" : "manifest.json",
      },
    };
  }

  // 4. Peek the version BEFORE the full parse → calm "newer version"
  //    refusal. A bundle.json that is not valid JSON at all is an invalid
  //    bundle (the issues list carries it); it can never reach Zod.
  //    Phase 12 (12-07): the threshold moved from > 1 to > 2 — v2 bundles
  //    (books-capable) parse. Phase 17 (17-04): > 2 → > 3 — v3 bundles
  //    (metadata-override-capable) parse. Phase 20 (20-05): > 3 → > 4 — v4
  //    bundles (asset-capable) parse. Issue #37: > 4 → > 5 — v5 bundles
  //    (reading-session-capable) parse. Issue #121: > 5 → > 6 — v6 bundles
  //    (subscription-capable) parse. Issue #211: > 6 → > 7 — v7 bundles
  //    (starter-removal-capable) parse. Issue #236: > 8 → > 9 — v9 bundles
  //    (structure-snapshot-capable) parse. Issue #248: > 9 → > 10 — v10
  //    bundles (collection-capable) parse. Issue #41: > 10 → > 11 — v11
  //    bundles (ordered-slot preferences) parse. Issue #77: the threshold is
  //    BUNDLE_WRITER_VERSION (21 — bookmarks and skipped sections, after
  //    v20's Mark unread stamp, #259); v22+ refuses.
  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(bundleBytes));
  } catch {
    return {
      ok: false,
      refusal: { kind: "invalid", issues: ["bundle.json: not valid JSON"] },
    };
  }
  const peeked = (raw as { schemaVersion?: unknown }).schemaVersion;
  if (typeof peeked === "number" && peeked > BUNDLE_WRITER_VERSION) {
    return {
      ok: false,
      refusal: { kind: "newer-schema-version", bundleVersion: peeked },
    };
  }

  // 4.5 Pre-parse normalization of the RAW preferences block (D21-03
  //     POLISH-09 + issue #18, extended by issue #120) BEFORE the full
  //     schema parse:
  //     - the enumerated legacy measure value (72 → 70, the nearest lower
  //       step of the extended ladder) re-imports calmly instead of failing
  //       the measure union (which would refuse the whole bundle);
  //     - the pre-#120 ONE-slot custom shape (including a saved palette
  //       while a preset is selected)
  //       maps into the two-slot shape (dark-seeded → custom-dark,
  //       otherwise custom-light; the other slot seeded from its matching
  //       preset) so an old bundle re-imports instead of failing the theme
  //       enum;
  //     - issue #169: a pre-#169 flat theme value splits into family +
  //       pinned appearance (the retired Trans/Bi pride themes land on
  //       Reading Room with the one-time notice armed), so every older
  //       bundle keeps importing.
  //     Bounded transforms: anything else passes through untouched so
  //     garbage still fails parse → the invalid refusal below (STATE-04 /
  //     V5 / T-21-01). Both flags also gate the manifest legacy-shape
  //     tolerance in step 6.
  const rawPrefs =
    raw !== null && typeof raw === "object"
      ? (raw as { preferences?: unknown }).preferences
      : undefined;
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object";
  const legacyMeasureApplied = isRecord(rawPrefs) && rawPrefs.measure === 72;
  const legacyCustomApplied =
    isRecord(rawPrefs) &&
    ["custom", "sepia", "light", "dark"].includes(rawPrefs.theme as string) &&
    isRecord(rawPrefs.customTheme);
  // Only pre-v6 settings could have been exported before this preference
  // existed. A missing field in a v6 export must still fail its manifest.
  const legacyOpenAfterAddAbsent =
    isRecord(rawPrefs) &&
    typeof rawPrefs.schemaVersion === "number" &&
    rawPrefs.schemaVersion <= 5 &&
    rawPrefs.openAfterAdd === undefined;
  // Issue #195 — the highlight slots + the explicit default-slot choice did
  // not exist in pre-v7 settings. Same discipline: absence in a claimed-v7
  // preferences block is tampering and must still fail its manifest.
  const legacySlotFieldsAbsent =
    isRecord(rawPrefs) && typeof rawPrefs.schemaVersion === "number" && rawPrefs.schemaVersion <= 6;
  // Additive speech preferences did not exist in earlier v6 exports.
  // Verify their original key shape; explicit values still participate in hashing.
  const legacySpeechPrefsAbsent =
    isRecord(rawPrefs) &&
    (rawPrefs.showReadAloud === undefined || rawPrefs.speechNoticeDismissed === undefined);
  // Issue #127 — "Show notes in the margin" was added without a version
  // bump (the speech-prefs mechanism): an export from before it existed
  // lacks the key. Parsing hydrates it, so the export-era hash omits it.
  const legacyMarginNotesAbsent = isRecord(rawPrefs) && rawPrefs.showMarginNotes === undefined;
  // Issue #41 — a pre-v9 preferences block carries id-less slots and the
  // default as a position index. It migrates pre-parse (generated
  // identities, the default mapped from its index — an index naming no slot
  // stays corrupt) and gates the manifest legacy-shape tolerance in step 6.
  const legacySlotIdentityApplied =
    isRecord(rawPrefs) &&
    (Object.hasOwn(rawPrefs, "defaultHighlightSlot") ||
      (Array.isArray(rawPrefs.highlightSlots) &&
        rawPrefs.highlightSlots.some((slot) => isRecord(slot) && !Object.hasOwn(slot, "id"))));
  // Issue #169 — every pre-v10 preferences block carries a flat theme (a
  // pre-#120 "custom" one reaches the split through the #120 mapping).
  const legacyThemeApplied =
    isRecord(rawPrefs) &&
    !Object.hasOwn(rawPrefs, "appearance") &&
    (hasLegacyTheme(rawPrefs) || legacyCustomApplied);
  // Issue #171 — a pre-v16 preferences block carries Custom's two version
  // records (customLightTheme / customDarkTheme, or the pre-#120 one-slot
  // customTheme that becomes them). They merge pre-parse into ONE named
  // custom theme "Custom", a missing version filled from Reading Room's.
  const legacyCustomMergeApplied =
    isRecord(rawPrefs) &&
    !Object.hasOwn(rawPrefs, "customThemes") &&
    (rawPrefs.customLightTheme !== undefined ||
      rawPrefs.customDarkTheme !== undefined ||
      legacyCustomApplied);
  // Issue #241 — every pre-#241 preferences block carries the single
  // librarySort; it moves pre-parse onto articleSort.
  const legacyLibrarySortApplied = isRecord(rawPrefs) && hasLegacyLibrarySort(rawPrefs);
  if (
    isRecord(rawPrefs) &&
    (legacyMeasureApplied ||
      legacyCustomApplied ||
      legacySlotIdentityApplied ||
      legacyThemeApplied ||
      legacyCustomMergeApplied ||
      legacyLibrarySortApplied)
  ) {
    raw = {
      ...(raw as object),
      preferences: migrateReaderSettings(rawPrefs),
    };
  }

  // 5. Full schema parse — ALL issues, not just the first (Pitfall 11 #2).
  const parsed = ExportBundleSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      refusal: {
        kind: "invalid",
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
    };
  }

  // 6. Manifest recompute — per-block SHA-256 over the Zod-PARSED bundle
  //    (determinism contract, manifest.ts). An unusable claimed manifest
  //    fails every block. No transaction has started at any point above.
  //    Phase 20 (20-05): v1/v2/v3 claimed manifests predate the assets
  //    block — an absent claimed assets key is read as the empty-array hash
  //    so old bundles never false-positive as corrupted; a v4 bundle with
  //    actual assets still mismatches (tampering stays detected). Issue
  //    #37: v1..v4 claimed manifests likewise predate the readingSessions
  //    block — same absent-key shim, same tampering semantics. Issue #121:
  //    v1..v5 claimed manifests likewise predate the subscriptions block.
  const recomputed = await computeManifest(parsed.data);
  let claimed: Manifest | undefined;
  try {
    claimed = JSON.parse(strFromU8(manifestBytes)) as Manifest;
  } catch {
    claimed = undefined; // every block fails verification below
  }
  const claimedBlocks: Record<string, string | undefined> = {
    ...claimed?.blocks,
  };
  const emptyHash = await emptyBlockHash();
  if (claimedBlocks.assets === undefined) {
    claimedBlocks.assets = emptyHash;
  }
  if (claimedBlocks.readingSessions === undefined) {
    claimedBlocks.readingSessions = emptyHash;
  }
  if (claimedBlocks.subscriptions === undefined) {
    claimedBlocks.subscriptions = emptyHash;
  }
  if (claimedBlocks.starterRemoved === undefined && parsed.data.schemaVersion < 7) {
    claimedBlocks.starterRemoved = emptyHash;
  }
  // Issue #211: v1..v7 claimed manifests predate the articleNotes block —
  // the same absent-key shim as assets/readingSessions/subscriptions
  // (an absent claimed key reads as the empty-array hash so old bundles
  // never false-positive as corrupted; a v8 bundle with actual notes still
  // mismatches — tampering stays detected).
  if (claimedBlocks.articleNotes === undefined && parsed.data.schemaVersion < 8) {
    claimedBlocks.articleNotes = emptyHash;
  }
  // Issue #248: v1..v9 claimed manifests predate the collections /
  // completions / collectionActiveEntries blocks — the same absent-key shim
  // (a v10 bundle with actual rows still mismatches — tampering stays
  // detected).
  if (claimedBlocks.collections === undefined && parsed.data.schemaVersion < 10) {
    claimedBlocks.collections = emptyHash;
  }
  if (claimedBlocks.completions === undefined && parsed.data.schemaVersion < 10) {
    claimedBlocks.completions = emptyHash;
  }
  if (claimedBlocks.collectionActiveEntries === undefined && parsed.data.schemaVersion < 10) {
    claimedBlocks.collectionActiveEntries = emptyHash;
  }
  // Issue #77: v1..v11 claimed manifests predate the corrections block —
  // the same absent-key shim (a v12 bundle with actual corrections still
  // mismatches — tampering stays detected).
  if (claimedBlocks.corrections === undefined && parsed.data.schemaVersion < 12) {
    claimedBlocks.corrections = emptyHash;
  }
  // Issue #234: v1..v17 claimed manifests predate the keptFiles block —
  // the same absent-key shim (a v18 bundle with kept files still
  // mismatches — tampering stays detected).
  if (claimedBlocks.keptFiles === undefined && parsed.data.schemaVersion < 18) {
    claimedBlocks.keptFiles = emptyHash;
  }
  // Issue #243: v1..v18 claimed manifests predate the libraryName block —
  // the same absent-key shim (a v19 bundle whose name was edited still
  // mismatches — tampering stays detected).
  if (claimedBlocks.libraryName === undefined && parsed.data.schemaVersion < 19) {
    claimedBlocks.libraryName = emptyHash;
  }
  // v1..v20 claimed manifests predate the bookmarks block — the same
  // absent-key shim (a v21 bundle with bookmarks still mismatches).
  if (claimedBlocks.bookmarks === undefined && parsed.data.schemaVersion < 21) {
    claimedBlocks.bookmarks = emptyHash;
  }
  // D21-03 (POLISH-09) + issues #120/#163/#195 manifest legacy-shape
  // tolerance: when the pre-parse normalization mapped a legacy value/shape
  // (the measure clamp and/or the custom-slot migration), parsing adds
  // openAfterAdd to a pre-v6 preferences block, or parsing hydrates the
  // highlight slots onto a pre-v7 preferences block, the exporter's claimed
  // preferences hash was computed over the block WITH the legacy shape (it
  // was in-union at export time) — it can never equal the recomputed
  // (normalized) hash. Accept the export-era hash as the preferences-block
  // match: recompute it from the parsed block back-mapped to the export-era
  // shape (measure → 72; original theme with customTheme = the record
  // that migrated into its disposition slot; the synthesized other-slot seed
  // dropped) in the export-era SCHEMA KEY ORDER (the determinism contract
  // — JSON.stringify speaks insertion order). Every other block — and every
  // other preferences modification — still mismatches (T-9-03; the
  // manifest is a corruption DETECTION surface, not a security boundary —
  // manifest.ts).
  if (
    (legacyMeasureApplied ||
      legacyCustomApplied ||
      legacyThemeApplied ||
      legacyCustomMergeApplied ||
      legacyOpenAfterAddAbsent ||
      legacySlotFieldsAbsent ||
      legacySlotIdentityApplied ||
      legacySpeechPrefsAbsent ||
      legacyMarginNotesAbsent ||
      legacyLibrarySortApplied) &&
    claimedBlocks.preferences !== recomputed.blocks.preferences
  ) {
    const p = parsed.data.preferences;
    // Issue #171 — the export-era Light / Dark records are the merged
    // theme's versions (the merge is the ONLY custom theme such a block
    // can carry).
    const merged = legacyCustomMergeApplied ? p.customThemes?.[0] : undefined;
    const legacyLight = merged?.light;
    const legacyDark = merged?.dark;
    const legacyView: Record<string, unknown> = {
      schemaVersion: p.schemaVersion,
      font: p.font,
      size: p.size,
      measure: legacyMeasureApplied ? 72 : p.measure,
      spacing: p.spacing,
      // Issue #169 — the export-era flat theme (no appearance key, no
      // retired-theme notice, no Custom version the migration seeded).
      theme: legacyCustomApplied || legacyThemeApplied ? rawPrefs.theme : p.theme,
      ...(legacyThemeApplied ? {} : { appearance: p.appearance }),
      // Issue #171 — a pre-v16 block carried the two records the merge
      // consumed (only the ones it actually carried — a version the
      // migration filled from Reading Room was never in the export); a v16
      // block carries the named themes and the device's choice.
      ...(legacyCustomApplied
        ? {
            customTheme:
              isRecord(rawPrefs.customTheme) && rawPrefs.customTheme.baseTheme === "dark"
                ? legacyDark
                : legacyLight,
          }
        : legacyCustomMergeApplied
          ? {
              customLightTheme: rawPrefs.customLightTheme === undefined ? undefined : legacyLight,
              customDarkTheme: rawPrefs.customDarkTheme === undefined ? undefined : legacyDark,
            }
          : { customThemes: p.customThemes, customThemeId: p.customThemeId }),
      animatePageTurns: p.animatePageTurns,
      readingMode: p.readingMode,
      ...(rawPrefs.showReadAloud === undefined ? {} : { showReadAloud: p.showReadAloud }),
      ...(rawPrefs.speechNoticeDismissed === undefined
        ? {}
        : { speechNoticeDismissed: p.speechNoticeDismissed }),
      voice: p.voice,
      rate: p.rate,
      // Issue #241 — the export-era librarySort, verbatim (it moved onto
      // articleSort pre-parse).
      librarySort: rawPrefs.librarySort,
      ...(legacyOpenAfterAddAbsent ? {} : { openAfterAdd: p.openAfterAdd }),
      // Issue #195 — the slot fields ride the export-era shape only when the
      // export actually carried them (pre-v7 blocks omit both; a claimed-v7
      // block missing either still fails its manifest — tampering stays
      // detected). Issue #41 — a pre-v9 block's slots ride their RAW
      // export-era shape (id-less, the default as an index): the claimed
      // hash was computed over exactly those bytes, so any edit to them
      // still mismatches.
      ...(legacySlotIdentityApplied
        ? {
            ...(rawPrefs.highlightSlots === undefined
              ? {}
              : { highlightSlots: rawPrefs.highlightSlots }),
            ...(rawPrefs.defaultHighlightSlot === undefined
              ? {}
              : { defaultHighlightSlot: rawPrefs.defaultHighlightSlot }),
          }
        : {
            ...(legacySlotFieldsAbsent && rawPrefs.highlightSlots === undefined
              ? {}
              : { highlightSlots: p.highlightSlots }),
            ...(legacySlotFieldsAbsent && rawPrefs.defaultHighlightSlotId === undefined
              ? {}
              : { defaultHighlightSlotId: p.defaultHighlightSlotId }),
          }),
      ...(legacyMarginNotesAbsent ? {} : { showMarginNotes: p.showMarginNotes }),
      // Issue #168 — the ribbon fields are additive optionals: present in
      // the export-era block only when the export carried them.
      progressRibbonThickness: p.progressRibbonThickness,
      progressRibbonColor: p.progressRibbonColor,
      progressRibbonCustomColor: p.progressRibbonCustomColor,
      progressRibbonVisible: p.progressRibbonVisible,
      showCorrectionButton: p.showCorrectionButton,
      ...(legacyThemeApplied ? {} : { retiredThemeNotice: p.retiredThemeNotice }),
      reviewDetailsAfterAdd: p.reviewDetailsAfterAdd,
      // Issue #196 — the slider thickness and placement: additive optionals,
      // present only when the export carried them.
      progressRibbonThicknessPx: p.progressRibbonThicknessPx,
      progressRibbonPlacement: p.progressRibbonPlacement,
      // Issue #197 — the read-aloud marker looks: additive optionals,
      // present only when the export carried them.
      spokenWordStyle: p.spokenWordStyle,
      spokenWordColor: p.spokenWordColor,
      spokenWordCustomColor: p.spokenWordCustomColor,
      spokenSentenceVisible: p.spokenSentenceVisible,
      spokenSentenceStyle: p.spokenSentenceStyle,
      spokenSentenceColor: p.spokenSentenceColor,
      spokenSentenceCustomColor: p.spokenSentenceCustomColor,
      // Issue #206 — the progress measure: an additive optional, present
      // only when the export carried it.
      progressMeasure: p.progressMeasure,
      // Issue #207 — how the library shows books: an additive optional,
      // present only when the export carried it.
      booksShownAs: p.booksShownAs,
      // Issue #208 — when Contents review opens before adding: an additive
      // optional, present only when the export carried it.
      reviewContents: p.reviewContents,
      // Issue #211 — Block stepping on/off: an additive optional, present
      // only when the export carried it.
      blockStepping: p.blockStepping,
      // ADR 0025 — Highlights and notes docked: an additive optional,
      // present only when the export carried it.
      highlightsAndNotesDocked: p.highlightsAndNotesDocked,
      highlightsAndNotesCompact: p.highlightsAndNotesCompact,
      // The reader bar's look: an additive optional, present only when the
      // export carried it.
      readerBarLook: p.readerBarLook,
      // Block stepping's scroll placement: an additive optional, present
      // only when the export carried it.
      blockStepScroll: p.blockStepScroll,
      // Issue #241 — the section orders and collapsed sections: additive
      // optionals. A block that carried librarySort predates them, so its
      // articleSort is the migration's, never the export's.
      bookSort: p.bookSort,
      articleSort: legacyLibrarySortApplied ? undefined : p.articleSort,
      collapsedLibrarySections: p.collapsedLibrarySections,
      // Issue #244 — the shelf's cover size: an additive optional, present
      // only when the export carried it.
      shelfCoverSize: p.shelfCoverSize,
    };
    const legacyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify(legacyView)));
    if (claimedBlocks.preferences === legacyHash) {
      claimedBlocks.preferences = recomputed.blocks.preferences;
    }
  }
  const failedBlocks = (Object.keys(recomputed.blocks) as Array<keyof Manifest["blocks"]>).filter(
    (b) => recomputed.blocks[b] !== claimedBlocks[b],
  );
  if (failedBlocks.length > 0) {
    return { ok: false, refusal: { kind: "corrupted", failedBlocks } };
  }

  // 7. Per-asset validation (Phase 20 20-05, IMG-04 — T-20-18/T-20-19/
  //    T-20-20): the metadata array passed the schema parse + the manifest
  //    hash; now each row is verified against its zip ENTRY. Damage routes
  //    to the corrupted refusal channel (never-throw); a MISSING entry
  //    (never present, or filtered by the MAX_ENTRY_ORIGINAL_SIZE bomb
  //    guard) is NOT bundle-level corruption — the row is simply absent
  //    from the validated set and conflicts.ts's no-broken-refs gate turns
  //    that absence into the honest per-article skip with the preview
  //    warning. Order: canonical-name → per-asset cap → per-article budget
  //    → presence → byteLength → sha256 (metadata-level checks first, so
  //    lying metadata refuses without reading a byte).
  const assets: ValidatedImportAsset[] = [];
  const budgetByArticle = new Map<string, number>();
  for (const meta of parsed.data.assets ?? []) {
    // Entry names are service-generated from the row's OWN validated ids —
    // a free-text meta.entry is damage, never a lookup key (T-20-20; the
    // every-key isSafeEntryName guard in step 2 already covered the raw
    // zip side).
    if (meta.entry !== `assets/${meta.articleId}/${meta.assetId}`) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["assets"] } };
    }
    if (meta.byteLength > MAX_ASSET_BYTES) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["assets"] } };
    }
    const budget = (budgetByArticle.get(meta.articleId) ?? 0) + meta.byteLength;
    if (budget > MAX_ARTICLE_ASSET_BYTES) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["assets"] } };
    }
    budgetByArticle.set(meta.articleId, budget);
    const entryBytes = entries[meta.entry];
    if (entryBytes === undefined) continue; // missing/bomb-filtered — dangling gate owns it
    // ArrayBuffer-backed copy (TS 7 BufferSource): one copy serves both the
    // hash and the row that rides into applyImport.
    const bytes = new Uint8Array(entryBytes);
    if (bytes.byteLength !== meta.byteLength) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["assets"] } };
    }
    if ((await sha256Hex(bytes)) !== meta.sha256) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["assets"] } };
    }
    assets.push({
      articleId: meta.articleId,
      assetId: meta.assetId,
      contentType: meta.contentType,
      byteLength: meta.byteLength,
      bytes,
    });
  }

  // 8. Issue #234 (ADR 0027) — per-kept-file validation, the asset order:
  //    canonical name → size cap → presence → byteLength → sha256 → the
  //    source fingerprint the row claims. Damage refuses as corrupted, an
  //    over-cap file as kept-file-too-large (issue #235); a
  //    MISSING entry (never present, or bomb-filtered) is not corruption:
  //    the article arrives without its file and says so on this device.
  const keptFiles: ValidatedImportKeptFile[] = [];
  for (const meta of parsed.data.keptFiles ?? []) {
    if (meta.entry !== `files/${meta.ownerId}.pdf`) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["keptFiles"] } };
    }
    // Over the cap is not damage: a build with a higher cap made the bundle
    // (issue #235). Refused whole, like any bad kept-file entry, but named
    // honestly so the reader knows reloading fixes it.
    if (meta.byteLength > PDF_MAX_BYTES) {
      return { ok: false, refusal: { kind: "kept-file-too-large", byteLength: meta.byteLength } };
    }
    const entryBytes = entries[meta.entry];
    if (entryBytes === undefined) continue; // the "arrived without its file" state owns it
    const bytes = new Uint8Array(entryBytes);
    if (
      bytes.byteLength !== meta.byteLength ||
      (await sha256Hex(bytes)) !== meta.sha256 ||
      (await pdfFingerprint(bytes)) !== meta.fingerprint
    ) {
      return { ok: false, refusal: { kind: "corrupted", failedBlocks: ["keptFiles"] } };
    }
    keptFiles.push({ ownerId: meta.ownerId, fingerprint: meta.fingerprint, bytes });
  }

  // 9. Issue #144 — legacy records (saved before the textId stamp) take the
  //    text identity of the article they travelled with, AFTER the manifest
  //    check (the manifest covers the bundle as exported).
  return {
    ok: true,
    bundle: stampLegacyTextIds(parsed.data),
    manifest: recomputed,
    assets,
    keptFiles,
  };
}

// ── Import apply side (PORT-02, atomic) ──────────────────────────────────────

/** The settings-store key of the composite reader-prefs record — the single
 * value applyImport ever writes to db.settings (mirrors settingsStore.ts's
 * KEY and conflicts.ts's READER_PREFS_KEY). */
const READER_PREFS_KEY = "reader-prefs";

/**
 * applyImport — apply the FULLY-COMPUTED ResolvedImportPlan (09-03) in ONE
 * Dexie transaction across every touched store. Atomicity (Pitfall 11 #3 /
 * T-9-11): any throw — from a put, a Dexie creating hook, or anything else
 * inside the closure — rolls back EVERY store this transaction locked; no
 * partial import can survive. The injected-failure rollback test in
 * tests/unit/portability/atomic-import.test.ts is the proof.
 *
 * Phase 12 (Plan 12-07): db.books joins BOTH table sets — books write in
 * the SAME transaction as their chapters + annotations, so a half-imported
 * book is impossible (the saveBook atomicity discipline, applied to
 * import). Chapters ride the existing article puts; each chapter row is
 * written with the top-level `bookId` denormalization saveBook stamps (the
 * 12-03 v5 index contract — imported chapter rows stay index-uniform with
 * saved ones; the canonical FK remains ingestionMeta.bookId, and
 * ArticleSchema strips the top-level key on every Zod read). A chapter
 * whose book is NOT written (skipped conflict or absent from the bundle)
 * still rides — orphan-tolerant: it lands as a standalone epub-chapter
 * article the library renders ungrouped.
 *
 * ⚠️ THE RULE (09-RESEARCH Pitfall 1 / T-9-15): everything async-non-Dexie
 * completed BEFORE this function is called. The plan is plain data — every
 * per-record decision, keep-both id mint, and note-FK rewrite happened in
 * resolveImportPlan. The closure below contains ONLY awaited db.*.put
 * calls (plus the synchronous bookId spread — pure data shaping, the exact
 * saveBook pattern): NO crypto.subtle, NO Zod, NO setTimeout, NO network,
 * NO non-Dexie await — Dexie silently aborts transactions whose closure
 * awaits foreign microtasks (code-review gate: read the closure before
 * touching it).
 *
 * Store set: db.settings joins ONLY when plan.applyPreferences is true —
 * the same conditional-table shape as the DexieLibrarySource.remove
 * cascade precedent (LibrarySource.ts L108-151), extended with db.settings;
 * db.books joins unconditionally (books are record data, like articles).
 * Location rows are put with the LocationRecordRow shape — Dexie derives
 * the compound [articleId+revision] primary key from the row's fields;
 * there is no literal bracketed field name anywhere.
 */
export async function applyImport(plan: ResolvedImportPlan): Promise<void> {
  // Phase 20 (20-05): asset ROWS build BEFORE the transaction opens — the
  // stamp-before-transaction discipline (assetsStore.putAssets): createdAt
  // stamping + Blob construction are synchronous pure data shaping, but
  // keeping them outside the closure preserves the puts-only rule's
  // plain-reading (the closure inspects ONLY plan-shaped puts/deletes).
  const assetCreatedAt = new Date().toISOString();
  const assetRows: AssetRecordRow[] = plan.assetsToWrite.map((asset) => ({
    articleId: asset.articleId,
    assetId: asset.assetId,
    contentType: asset.contentType,
    byteLength: asset.byteLength,
    // TS 7 BlobPart strictness (the 20-03 save-time-copy lesson): a view
    // over generic ArrayBufferLike is not assignable — copy into a fresh
    // ArrayBuffer-backed Uint8Array (the Blob constructor copies anyway).
    data: new Blob([new Uint8Array(asset.bytes)], {
      type: asset.contentType,
    }),
    createdAt: assetCreatedAt,
  }));
  // The per-article replacement set: every article this plan WRITES gets
  // its old asset rows range-deleted before the new puts — the 20-03
  // upsert-replacement discipline (a winning article's superseded rows
  // never linger, and an incoming asset-free winner clears stale local
  // rows exactly like re-ingest does).
  const assetArticleIds = [...new Set(plan.articlesToWrite.map((a) => a.id))];
  // Issue #207 — a written book's own asset rows (its covers) are replaced
  // too, except the rows the written book row still names: a local
  // reader-chosen cover the import kept (keep mine) has no incoming row to
  // replace it, so deleting it would strand the name.
  const bookAssetKeeps = plan.booksToWrite.map((b) => ({
    bookId: b.id,
    keep: new Set(bookCoverAssetIds(b)),
  }));
  // Issue #234 (ADR 0027) — kept-file rows build before the transaction
  // too. A written owner with Printed pages off loses any local kept file
  // (Keepbook keeps a PDF only while they are on); one with them on keeps
  // a local file the bundle did not carry.
  const keptFileRows: KeptFileRecordRow[] = plan.keptFilesToWrite.map((file) => ({
    ownerId: file.ownerId,
    contentType: "application/pdf",
    fingerprint: file.fingerprint,
    byteLength: file.bytes.byteLength,
    data: new Blob([new Uint8Array(file.bytes)], { type: "application/pdf" }),
    keptAt: assetCreatedAt,
  }));
  const keptFileDeletes = [
    ...plan.articlesToWrite.filter((a) => a.printedPages !== true).map((a) => a.id),
    ...plan.booksToWrite.filter((b) => b.printedPages !== true).map((b) => b.id),
  ];

  // The puts-only closure, defined once. It is passed to whichever explicit
  // db.transaction overload matches the plan's touched-store set: db.settings
  // joins ONLY when plan.applyPreferences is true, or the plan carries a
  // starter choice or a Library name (issue #243) (the
  // DexieLibrarySource.remove cascade precedent, extended with db.settings);
  // db.books always joins (Phase 12 — books are record data); db.assets
  // always joins (Phase 20 — assets are record data, riding their
  // articles); db.readingSessions always joins (issue #37 — visit history
  // is record data); db.articleNotes always joins (issue #211 — article
  // notes are record data). BOTH branches use the readonly-ARRAY overload
  // — adding db.articleNotes makes TEN tables on the settings branch and
  // NINE on the other, and the tuple overloads stop at five (the STATE
  // 12-07 lesson; the saveBook/removeBook array-form standardization).
  const applyPuts = async (): Promise<void> => {
    // A removal choice travels with the bundle and applies ONLY where it
    // changes observable state (issue #143): a machine with no recorded
    // choice AND no content (truly fresh) adopts the bundle's removal.
    // `false` is row-absence — the default starter-present state — so an
    // imported false writes nothing: fabricating an explicit false row
    // would silence every future true-choice transfer ("the explicit
    // choice wins" reads the row, not the absence). Machines with existing
    // content keep their default starter choice either way, and any
    // recorded local row (restore or removal) always wins untouched.
    if (plan.starterRemoved === true && !(await db.settings.get(STARTER_CHOICE_KEY))) {
      if (await isStarterRemovedAfterImport(plan.starterRemoved)) {
        await db.settings.put({ key: STARTER_CHOICE_KEY, value: true });
      }
    }
    for (const book of plan.booksToWrite) {
      await db.books.put(book);
    }
    for (const article of plan.articlesToWrite) {
      // Denormalize the top-level `bookId` onto each stored chapter row so
      // the v5 Dexie index ("...,*tags, bookId") serves grouping reads +
      // removeBook's live-truth cascade for IMPORTED chapters exactly as it
      // does for saveBook-written ones (the 12-03 store-seam discipline).
      // The CANONICAL contract stays `ingestionMeta.bookId` — the spread is
      // synchronous data shaping inside the puts-only closure (saveBook
      // precedent); non-chapter articles pass through byte-identically.
      const bookId = article.ingestionMeta?.bookId;
      await db.articles.put(bookId !== undefined ? { ...article, bookId } : article);
    }
    // Phase 20 (20-05): assets ride their winning articles — the per-range
    // delete of superseded rows FIRST, then the puts (puts/deletes only;
    // rollback covers both — T-20-22).
    for (const articleId of assetArticleIds) {
      await db.assets.where("articleId").equals(articleId).delete();
    }
    for (const { bookId, keep } of bookAssetKeeps) {
      await db.assets
        .where("articleId")
        .equals(bookId)
        .filter((row) => !keep.has(row.assetId))
        .delete();
    }
    for (const row of assetRows) {
      await db.assets.put(row);
    }
    // Issue #234 — kept PDFs follow their written owner (see above), and a
    // local owner adopts Printed pages with its file.
    for (const ownerId of keptFileDeletes) {
      await db.keptFiles.delete(ownerId);
    }
    for (const row of keptFileRows) {
      await db.keptFiles.put(row);
    }
    for (const articleId of plan.printedPagesAdopted.articleIds) {
      await db.articles.update(articleId, { printedPages: true });
    }
    for (const bookId of plan.printedPagesAdopted.bookIds) {
      await db.books.update(bookId, { printedPages: true });
    }
    for (const highlight of plan.highlightsToWrite) {
      await db.highlights.put(highlight);
    }
    for (const note of plan.notesToWrite) {
      await db.notes.put(note);
    }
    // Issue #211: article notes are record data like any other block — the
    // plan already excluded detached rows (the no-detached-notes gate) and
    // resolved every id decision, so these are plain puts of the
    // ArticleNote shape (identical field-for-field to the bundle's rows).
    for (const note of plan.articleNotesToWrite) {
      await db.articleNotes.put(note);
    }
    for (const bookmark of plan.bookmarksToWrite) {
      await db.bookmarks.put(bookmark);
    }
    for (const location of plan.locationsToWrite) {
      // LocationRecordRow shape — Dexie derives [articleId+revision].
      const row: LocationRecordRow = {
        schemaVersion: location.schemaVersion,
        articleId: location.articleId,
        revision: location.revision,
        graphemeOffset: location.graphemeOffset,
        savedAt: location.savedAt,
        // Spec #68 / #77 — the substrate stamp rides with the offset (a
        // position saved on a corrected article stays trusted there).
        ...(location.fingerprint !== undefined ? { fingerprint: location.fingerprint } : {}),
        // #144 — and the text identity it names (stamped at validation for
        // a legacy row that travelled with its article).
        ...(location.textId !== undefined ? { textId: location.textId } : {}),
      };
      await db.location.put(row);
    }
    // Issue #37: reading sessions are record data like any other block —
    // the plan's merge already excluded same-id locals (no duplication, no
    // clobbering), so these are plain puts of the ReadingSessionRecordRow
    // shape (identical field-for-field to the bundle's records — the
    // putReadingSession mapping).
    for (const session of plan.sessionsToWrite) {
      await db.readingSessions.put(session);
    }
    // Issue #121: feed subscriptions are record data like any other block —
    // the plan's merge already resolved feedUrl duplicates (a duplicate
    // feedUrl keeps the LOCAL row and its cache; a colliding incoming id
    // was minted fresh), so these are plain puts of the
    // SubscriptionRecordRow shape (identical field-for-field to the
    // bundle's records). The bounded previews ride inside each row.
    for (const subscription of plan.subscriptionsToWrite) {
      await db.subscriptions.put(subscription);
    }
    // Issue #248: collections, shared completion rows, and Continue
    // memories are record data like any other block — the plan's boundary
    // gate already validated every entry target against the winning rows
    // (an invalid collection never reaches here), the completion merge
    // resolved the newest-signal winner per targetKey, and the active
    // entries point into written collections' CURRENT entries. Plain puts
    // of the composed record shapes — field-for-field identical to the
    // bundle's rows (the CollectionsStoreCollectionSchema discipline: the
    // record shapes are never re-declared).
    for (const collection of plan.collectionsToWrite) {
      await db.collections.put(collection);
    }
    for (const completion of plan.completionsToWrite) {
      await db.completions.put(completion);
    }
    for (const activeEntry of plan.collectionActiveEntriesToWrite) {
      await db.collectionActiveEntries.put(activeEntry);
    }
    // Spec #68 / #77: corrections follow their article — the plan already
    // re-applied each record to its winning original through the engine
    // (non-fitting ones kept, marked not applied by that same engine on
    // every read). Plain puts of the CorrectionsRecord shape.
    for (const record of plan.correctionsToWrite) {
      await db.corrections.put(record);
    }
    if (plan.applyPreferences && plan.preferences !== undefined) {
      await db.settings.put({ key: READER_PREFS_KEY, value: plan.preferences });
    }
    // Issue #243 — the Library name is library data, so it never waits on
    // the preferences choice; a library the reader already named keeps its
    // name, an unnamed one adopts the bundle's.
    const importedName = await libraryNameToImport(plan.libraryName);
    if (importedName !== undefined) {
      await db.settings.put({ key: LIBRARY_NAME_KEY, value: importedName });
    }
  };

  if (
    plan.applyPreferences ||
    plan.starterRemoved !== undefined ||
    plan.libraryName !== undefined
  ) {
    // FOURTEEN tables (articles/highlights/notes/articleNotes/location/
    // readingSessions/settings/books/assets/subscriptions/collections/
    // completions/collectionActiveEntries/corrections) — the readonly-array overload
    // (the tuple overloads stop at FIVE; the 12-07 lesson, now on both
    // branches).
    await db.transaction(
      "rw",
      [
        db.articles,
        db.highlights,
        db.notes,
        db.articleNotes,
        db.bookmarks,
        db.location,
        db.readingSessions,
        db.settings,
        db.books,
        db.assets,
        db.subscriptions,
        db.collections,
        db.completions,
        db.collectionActiveEntries,
        db.corrections,
        db.keptFiles,
      ],
      applyPuts,
    );
  } else {
    // THIRTEEN tables without settings — the same array-overload form.
    await db.transaction(
      "rw",
      [
        db.articles,
        db.highlights,
        db.notes,
        db.articleNotes,
        db.bookmarks,
        db.location,
        db.readingSessions,
        db.books,
        db.assets,
        db.subscriptions,
        db.collections,
        db.completions,
        db.collectionActiveEntries,
        db.corrections,
        db.keptFiles,
      ],
      applyPuts,
    );
  }
  // Issue #155 (review P6) — an imported library is a save: once the
  // transaction has committed, ask the browser to keep it.
  void requestPersistentStorageOnce();
}
