// src/portability/conflicts.ts
// Plan 09-03 — the PORT-02 dry-run core (D9-11 / D9-13 / D9-14).
//
// Locked decisions (09-CONTEXT.md + 09-RESEARCH.md):
//   - D9-11: import flow = dry-run preview + bulk per-kind overrides.
//   - D9-13: EAGER tri-state re-resolution — every incoming highlight runs
//     the shipped resolveQuoteSelector machinery against the winning article
//     BEFORE any write, so the preview can honestly report
//     "N highlights will import as ambiguous / M as orphan".
//   - D9-14: skip-by-default + bulk per-kind overrides; the conflict table is
//     article-revision | article-content-divergence | highlight-id | note-id
//     | location (extended by Phase 12's book kind and Phase 17's
//     article-metadata-override kind — 17-04, D17-11). Never silently
//     overwrite.
//   - RESEARCH Pattern 7: the ImportPreview interface (adapted here as
//     ImportPreviewData — pure data, no UI).
//   - RESEARCH Pattern 8: the three-source article lookup with EXACT
//     precedence bundle.articles > local Dexie articles > bundled fixtures,
//     plus REQUIRED per-article cluster memoization (compute
//     normalizeText/graphemeClusters once per article id, not per highlight).
//
// ⚠️ This module MUST NOT WRITE. detectImportPreview and resolveImportPlan
// are the dry-run / plan-computation passes — their only I/O is READING
// local state through the same Zod-validated loaders (STATE-04). The single
// Dexie transaction lives in Plan 09-04's applyImport, which consumes the
// fully-computed ResolvedImportPlan with puts only (RESEARCH Pattern 3).
import { dexieLibrarySource } from "../ingestion/LibrarySource";
import { loadAllHighlights } from "../persistence/highlightsStore";
import { loadAllNotes } from "../persistence/notesStore";
import { loadAllArticleNotes } from "../persistence/articleNotesStore";
import { loadAllBookmarks } from "../persistence/bookmarksStore";
import { loadAllLocations } from "../persistence/locationStore";
import { loadAllReadingSessions } from "../persistence/readingSessionsStore";
import { loadAllSubscriptions } from "../persistence/subscriptionsStore";
import { listBooks } from "../persistence/booksStore";
import { listCollections, sameCollectionTarget } from "../persistence/collectionsStore";
import { loadAllCompletions } from "../persistence/completionsStore";
import { loadAllCorrections } from "../persistence/correctionsStore";
import { applyCorrections } from "../content/corrections/engine";
import { db } from "../persistence/db";
import { sourceFingerprintOf } from "../persistence/keptFilesStore";
import { normalizeFeedUrl } from "../discover/feedUrl";
import { bundledFixtures } from "../fixtures";
import {
  STARTER_ARTICLE_ID,
  isStarterRemovedAfterImport,
} from "../persistence/starterArticleStore";
import { referencedAssetIds } from "../content/assets/referencedAssets";
import { graphemeClusters, normalizeText } from "../content/normalizeText";
import { validateWorkStructure } from "../content/structure";
import { resolveQuoteSelectorInText } from "../annotations/resolution";
import { completionTargetKey } from "../content/completion";
import { resolveBookChapterTarget, resolveWorkChapterTarget } from "../content/chapterTargets";
import {
  bookCoverAssetIds,
  effectiveBookTitle,
  effectiveTitle,
} from "../ingestion/library/effectiveMetadata";
import type {
  ArticleNote,
  BookmarkRecord,
  Book,
  CanonicalArticle,
  Collection,
  CollectionActiveEntry,
  CompletionRecord,
  Correction,
  CorrectionsRecord,
  HighlightRecord,
  LibraryName,
  LocationRecord,
  NoteRecord,
  ReaderSettings,
  ReadingSessionRecord,
  SubscriptionRecord,
} from "../content/schema";
import type { AssetExportMeta, ExportBundle } from "./bundle";
import { isSameOriginal, isSameSubstrate, isSameText } from "../content/sameText";

// ── Phase 20 (Plan 20-05) — validated import assets + the no-broken-refs
//    gate (IMG-04). Assets ride their article's D9-14 resolution; there is
//    NO new ConflictKind and no new reader choice ──────────────────────────

/**
 * ValidatedImportAsset — one asset row validateBundle verified against its
 * zip entry (entry bytes included). Declared here — the CONSUMER side — so
 * this module stays import-cycle-free (ExportImportService already imports
 * from here; its ok-result carries structurally-identical rows, and the
 * structural match is locked by the bundle-v4 spec driving both sides).
 */
export interface ValidatedImportAsset {
  articleId: string;
  assetId: string;
  contentType: AssetExportMeta["contentType"];
  byteLength: number;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * ValidatedImportKeptFile — issue #234 (ADR 0027): one kept PDF whose zip
 * entry validateBundle verified (byteLength, sha256 and the source
 * fingerprint recomputed from the bytes). Declared on the consumer side,
 * like ValidatedImportAsset.
 */
export interface ValidatedImportKeptFile {
  ownerId: string;
  fingerprint: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** Issue #234 — a reader choice is gained on import, never lost: a written
 * row whose incoming side has Printed pages off keeps the local row's
 * choice (and so its kept file). */
function withLocalPrintedPages<T extends { printedPages?: true; lastView?: "printed-pages" }>(
  written: T,
  local: T,
): T {
  if (written.printedPages === true || local.printedPages !== true) return written;
  return {
    ...written,
    printedPages: true,
    ...(local.lastView !== undefined && written.lastView === undefined
      ? { lastView: local.lastView }
      : {}),
  };
}

/**
 * The no-broken-refs gate's pure core: the set of incoming article ids
 * holding at least one `asset:` figure ref that cannot resolve against the
 * VALIDATED asset rows (no meta entry, or the zip entry was missing or
 * bomb-filtered). Such articles skip import with the explicit preview
 * warning — never a silent placeholder rewrite (honesty constraint, the
 * D12-11 chapter-skip mirror). The block walk is referencedAssetIds — the
 * one walker every asset consumer shares (issue #82), no fork.
 */
function danglingAssetArticleIds(
  bundle: ExportBundle,
  importAssets: readonly ValidatedImportAsset[],
): Set<string> {
  const available = new Set(importAssets.map((row) => `${row.articleId}\u0000${row.assetId}`));
  const dangling = new Set<string>();
  for (const article of bundle.articles) {
    for (const assetId of referencedAssetIds(article.blocks)) {
      if (!available.has(`${article.id}\u0000${assetId}`)) {
        dangling.add(article.id);
        break;
      }
    }
  }
  return dangling;
}

// ── Issue #248 — the import-boundary collection gate ────────────────────

/** The winning post-import rows a collection target validates against (the
 * ONE fold shape both dry-run passes build): articles by id — the incoming
 * winners first, then the local rows the import never deletes, then the
 * bundled fixtures; books likewise. The starter-removal choice deletes the
 * starter id exactly like the article-note gate does. */
interface WinningLibraryFolds {
  articleById: ReadonlyMap<string, CanonicalArticle>;
  bookById: ReadonlyMap<string, Book>;
}

/**
 * buildWinningFolds — the ONE incoming-first precedence fold (LibrarySource
 * L173-190 first-seen-wins shape) behind WinningLibraryFolds, shared by the
 * preview and the plan so they cannot disagree about HOW to build the
 * lookup. `incomingArticles` is the caller's winning tier — the plan's
 * articlesToWrite (resolve) or the bundle's non-dangling articles with the
 * SAME structure-validity gate the plan applies (preview); local rows and
 * bundled fixtures fill the gaps in that order.
 */
function buildWinningFolds(
  incomingArticles: readonly CanonicalArticle[],
  incomingBooks: readonly Book[],
  localArticles: readonly CanonicalArticle[],
  localBooks: readonly Book[],
  starterRemoved: boolean,
): WinningLibraryFolds {
  const articleById = new Map<string, CanonicalArticle>();
  for (const a of incomingArticles) articleById.set(a.id, a);
  for (const a of localArticles) {
    if (!articleById.has(a.id)) articleById.set(a.id, a);
  }
  for (const f of bundledFixtures) {
    if (!articleById.has(f.id)) articleById.set(f.id, f);
  }
  if (starterRemoved) articleById.delete(STARTER_ARTICLE_ID);
  const bookById = new Map<string, Book>();
  for (const b of incomingBooks) bookById.set(b.id, b);
  for (const b of localBooks) {
    if (!bookById.has(b.id)) bookById.set(b.id, b);
  }
  return { articleById, bookById };
}

/**
 * describeCollectionGateFailure — the ONE boundary-gate walk (issue #249:
 * invalid arrangements receive a clear reason) and the whole of
 * collectionImportsCleanly's logic: every rule below is the gate's rule,
 * walked in the gate's order, returning the FIRST failure in calm plain
 * words (null = clean). The boolean gate wraps THIS so the two can never
 * disagree about WHAT the rules are — only the question differs ("may it
 * write?" vs "why not?").
 */
function describeCollectionGateFailure(
  collection: Collection,
  folds: WinningLibraryFolds,
): string | null {
  const entryIds = new Set<string>();
  for (const entry of collection.entries) {
    if (entryIds.has(entry.id)) return "the same entry is listed twice"; // corrupt arrangement
    entryIds.add(entry.id);
  }
  for (let i = 0; i < collection.entries.length; i++) {
    for (let j = i + 1; j < collection.entries.length; j++) {
      if (sameCollectionTarget(collection.entries[i]!.target, collection.entries[j]!.target)) {
        return "the same reading is listed twice"; // the store seam's duplicate refusal
      }
    }
  }
  for (const entry of collection.entries) {
    const target = entry.target;
    if (target.kind === "book") {
      if (!folds.bookById.has(target.bookId)) return "a whole-book reading isn't available";
    } else if (target.kind === "book-chapter") {
      const book = folds.bookById.get(target.bookId);
      const chapter = folds.articleById.get(target.articleId);
      if (resolveBookChapterTarget(book, chapter) === null)
        return "a chapter isn't part of its book"; // missing/invalid membership
    } else if (target.kind === "work-chapter") {
      const article = folds.articleById.get(target.articleId);
      if (article === undefined) return "a chapter's reading isn't available";
      if (resolveWorkChapterTarget(article, target.destinationId) === null)
        return "a chapter isn't in the reading's current structure"; // stale/invalid destination
    } else {
      const article = folds.articleById.get(target.articleId);
      if (article === undefined) return "a reading isn't available"; // missing-target
      if (article.ingestionMeta?.bookId !== undefined)
        return "a chapter is listed as its own reading"; // not an independent reading
    }
  }
  return null;
}

/**
 * collectionImportsCleanly — the ONE boundary gate every incoming
 * collection passes before it may write (issue #248 AC — validate
 * references, revisions, structure, order, and duplicate-target constraints
 * at the import boundary; report missing/invalid targets; never silently
 * drop entries or replace a valid local collection with invalid data).
 * The rules live in describeCollectionGateFailure above — a collection
 * fails the gate (and is refused WHOLE, never partially written, never
 * silently stripped) exactly when that walk names a reason. Passing the
 * gate means the WHOLE arrangement (names, ordered entry identities,
 * targets) can restore faithfully.
 */
function collectionImportsCleanly(collection: Collection, folds: WinningLibraryFolds): boolean {
  return describeCollectionGateFailure(collection, folds) === null;
}

/**
 * sameCollectionRow — strict whole-row equality for the same-id duplicate
 * decision (the Pitfall 4 identical-duplicate discipline at collection
 * level): name, stamps, and every ordered entry (identity, target, audit
 * stamp) must match. Targets compare through sameCollectionTarget — the
 * ONE target-equality rule — never through serialization order.
 */
function sameCollectionRow(a: Collection, b: Collection): boolean {
  return (
    a.schemaVersion === b.schemaVersion &&
    a.name === b.name &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.entries.length === b.entries.length &&
    a.entries.every(
      (entry, i) =>
        entry.id === b.entries[i]!.id &&
        entry.addedAt === b.entries[i]!.addedAt &&
        sameCollectionTarget(entry.target, b.entries[i]!.target),
    )
  );
}

/** Differing rows under one incoming identity are an ambiguous arrangement.
 * Refuse the entire identity rather than selecting an order-dependent winner. */
function ambiguousCollectionIds(collections: readonly Collection[]): ReadonlySet<string> {
  const firstById = new Map<string, Collection>();
  const ambiguous = new Set<string>();
  for (const collection of collections) {
    const first = firstById.get(collection.id);
    if (first === undefined) firstById.set(collection.id, collection);
    else if (!sameCollectionRow(first, collection)) ambiguous.add(collection.id);
  }
  return ambiguous;
}

// ── Conflict taxonomy (D9-14 table, extended by Phase 12 Plan 12-07 and
//    Phase 17 Plan 17-04) ──────────────────────────────────────────────────

/** The eight conflict kinds (the five D9-14 kinds + the Phase 12 book kind
 * + the Phase 17 metadata kind + the issue #211 article-note kind), in
 * preview display order. */
export type ConflictKind =
  | "book" // same book id, different originalFileHash (Phase 12 12-07 — D9-14 extended)
  | "article-revision" // same id, different revision (keep-higher-revision under overwrite)
  | "article-content-divergence" // same id+revision, different provenance.originalHtmlHash
  | "article-metadata-override" // same id, readerTitle/readerAuthor differ — incl. one-side-only (Phase 17 17-04 — D17-11)
  | "highlight-id" // incoming highlight id exists locally
  | "note-id" // incoming note id exists locally
  | "bookmark-id" // incoming bookmark id exists locally (the article-note-id semantics)
  | "article-note-id" // incoming article-note id exists locally (issue #211 — the note-id semantics on the article-note namespace)
  | "location"; // incoming [articleId+revision] exists locally (savedAt LWW under overwrite)

/** Bulk per-kind override choices (D9-11/D9-14). "keep-both" is meaningful
 * only for the id kinds (highlight-id/note-id) where a minted id can hold
 * both records; on article/location/book kinds it behaves as skip
 * (documented — the dialog in Plan 09-05 offers keep-both only for the id
 * kinds). */
export type PerKindOverride = "skip" | "overwrite" | "keep-both";

/** One override per conflict kind — the bulk toggles the preview dialog
 * collects. Default for every kind is "skip" (skip-by-default, D9-14). */
export type Overrides = Record<ConflictKind, PerKindOverride>;

/** One conflict kind's preview entry. `sampleIds` is capped at 5 for calm
 * preview copy (article ids for the article kinds; highlight/note ids for
 * the id kinds; "articleId@revision" for the compound location key). */
export interface ConflictSummary {
  kind: ConflictKind;
  count: number;
  sampleIds: string[];
}

/** One per-article metadata-conflict detail (Phase 17 17-04 — D17-11): the
 * local and incoming override values for EVERY conflicted article id, so
 * the dialog can render every per-item choice row — the summarize
 * sampleIds cap of 5 is display-only and must not limit the per-item
 * choice. `localName`/`incomingName` are the effective names each side's
 * library displays (the ONE derivation — effectiveMetadata, META-02). */
export interface MetadataConflictDetail {
  id: string;
  localReaderTitle?: string;
  incomingReaderTitle?: string;
  localReaderAuthor?: string;
  incomingReaderAuthor?: string;
  localName: string;
  incomingName: string;
  /** A book whose reader-chosen covers differ between the two sides (the
   * names may be the same). */
  coverDiffers?: true;
}

/** One per-collection conflict detail (issue #249 — the
 * MetadataConflictDetail precedent): the local and incoming arrangements for
 * EVERY conflicted collection id, so the dialog can render every per-item
 * choice row — the summarize sampleIds cap of 5 is display-only and must
 * never limit the per-item choice. `localValid` is whether the LOCAL
 * arrangement still passes the boundary gate against the skip-by-default
 * winner set (what wins if the reader changes nothing else): keep-local is
 * only honest while this is true — the plan re-derives against the
 * reader's final content choices (the documented determinism window). */
export interface CollectionConflictDetail {
  id: string;
  localName: string;
  incomingName: string;
  localEntryCount: number;
  incomingEntryCount: number;
  localValid: boolean;
  /** When `localValid` is false, the boundary walk's first failure in calm
   * plain words (issue #249 AC — invalid arrangements receive a clear
   * reason, not a silent dead option). Absent when valid. */
  localInvalidReason?: string;
}

/** The dry-run preview data (RESEARCH Pattern 7's ImportPreview interface,
 * pure data). `added` counts incoming records with NO local PK match (these
 * always import). `resolution` is the D9-13 eager tri-state over EVERY
 * incoming highlight. `fixtureBackedHighlights` counts highlights whose
 * article came from the bundled-fixtures tier (Pattern 8 tier 3 — the
 * "N highlights anchor to bundled sample articles" preview line).
 * `applyPreferencesDefault` is the D9-12 fresh-device default for the
 * "apply imported reading preferences?" choice. `metadataConflicts`
 * (Phase 17 17-04) is the per-article detail array behind every
 * article-metadata-override conflict — one entry per conflicted id.
 * `danglingAssetArticles` (Phase 20 20-05) counts incoming articles the
 * no-broken-refs gate will SKIP because a figure's image bytes are not
 * included in the bundle — the count behind the verbatim preview warning
 * (never a silent placeholder rewrite; assets never conflict
 * independently of their article, so there is no new ConflictKind).
 * `detachedArticleNotes` (issue #211) counts incoming article notes the
 * no-detached-notes gate will SKIP because their articleId resolves
 * NOWHERE — not in the bundle's riding articles, not local, not a bundled
 * fixture — the count behind the verbatim preview warning (an article note
 * without its article can never render, so it never writes silently). */
export interface ImportPreviewData {
  incoming: {
    books: number;
    articles: number;
    highlights: number;
    notes: number;
    articleNotes: number;
    bookmarks: number;
    locations: number;
    collections: number;
  };
  added: {
    books: number;
    articles: number;
    highlights: number;
    notes: number;
    articleNotes: number;
    bookmarks: number;
    locations: number;
    collections: number;
  };
  conflicts: ConflictSummary[];
  metadataConflicts: MetadataConflictDetail[];
  resolution: {
    confident: number;
    ambiguous: number;
    orphan: number;
  };
  fixtureBackedHighlights: number;
  applyPreferencesDefault: boolean;
  danglingAssetArticles: number;
  detachedArticleNotes: number;
  /** Incoming bookmarks skipped the same way: their reading is nowhere. */
  detachedBookmarks: number;
  /** Issue #248 — incoming collections the boundary gate will REFUSE
   * because an entry target is missing/invalid against the winning
   * post-import library, or the arrangement itself is corrupt (duplicate
   * entry ids, the same target twice — the store seam's non-repetition
   * contract). The count behind the verbatim preview warning: entries are
   * never silently dropped and a valid local collection is never replaced
   * by invalid data — the whole collection is refused and said so. */
  unresolvedCollections: number;
  /** Issue #248 — incoming collections whose id exists locally with
   * DIFFERENT content. #249 gives the reader the explicit per-collection
   * choice (keep local / use imported / keep both); the count says how
   * many choice rows the dialog renders and the keep-LOCAL default never
   * silently overwrites or order-merges. */
  conflictingCollections: number;
  /** Issue #249 — the per-collection detail behind every
   * `conflictingCollections` count: one entry per conflicted id, in bundle
   * order, with both arrangements' names and entry counts plus keep-local
   * validity against the preview's winning rows. */
  collectionConflicts: CollectionConflictDetail[];
  /** Spec #68 / issue #77 — the bundle's corrections, as the import would
   * treat them if this device's copies win (the skip default): how many
   * arrive, how many won't fit their winning original (kept as not
   * applied), and for how many articles they are set aside because this
   * device's copy wins and already has its own corrections. */
  corrections: CorrectionsRide;
  /** Issue #144 — incoming reading positions the import will REFUSE
   * because nothing in the bundle names the text they were saved against
   * (see `isUnidentifiedLocation`). The count behind the preview warning:
   * a position has no quote to re-match, so it is never written to be
   * trusted by revision alone. Neither added nor a location conflict. */
  unverifiedLocations: number;
}

/** What an import does with the bundle's corrections (spec #68 / #77). */
export interface CorrectionsRide {
  incoming: number;
  notApplied: number;
  setAside: number;
}

/** The fully-computed import plan (RESEARCH Pattern 3's apply-step contract).
 * Plan 09-04's applyImport consumes this with Dexie puts ONLY — every
 * per-record decision, id mint, and FK rewrite has already happened here,
 * BEFORE the transaction. `idRewrites` maps old incoming ids → minted
 * crypto.randomUUID() ids (keep-both). `skipped` counts conflicted records
 * excluded from the *ToWrite arrays. `preferences` is present iff
 * `applyPreferences` is true. `booksToWrite` (Phase 12 12-07) carries the
 * winning Book rows; their chapters ride `articlesToWrite` as ordinary
 * articles — a chapter whose book was skipped or absent from the bundle
 * STILL rides (orphan-tolerant: it imports as a standalone epub-chapter
 * article the library renders ungrouped). `assetsToWrite` (Phase 20
 * 20-05) carries the VALIDATED asset rows riding every winning article —
 * incoming-wins = article + its assets upsert together; an identical or
 * skipped article contributes nothing (its assets are untouched or
 * absent); orphan rows for articles that never ride drop inertly. */
export interface ResolvedImportPlan {
  booksToWrite: Book[];
  articlesToWrite: CanonicalArticle[];
  highlightsToWrite: HighlightRecord[];
  notesToWrite: NoteRecord[];
  /** Issue #211 — the incoming article notes that ride the plan. The
   * no-detached-notes gate has already excluded every row whose article is
   * nowhere on the receiving device, so a landed article note is always
   * attached (import can never leave a detached note). keep-both mints a
   * fresh row id; the articleId association and every preserved field ride
   * the row unchanged — never a synthesized highlight or passage
   * selector. */
  articleNotesToWrite: ArticleNote[];
  /** Bookmarks, under the article notes' two gates. */
  bookmarksToWrite: BookmarkRecord[];
  locationsToWrite: LocationRecord[];
  assetsToWrite: ValidatedImportAsset[];
  /** Issue #234 (ADR 0027) — the kept PDFs that follow their owner: the
   * file of a WRITTEN article or book with Printed pages on, or of a local
   * one the import turns them on for (printedPagesAdopted), and only when
   * its fingerprint is that owner's saved source fingerprint. */
  keptFilesToWrite: ValidatedImportKeptFile[];
  /** Issue #234 — local articles and books the plan does not otherwise
   * write whose incoming twin (same source) had Printed pages on: the flag
   * is adopted with the kept file (a choice is gained, never lost). */
  printedPagesAdopted: { articleIds: string[]; bookIds: string[] };
  /** Issue #37 — the incoming session rows that MERGE into the receiving
   * history: every bundle session whose per-visit uuid has NO local row.
   * A uuid already present locally keeps the LOCAL row (no duplication, no
   * clobbering) and contributes nothing here — recorded history has no
   * reader decision, so there is no conflict kind and no skip count (the
   * Phase 20 assets ride-along precedent). */
  sessionsToWrite: ReadingSessionRecord[];
  /** Issue #121 — the incoming subscription rows that MERGE into the
   * receiving Discover list by the NORMALIZED VALIDATED FEED URL: a feedUrl
   * already present locally keeps the LOCAL row (its local preview cache is
   * never clobbered by the incoming one) and contributes nothing here; a
   * new feedUrl always writes, under the incoming id — or a freshly minted
   * uuid when that id is already taken locally by a DIFFERENT feed (id
   * collisions must never silently re-point a row). No network request
   * happens anywhere in this merge — the previews ride inside the rows. */
  subscriptionsToWrite: SubscriptionRecord[];
  /** Issue #248 — the incoming collections that passed the boundary gate
   * and have NO local id twin. A collection is a reference arrangement
   * (ADR 0011): the rows here reference the WINNING post-import readings —
   * every entry target validated against the winning rows before this plan
   * exists, so import can never land a dangling entry or duplicate a
   * reading. Same-id collections are NOT here: identical rows are a calm
   * no-op and differing rows keep the LOCAL row (refused + reported until
   * the #249 conflict workflow offers explicit choices). */
  collectionsToWrite: Collection[];
  /** Issue #248 — the shared per-target completion rows that MERGE into the
   * receiving library (the sessions ride-along precedent — recorded state,
   * no reader choice, no ConflictKind): every schema-valid row whose
   * targetKey has no local row, plus every row STRICTLY NEWER than its
   * local twin (the newest-signal arbitration the completion algebra
   * itself uses — an older backup signal never clobbers a newer local
   * truth). A row whose carried targetKey mismatches its computed identity
   * is corrupt (T-246a) and never coerces into the plan. */
  completionsToWrite: CompletionRecord[];
  /** Issue #248 — the remembered active-entry rows for collections THIS
   * plan actually writes, each validated against the written collection's
   * CURRENT entries (a row pointing at a missing entry is skipped — the
   * Continue fallback algebra owns the degradation; navigation context is
   * never worth blocking a restore). A kept-local collection keeps its
   * LOCAL memory untouched. */
  collectionActiveEntriesToWrite: CollectionActiveEntry[];
  /** Issue #249 — how many LOCAL collections this import BROKE: valid
   * against the pre-import rows, no longer resolving against the winning
   * post-import rows (the reader's own content choices invalidated entry
   * targets). Blame is attributed — a row already broken before the import
   * is never counted, and a row the plan replaced (use-imported) is moot —
   * and the row is never destroyed or rewritten. The breakage is ADMITTED
   * here for the post-import status, never left silent. */
  localCollectionsBrokenByImport: number;
  /** Spec #68 / issue #77 — the incoming corrections records that follow
   * their article (no ConflictKind — the assets ride-along precedent):
   *   - the incoming article is WRITTEN (new or winning) → its incoming
   *     corrections record replaces the local one with it;
   *   - the LOCAL article wins and has its own corrections → those stay
   *     untouched and nothing is written;
   *   - the local article wins and has NO corrections → the incoming ones
   *     are adopted on top of the local original (nothing local to lose);
   *   - the article is nowhere after import → nothing is written.
   * A bundle without a record for an article never deletes local
   * corrections (older bundles import unchanged). Every written record is
   * re-applied to its WINNING original through the engine; corrections
   * that don't fit are kept, in order — never stripped, never trusted. */
  correctionsToWrite: CorrectionsRecord[];
  /** Spec #68 / issue #77 — how many written corrections the engine could
   * not apply to their winning original (kept as not applied; the engine
   * gives each its reason). Admitted in the post-import status, never
   * silent. */
  correctionsNotApplied: number;
  /** Spec #68 / issue #77 — articles whose incoming corrections were set
   * aside because the local article won and already has its own (an
   * identical list is not counted). Admitted in the post-import status. */
  correctionsSetAside: number;
  preferences?: ReaderSettings;
  applyPreferences: boolean;
  starterRemoved?: boolean;
  /** Issue #243 — the bundle's Library name (absent when the exporting
   * library was unnamed, or on v1..v17 bundles). applyImport writes it only
   * into a library with no name of its own. */
  libraryName?: LibraryName;
  idRewrites: Map<string, string>;
  skipped: {
    books: number;
    articles: number;
    highlights: number;
    notes: number;
    articleNotes: number;
    bookmarks: number;
    locations: number;
    collections: number;
  };
}

// ── Shared helpers ───────────────────────────────────────────────────────────

/** Issue #259 — the later of two completion rows' Mark unread stamps
 * (ISO-8601 strings compare chronologically), or undefined when neither has
 * one. */
function laterUnreadStamp(
  a: CompletionRecord,
  b: CompletionRecord | undefined,
): string | undefined {
  const x = a.markedUnreadAt;
  const y = b?.markedUnreadAt;
  if (x === undefined) return y;
  if (y === undefined) return x;
  return x > y ? x : y;
}

/** `winner` carrying the later of its own and `other`'s Mark unread stamp. */
function withLaterUnreadStamp(
  winner: CompletionRecord,
  other: CompletionRecord | undefined,
): CompletionRecord {
  const markedUnreadAt = laterUnreadStamp(winner, other);
  return markedUnreadAt === winner.markedUnreadAt ? winner : { ...winner, markedUnreadAt };
}

/** Deterministic string form of the location compound key [articleId+revision]
 * (D-06) — array keys are awkward as Map keys; this keeps one canonical form. */
function locationKey(l: Pick<LocationRecord, "articleId" | "revision">): string {
  return `${l.articleId}\u0000${l.revision}`;
}

const fixtureById = new Map(bundledFixtures.map((f) => [f.id, f]));

/**
 * Issue #144 — is this incoming position one whose text the bundle can't
 * name? Import stamps a legacy record with the textId of the article it
 * travelled with (stampLegacyTextIds), but only at that article's
 * revision; a legacy position at any other revision still has none. The
 * revision is a per-device counter, so trusting it by revision alone could
 * restore its offset into another ingest's words. A bundled fixture's text
 * is the same on every device, so a position on one at its revision is
 * identified by the fixture itself.
 */
function isUnidentifiedLocation(
  l: LocationRecord,
  bundleArticleById: ReadonlyMap<string, CanonicalArticle>,
): boolean {
  if (l.textId !== undefined) return false;
  const known = bundleArticleById.get(l.articleId) ?? fixtureById.get(l.articleId);
  return known === undefined || known.revision !== l.revision;
}

/** The settings-store key of the composite reader-prefs record (D2
 * discretion; settingsStore.ts KEY — mirrored here because the presence
 * check below is the D9-12 fresh-device signal, which loadSettings cannot
 * answer: loadSettings returns ok:true + DEFAULT_SETTINGS for a FIRST RUN
 * exactly like ok:true + parsed data for a persisted row, so "ok ⇒ a row
 * exists" is not distinguishable through that load. Reading the row's
 * presence directly is the honest implementation of the behavior contract
 * "applyPreferencesDefault is true when no local reader-prefs row exists,
 * false when one does" — a READ, never a write.) */
const READER_PREFS_KEY = "reader-prefs";

/** Which tier an article was found in (RESEARCH Pattern 8 precedence). */
type ArticleLookupSource = "bundle" | "local" | "fixture";

/**
 * metadataDiffers (Phase 17 17-04 — D17-11): strict inequality on ANY
 * reader-override key (readerTitle, readerAuthor, readerPublishedAt,
 * readerSourceUrl), which makes one-side-only differences (present here,
 * absent there) count as differing — the D9-14 identical-duplicate calm
 * no-op therefore requires override state to match too (Pitfall 4 fix: an
 * incoming override never arrives silently dropped).
 */
export function metadataDiffers(a: CanonicalArticle, local: CanonicalArticle): boolean {
  return (
    a.readerTitle !== local.readerTitle ||
    a.readerAuthor !== local.readerAuthor ||
    a.readerPublishedAt !== local.readerPublishedAt ||
    a.readerSourceUrl !== local.readerSourceUrl
  );
}

/**
 * bookMetadataDiffers (issue #220): the metadataDiffers rule on a Book's
 * reader-override keys (readerTitle, readerAuthor, readerPublishedAt) —
 * strict inequality, so a one-side-only override counts as differing and
 * an identical-hash book with a different name is an explicit
 * article-metadata-override conflict, never a silent no-op.
 */
export function bookMetadataDiffers(b: Book, local: Book): boolean {
  return (
    b.readerTitle !== local.readerTitle ||
    b.readerAuthor !== local.readerAuthor ||
    b.readerPublishedAt !== local.readerPublishedAt ||
    b.readerCoverAssetId !== local.readerCoverAssetId
  );
}

/** The override keys of `from` laid over `onto`: present keys copied, absent
 * keys REMOVED (a key-less side means "no override" — never an `undefined`
 * key left on the row). */
function withBookOverridesOf(onto: Book, from: Book): Book {
  const {
    readerTitle: _t,
    readerAuthor: _a,
    readerPublishedAt: _p,
    readerCoverAssetId: _c,
    ...rest
  } = onto;
  return {
    ...rest,
    ...(from.readerTitle !== undefined ? { readerTitle: from.readerTitle } : {}),
    ...(from.readerAuthor !== undefined ? { readerAuthor: from.readerAuthor } : {}),
    ...(from.readerPublishedAt !== undefined ? { readerPublishedAt: from.readerPublishedAt } : {}),
    ...(from.readerCoverAssetId !== undefined
      ? { readerCoverAssetId: from.readerCoverAssetId }
      : {}),
  };
}

type ArticleLookupEntry = {
  article: CanonicalArticle;
  source: ArticleLookupSource;
};

/**
 * Build the Pattern 8 three-source article lookup with EXACT precedence:
 *   1. bundle.articles (the common case — the article is being imported),
 *   2. local Dexie articles (incoming article skipped as a conflict but its
 *      highlight is new — ids not already present only),
 *   3. bundled fixtures from src/fixtures (readers highlight fixture
 *      articles; those highlights ride in the bundle while their articles
 *      never do — this is exactly why ExportBundle.fixtureIds exists).
 *
 * First-seen wins (the seen-Set PK-merge shape from
 * compositeLibraryRepository.list, LibrarySource.ts L173-190) — an incoming
 * bundle article therefore SHADOWS a same-id fixture (T-9-10: no
 * fixture-text substitution for a real article id).
 */
export function buildArticleLookup(
  bundle: ExportBundle,
  localArticles: readonly CanonicalArticle[],
): Map<string, ArticleLookupEntry> {
  const lookup = new Map<string, ArticleLookupEntry>();
  for (const a of bundle.articles) {
    lookup.set(a.id, { article: a, source: "bundle" });
  }
  for (const a of localArticles) {
    if (!lookup.has(a.id)) lookup.set(a.id, { article: a, source: "local" });
  }
  for (const a of bundledFixtures) {
    if (!lookup.has(a.id)) lookup.set(a.id, { article: a, source: "fixture" });
  }
  return lookup;
}

/**
 * Memoized re-resolution substrate (RESEARCH Pattern 8 — memoization is
 * REQUIRED, not optional): normalizeText + graphemeClusters run ONCE per
 * article id regardless of how many incoming highlights key to it. The
 * clusters reuse the canonical D-05 functions exactly (REUSE-DO-NOT-FORK —
 * any divergence shifts every anchor).
 *
 * Exported since Plan 10-01 (D10-13): the review-panel derivation
 * (src/routes/review/reviewFilter.ts) imports THIS class for per-article
 * cluster caching — lifted in place, never mirrored as a twin (Phase 10
 * research Open Question 1, preferred option). Zero behavior change for the
 * Phase 9 usage above.
 */
export class MemoizedArticleText {
  private readonly clustersById = new Map<string, readonly string[]>();

  clustersFor(article: CanonicalArticle): readonly string[] {
    let clusters = this.clustersById.get(article.id);
    if (clusters === undefined) {
      clusters = graphemeClusters(normalizeText(article), article.lang);
      this.clustersById.set(article.id, clusters);
    }
    return clusters;
  }
}

/**
 * Eager tri-state re-resolution of one highlight against the winning article
 * (D9-13). This is the memoized form of resolveQuoteSelector
 * (src/content/normalizeText.ts re-export / src/annotations/resolution.ts):
 * identical semantics — the exported in-text core consumes the per-article
 * memoized cluster array instead of recomputing it per highlight.
 */
function resolveHighlightStatus(
  article: CanonicalArticle,
  clusters: readonly string[],
  highlight: HighlightRecord,
): "confident" | "ambiguous" | "orphan" {
  const resolved = resolveQuoteSelectorInText(
    clusters,
    highlight.quote,
    article.lang,
    highlight.position,
  );
  return resolved === "ambiguous" || resolved === "orphan" ? resolved : "confident";
}

// ── detectImportPreview — the dry-run pass (PURE READS) ──────────────────────

/**
 * detectImportPreview — the D9-11 dry-run conflict pass + the D9-13 eager
 * tri-state re-resolution. Classifies every incoming record of the
 * Zod-validated bundle against existing local state per the D9-14 table
 * (+ the Phase 12 book kind: same id + different originalFileHash).
 *
 * Reads (and ONLY reads): local articles via dexieLibrarySource.list()
 * (Zod-validated read path, STATE-04), highlights/notes/locations via
 * loadAllHighlights()/loadAllNotes()/loadAllLocations(), books via
 * listBooks() (the 12-03 Zod-validated seam; a !ok read classifies against
 * an empty local set — the transaction in applyImport is still atomic, so
 * an unavailable store can never yield a partial write), reader-prefs row
 * presence via a settings-store get. Zero writes — the transaction lives
 * in Plan 09-04's applyImport.
 */
export async function detectImportPreview(
  bundle: ExportBundle,
  importAssets: readonly ValidatedImportAsset[] = [],
): Promise<ImportPreviewData> {
  const [
    localArticles,
    localHighlights,
    localNotes,
    localArticleNotes,
    localBookmarks,
    localLocations,
    localBooksResult,
    localCollectionsResult,
  ] = await Promise.all([
    dexieLibrarySource.list(),
    loadAllHighlights(),
    loadAllNotes(),
    loadAllArticleNotes(),
    loadAllBookmarks(),
    loadAllLocations(),
    listBooks(),
    // Issue #248 — the Zod-validated collection seam (a !ok read classifies
    // against an empty local set — the listBooks tolerance shape; the
    // applyImport transaction is still atomic, so an unavailable store can
    // never yield a partial write).
    listCollections(),
  ]);
  const localBooks = localBooksResult.ok ? localBooksResult.books : [];
  const localCollections = localCollectionsResult.ok ? localCollectionsResult.collections : [];

  const localArticleById = new Map(localArticles.map((a) => [a.id, a]));
  const localBookById = new Map(localBooks.map((b) => [b.id, b]));
  const localHighlightIds = new Set(localHighlights.map((h) => h.id));
  const localNoteIds = new Set(localNotes.map((n) => n.id));
  const localArticleNoteIds = new Set(localArticleNotes.map((n) => n.id));
  const localBookmarkIds = new Set(localBookmarks.map((b) => b.id));
  const localLocationByKey = new Map(localLocations.map((l) => [locationKey(l), l]));

  // ── Conflict classification (PK comparisons only) ──
  const bookConflicts: string[] = [];
  const revisionConflicts: string[] = [];
  const divergenceConflicts: string[] = [];
  const metadataConflicts: string[] = [];
  const metadataConflictDetails: MetadataConflictDetail[] = [];
  const highlightIdConflicts: string[] = [];
  const noteIdConflicts: string[] = [];
  const articleNoteIdConflicts: string[] = [];
  const bookmarkIdConflicts: string[] = [];
  const locationConflicts: string[] = [];
  const added = {
    books: 0,
    articles: 0,
    highlights: 0,
    notes: 0,
    articleNotes: 0,
    bookmarks: 0,
    locations: 0,
    collections: 0,
  };

  // Books (Phase 12 12-07 — the D9-14 table's book row): same id +
  // DIFFERENT originalFileHash is a conflict; the same id + identical hash
  // is a calm no-op skip (the 09-03 identical-duplicate precedent applied
  // at book level). Chapters never reference-check their book here — a
  // chapter whose book is absent from the bundle is orphan-TOLERANT and
  // rides `articles` like any other (classified below).
  for (const b of bundle.books ?? []) {
    const local = localBookById.get(b.id);
    if (!local) {
      added.books++;
    } else if (b.originalFileHash !== local.originalFileHash) {
      bookConflicts.push(b.id);
    } else if (bookMetadataDiffers(b, local)) {
      // Issue #220 — the same book under a different reader-given name: the
      // article metadata-override conflict, one per-item choice row (the
      // D17-11 rule; keep-mine by default).
      metadataConflicts.push(b.id);
      metadataConflictDetails.push({
        id: b.id,
        localName: effectiveBookTitle(local),
        incomingName: effectiveBookTitle(b),
        ...(local.readerTitle !== undefined ? { localReaderTitle: local.readerTitle } : {}),
        ...(b.readerTitle !== undefined ? { incomingReaderTitle: b.readerTitle } : {}),
        ...(local.readerAuthor !== undefined ? { localReaderAuthor: local.readerAuthor } : {}),
        ...(b.readerAuthor !== undefined ? { incomingReaderAuthor: b.readerAuthor } : {}),
        ...(b.readerCoverAssetId !== local.readerCoverAssetId
          ? { coverDiffers: true as const }
          : {}),
      });
    }
    // else: identical-hash duplicate book (override state included) — no
    // decision for the reader to make: not a conflict, not added (a calm
    // no-op).
  }

  // ── Phase 20 (20-05): the no-broken-refs gate's skip set. A dangling
  // article is neither "added" nor "conflicting" — it will not import, so
  // the preview must not promise it; the explicit warning count carries
  // the honest reason instead (never a silent placeholder rewrite).
  const dangling = danglingAssetArticleIds(bundle, importAssets);

  for (const a of bundle.articles) {
    if (dangling.has(a.id)) continue; // skipped with the preview warning
    const local = localArticleById.get(a.id);
    if (!local) {
      added.articles++;
    } else if (!isSameSubstrate(a, local)) {
      // A revision (or repair) difference. Same revision, different words
      // is the content-divergence branch below (#144: isSameText would
      // also differ there, so it must not decide this one).
      revisionConflicts.push(a.id);
    } else if (a.provenance.originalHtmlHash !== local.provenance.originalHtmlHash) {
      divergenceConflicts.push(a.id);
    } else if (metadataDiffers(a, local)) {
      // Phase 17 17-04 (D17-11): same id+revision+hash but a differing
      // override (incl. one-side-only) is an explicit conflict. Metadata
      // protection on the revision/divergence branches above comes from
      // resolveImportPlan's merge-on-win (D17-10), never a second row.
      metadataConflicts.push(a.id);
      metadataConflictDetails.push({
        id: a.id,
        localName: effectiveTitle(local),
        incomingName: effectiveTitle(a),
        ...(local.readerTitle !== undefined ? { localReaderTitle: local.readerTitle } : {}),
        ...(a.readerTitle !== undefined ? { incomingReaderTitle: a.readerTitle } : {}),
        ...(local.readerAuthor !== undefined ? { localReaderAuthor: local.readerAuthor } : {}),
        ...(a.readerAuthor !== undefined ? { incomingReaderAuthor: a.readerAuthor } : {}),
      });
    }
    // else: identical duplicate (same id+revision+hash) INCLUDING override
    // state — no decision for the reader to make: not a conflict, not added
    // (a calm no-op; the Pitfall 4 fix means this now requires the
    // overrides to match too — metadataDiffers above catches the rest).
  }

  for (const h of bundle.highlights) {
    if (localHighlightIds.has(h.id)) highlightIdConflicts.push(h.id);
    else added.highlights++;
  }

  for (const n of bundle.notes) {
    if (localNoteIds.has(n.id)) noteIdConflicts.push(n.id);
    else added.notes++;
  }

  // Issue #211 — article notes classify on their own id namespace (the
  // passage-note precedent; the two stores never share a key space). The
  // detached gate below rides beside the classification: a detached note is
  // neither "added" nor "conflicting" — it will not import, so the preview
  // must not promise it (the dangling-assets gate's exact convention).
  const starterRemoved = await isStarterRemovedAfterImport(bundle.starterRemoved);
  const resolvableInPreview = new Set<string>([
    ...bundle.articles.filter((a) => !dangling.has(a.id)).map((a) => a.id),
    ...localArticleById.keys(),
    ...bundledFixtures.map((f) => f.id),
  ]);
  if (starterRemoved) resolvableInPreview.delete(STARTER_ARTICLE_ID);
  for (const n of bundle.articleNotes ?? []) {
    if (!resolvableInPreview.has(n.articleId)) continue; // detached — the warning owns it
    if (localArticleNoteIds.has(n.id)) articleNoteIdConflicts.push(n.id);
    else added.articleNotes++;
  }
  let detachedBookmarks = 0;
  for (const b of bundle.bookmarks ?? []) {
    if (!resolvableInPreview.has(b.articleId)) detachedBookmarks++;
    else if (localBookmarkIds.has(b.id)) bookmarkIdConflicts.push(b.id);
    else added.bookmarks++;
  }
  const detachedArticleNotes = (bundle.articleNotes ?? []).filter(
    (n) => !resolvableInPreview.has(n.articleId),
  ).length;

  const bundleArticleById = new Map(bundle.articles.map((a) => [a.id, a]));
  let unverifiedLocations = 0;
  for (const l of bundle.locations) {
    if (isUnidentifiedLocation(l, bundleArticleById)) {
      unverifiedLocations++; // refused — the warning owns it
    } else if (localLocationByKey.has(locationKey(l))) {
      locationConflicts.push(`${l.articleId}@${l.revision}`);
    } else {
      added.locations++;
    }
  }

  // ── Issue #248 — collection classification at the boundary. Every
  // incoming collection runs the ONE gate against the PREVIEW's winning
  // rows (incoming-first precedence — the same shape the plan re-derives;
  // the documented determinism window covers reader choices that change the
  // winning rows AFTER the preview: a same-id content divergence kept
  // local under skip-by-default wins the plan's gate even when the
  // incoming row resolved the same target — such a collection is refused
  // by the plan and reported through the honest skipped count, the
  // article-notes gate's exact convention).
  // An invalid collection is neither added nor conflicting — it will not
  // import, so the preview must not promise it: the unresolvedCollections
  // warning carries the honest reason. A same-id DIFFERENT row is the
  // explicit conflict report (kept local until #249 offers choices); a
  // same-id IDENTICAL row is the calm no-op (Pitfall 4 discipline).
  const localCollectionById = new Map(localCollections.map((c) => [c.id, c]));
  // The incoming tier carries the SAME structure-validity gate the plan's
  // final map applies (#236): a bundle snapshot that fails validation is
  // folded AS STRIPPED, so a work-chapter entry whose destination only
  // resolves through an invalid snapshot is already refused here (the
  // winning row will derive its structure locally — a different destination
  // set) instead of passing the preview and failing the plan.
  const incomingArticles = bundle.articles
    .filter((a) => !dangling.has(a.id))
    .map(withValidatedStructure);
  const previewFolds = buildWinningFolds(
    incomingArticles,
    bundle.books ?? [],
    localArticles,
    localBooks,
    starterRemoved,
  );
  // Issue #249 — the skip-by-default winner set for the keep-local
  // preflight: same-id incoming rows LOSE under skip (the local row stays),
  // so the set is the local rows first, then the bundle rows the import
  // will ADD (no local twin — they always write), then fixtures. This is
  // the honest "will keep-local resolve if the reader changes nothing
  // else" tier — the plan re-derives against the reader's FINAL content
  // choices and admits any resulting breakage on the plan (the documented
  // determinism window). The incoming tier rides the SAME structure-
  // validity gate the plan's final map applies (#236).
  const localKeepsFolds = buildWinningFolds(
    bundle.articles
      .filter((a) => !dangling.has(a.id) && !localArticleById.has(a.id))
      .map(withValidatedStructure),
    (bundle.books ?? []).filter((b) => !localBookById.has(b.id)),
    localArticles,
    localBooks,
    starterRemoved,
  );
  let unresolvedCollections = 0;
  let conflictingCollections = 0;
  const collectionConflicts: CollectionConflictDetail[] = [];
  const ambiguousIds = ambiguousCollectionIds(bundle.collections ?? []);
  // Issue #249 — the preview's own first-seen guard (the plan's twin): one
  // bundle id classifies ONCE, so the dialog never renders two choice rows
  // for the same conflict and the count never double-reports it. The
  // AMBIGUITY check stays first: differing rows under one id refuse the
  // ENTIRE identity (#248), so every ambiguous row counts.
  const seenPreviewCollectionIds = new Set<string>();
  for (const c of bundle.collections ?? []) {
    const local = localCollectionById.get(c.id);
    if (ambiguousIds.has(c.id) || !collectionImportsCleanly(c, previewFolds)) {
      unresolvedCollections++; // refused whole — the warning says why
      continue;
    }
    if (seenPreviewCollectionIds.has(c.id)) continue; // the first row owned the id
    seenPreviewCollectionIds.add(c.id);
    if (!local) {
      added.collections++;
      localCollectionById.set(c.id, c); // identical incoming duplicates are no-ops
    } else if (!sameCollectionRow(c, local)) {
      // Issue #249 — the explicit conflict: both arrangements ride the
      // preview so the dialog can render the per-collection choice row
      // (keep local / use imported / keep both). localValid preflights the
      // LOCAL arrangement against the preview's winning rows — keep-local
      // is only offered honestly while every local entry target resolves.
      conflictingCollections++;
      const localInvalidReason = describeCollectionGateFailure(local, localKeepsFolds);
      collectionConflicts.push({
        id: c.id,
        localName: local.name,
        incomingName: c.name,
        localEntryCount: local.entries.length,
        incomingEntryCount: c.entries.length,
        localValid: localInvalidReason === null,
        ...(localInvalidReason !== null ? { localInvalidReason } : {}),
      });
    }
    // else: identical duplicate — no decision for the reader to make (the
    // calm no-op; it still counts in incoming, never in added).
  }

  const summarize = (kind: ConflictKind, ids: readonly string[]): ConflictSummary | null =>
    ids.length > 0 ? { kind, count: ids.length, sampleIds: ids.slice(0, 5) } : null;

  const conflicts: ConflictSummary[] = [];
  for (const summary of [
    summarize("book", bookConflicts),
    summarize("article-revision", revisionConflicts),
    summarize("article-content-divergence", divergenceConflicts),
    summarize("article-metadata-override", metadataConflicts),
    summarize("highlight-id", highlightIdConflicts),
    summarize("note-id", noteIdConflicts),
    summarize("article-note-id", articleNoteIdConflicts),
    summarize("bookmark-id", bookmarkIdConflicts),
    summarize("location", locationConflicts),
  ]) {
    if (summary) conflicts.push(summary);
  }

  // ── D9-13 eager tri-state re-resolution (Pattern 8 lookup + memoization) ──
  const lookup = buildArticleLookup(bundle, localArticles);
  const memoizedText = new MemoizedArticleText();
  const resolution = { confident: 0, ambiguous: 0, orphan: 0 };
  let fixtureBackedHighlights = 0;

  for (const h of bundle.highlights) {
    const entry = lookup.get(h.articleId);
    if (!entry) {
      resolution.orphan++;
      continue;
    }
    if (entry.source === "fixture") fixtureBackedHighlights++;
    const status = resolveHighlightStatus(
      entry.article,
      memoizedText.clustersFor(entry.article),
      h,
    );
    resolution[status]++;
  }

  // ── Spec #68 / #77: the corrections, as the skip default would treat
  // them (this device's copy wins where it has one) — the same rule
  // resolveImportPlan applies.
  const incomingArticleById = new Map(bundle.articles.map((a) => [a.id, a]));
  const ride =
    (bundle.corrections ?? []).length > 0
      ? rideCorrections(bundle, await loadAllCorrections(), (id) => {
          const local = localArticleById.get(id);
          if (local) return { article: local, local: true };
          const incoming = incomingArticleById.get(id);
          return incoming ? { article: incoming, local: false } : undefined;
        })
      : { incoming: 0, notApplied: 0, setAside: 0 };

  // ── D9-12 fresh-device preference default (row PRESENCE, a read) ──
  const prefsRow = await db.settings.get(READER_PREFS_KEY);
  const applyPreferencesDefault = prefsRow === undefined;

  return {
    incoming: {
      books: bundle.books?.length ?? 0,
      articles: bundle.articles.length,
      highlights: bundle.highlights.length,
      notes: bundle.notes.length,
      articleNotes: (bundle.articleNotes ?? []).length,
      bookmarks: (bundle.bookmarks ?? []).length,
      locations: bundle.locations.length,
      collections: (bundle.collections ?? []).length,
    },
    added,
    conflicts,
    metadataConflicts: metadataConflictDetails,
    resolution,
    fixtureBackedHighlights,
    applyPreferencesDefault,
    danglingAssetArticles: dangling.size,
    detachedArticleNotes,
    detachedBookmarks,
    unresolvedCollections,
    conflictingCollections,
    collectionConflicts,
    corrections: { incoming: ride.incoming, notApplied: ride.notApplied, setAside: ride.setAside },
    unverifiedLocations,
  };
}

/**
 * Spec #68 / issue #77 — corrections follow their article (the rule on
 * ResolvedImportPlan.correctionsToWrite), for the preview and the plan
 * alike. `winnerOf` names the original that wins for an article id and
 * whether it is the local one. Pure planning: the engine is a pure
 * function, so re-application happens here, never inside the apply
 * transaction. The first record per article wins (an over-determined
 * bundle never double-writes).
 */
function rideCorrections(
  bundle: ExportBundle,
  localCorrections: ReadonlyMap<string, readonly Correction[]>,
  winnerOf: (articleId: string) => { article: CanonicalArticle; local: boolean } | undefined,
): CorrectionsRide & { toWrite: CorrectionsRecord[] } {
  const out = { incoming: 0, notApplied: 0, setAside: 0, toWrite: [] as CorrectionsRecord[] };
  const seen = new Set<string>();
  for (const record of bundle.corrections ?? []) {
    if (seen.has(record.articleId)) continue;
    seen.add(record.articleId);
    out.incoming += record.corrections.length;
    const winner = winnerOf(record.articleId);
    if (winner === undefined) continue;
    const own = winner.local ? localCorrections.get(record.articleId) : undefined;
    if (own !== undefined) {
      // The local article won and keeps its own corrections.
      if (JSON.stringify(own) !== JSON.stringify(record.corrections)) out.setAside++;
      continue;
    }
    const { outcomes } = applyCorrections(winner.article, record.corrections);
    out.notApplied += outcomes.filter((o) => o.status === "not-applied").length;
    out.toWrite.push(record);
  }
  return out;
}

// ── resolveImportPlan — bulk per-kind overrides → fully-computed plan ────────

/** Per-item import choices (Phase 17 17-04 — D17-11). Optional; every field
 * defaults to its keep-local/empty equivalent so pre-Phase-17 callers are
 * behaviorally unchanged when the parameter is omitted. */
export interface ImportItemChoices {
  /** Article ids whose metadata conflict the reader resolved take-incoming
   * (the per-item "Use imported" choice). Empty/omitted ⇒ keep-local
   * everywhere. The per-kind `article-metadata-override` overwrite composes
   * as the bulk take-incoming (union with this set). */
  metadataTakeIncoming: ReadonlySet<string>;
  /** Issue #249 — collection ids whose same-id conflict the reader resolved
   * take-incoming: the incoming arrangement replaces the local row WHOLE
   * (its order and its targets, never merged). Optional; empty/omitted ⇒
   * keep-local everywhere (the pre-#249 behavior). An id whose incoming row
   * failed the boundary gate never reaches the choice — the refusal owns
   * it, so an invalid incoming collection can never overwrite a valid local
   * one. */
  collectionUseImported?: ReadonlySet<string>;
  /** Issue #249 — collection ids resolved keep-both: the incoming
   * arrangement lands as a SEPARATE collection under fresh identities (a
   * minted collection id plus every entry id reminted; the targets ride
   * UNCHANGED — references never clone readings, ADR 0011). Optional.
   * Precedence over `collectionUseImported` when an id appears in both —
   * the mutually exclusive three-option select makes that unreachable
   * through the dialog, and the more conservative split wins if it ever
   * happens. */
  collectionKeepBoth?: ReadonlySet<string>;
}

/** The shared empty set for omitted itemChoices — allocated once, never
 * mutated (a fresh Set per call would be equally correct; this is cheaper
 * and keeps the default path allocation-free). */
const EMPTY_ITEM_CHOICE_SET: ReadonlySet<string> = new Set();

/**
 * Merge-on-win (Phase 17 17-04 — D17-10): the incoming article wins on
 * revision/content, but the reader's LOCAL overrides survive the refresh —
 * "a refresh never renames the library back" — unless the reader explicitly
 * chose take-incoming for this article. Pure data shaping inside
 * articlesToWrite.push(...), BEFORE applyImport's puts-only transaction
 * (this module's zero-writes contract holds; the article put IS the
 * override put — D17-13-adjacent).
 */
function mergeOnWin(
  incoming: CanonicalArticle,
  local: CanonicalArticle,
  takeIncoming: (id: string) => boolean,
): CanonicalArticle {
  // Issue #114 — the immutable addedAt never regresses to undated: the
  // incoming row's stamp wins (it is the round-trip truth); a stamp-less
  // incoming row (a legacy export) keeps the LOCAL stamp. The added date is
  // library history — never reader content, never a conflict dimension
  // (metadataDiffers reads only the reader-override keys). The conditional
  // spread keeps a both-sides-undated winner byte-identical to the incoming
  // row (no `addedAt: undefined` key is ever introduced).
  const addedAt = incoming.addedAt ?? local.addedAt;
  if (takeIncoming(incoming.id)) {
    return withLocalPrintedPages(
      addedAt !== undefined ? { ...incoming, addedAt } : incoming,
      local,
    );
  }
  return withLocalPrintedPages(
    {
      ...incoming,
      ...(addedAt !== undefined ? { addedAt } : {}),
      readerTitle: local.readerTitle,
      readerAuthor: local.readerAuthor,
      readerPublishedAt: local.readerPublishedAt,
      readerSourceUrl: local.readerSourceUrl,
    },
    local,
  );
}

/**
 * resolveImportPlan — apply the D9-14 bulk per-kind override semantics to the
 * bundle and return the FULLY-COMPUTED ResolvedImportPlan. Plan 09-04's
 * applyImport consumes the result inside one Dexie transaction with puts
 * ONLY — every decision, id mint, and FK rewrite has already happened here,
 * BEFORE the transaction (RESEARCH Pattern 3: async-non-Dexie work — like
 * crypto.randomUUID minting — never lives inside the tx closure).
 *
 * ZERO WRITES. The only I/O is re-reading the local PK sets through the SAME
 * loaders detectImportPreview uses (hence async). Determinism note: the
 * reader's decisions are re-derived from the bundle against the freshly
 * re-read local state — a mismatch window between the preview the reader saw
 * and this call (local state changed in between) is acceptable at prototype
 * scale, and the 09-04 transaction still applies atomically either way.
 *
 * Semantics (D9-14 + the plan's behavior block):
 *   - New records (no local PK match) are ALWAYS written (their overrides
 *     ride the row as-is — Phase 17).
 *   - book (Phase 12 12-07): a same-id DIFFERENT-originalFileHash book is a
 *     conflict; skip (default) excludes it; overwrite writes the incoming
 *     book (a put over the local row — content replaced); keep-both behaves
 *     as skip (a minted book id would strand the chapter FKs — keep-both is
 *     offered only for the id kinds, the documented narrowing). A same-id
 *     identical-hash book is a calm no-op: skipped, never a conflict.
 *   - Chapters are orphan-tolerant by construction: every chapter rides the
 *     article classification below regardless of whether its book is
 *     written — a chapter whose book was skipped still imports as a
 *     standalone epub-chapter article the library renders ungrouped.
 *   - skip (default): conflicted records are excluded and counted in skipped.
 *   - article-revision + overwrite: keep-higher-revision (D-06 monotonic) —
 *     the incoming article is written ONLY when its revision is strictly
 *     higher; equal-or-lower stays local and counts as skipped. When the
 *     incoming row IS written, merge-on-win keeps the LOCAL overrides
 *     unless the article is take-incoming (D17-10).
 *   - article-content-divergence + overwrite: the incoming article wins
 *     (same id+revision, content replaced), with the same merge-on-win
 *     override protection (D17-10).
 *   - article-metadata-override (Phase 17 17-04 — D17-11): a metadata-only
 *     conflict keeps LOCAL by default (skipped, the local row and its
 *     overrides stay); take-incoming — per-item via itemChoices OR bulk via
 *     the per-kind overwrite — writes the incoming row whole (its overrides
 *     win; a key-less incoming row removes the local override). Keep-both
 *     behaves as skip (meaningless for one row — the narrowing precedent).
 *   - highlight-id/note-id + keep-both: the incoming record is written under
 *     a freshly minted crypto.randomUUID() id; idRewrites records old→new;
 *     every incoming note whose highlightId appears in idRewrites gets its
 *     highlightId rewritten BEFORE the plan returns (notes follow their
 *     highlight — Pitfall 7).
 *   - highlight-id/note-id + overwrite: the incoming record is written under
 *     its OWN id (a put over the local row — upsert semantics).
 *   - article-note-id (issue #211): the note-id semantics on the
 *     article-note id namespace, with one gate BEFORE the policy — the
 *     no-detached-notes gate. A note whose articleId resolves nowhere after
 *     the import (not in articlesToWrite, not local, not a bundled fixture)
 *     is skipped + counted (the preview's detachedArticleNotes warning) —
 *     an import can never leave a detached article note. No FK rewrite:
 *     article ids are never minted, so the articleId association survives
 *     every outcome unchanged and never a highlight/selector is
 *     synthesized.
 *   - location + overwrite: last-write-wins by savedAt — the incoming
 *     location is written only when strictly newer; older incoming stays
 *     skipped.
 *   - keep-both on article/location kinds behaves as skip (documented — the
 *     09-05 dialog offers keep-both only for the id kinds).
 *   - An incoming article identical to local (same id+revision+hash AND
 *     override state) is a calm no-op: not written, counted as skipped,
 *     never a conflict (Pitfall 4 fix — override state must match).
 *   - applyPreferences true ⇒ preferences = bundle.preferences; false ⇒ the
 *     field is absent (the 09-04 tx then omits db.settings entirely).
 *
 * @param bundle The Zod-validated export bundle.
 * @param _preview The preview the reader saw. NOT re-consumed for decisions —
 *   every per-record decision is re-derived from `bundle` against freshly
 *   re-read local PK sets (see the determinism note above). The parameter is
 *   part of the locked call shape so the dialog (09-05) passes the very
 *   preview it rendered.
 * @param overrides One PerKindOverride per conflict kind.
 * @param applyPreferences The reader's D9-12 "apply imported reading
 *   preferences?" choice (defaults from applyPreferencesDefault).
 * @param itemChoices Phase 17 per-item choices (optional — default empty;
 *   pre-Phase-17 callers behave identically to HEAD on a no-override
 *   library).
 */
export async function resolveImportPlan(
  bundle: ExportBundle,
  _preview: ImportPreviewData,
  overrides: Overrides,
  applyPreferences: boolean,
  itemChoices?: ImportItemChoices,
  importAssets: readonly ValidatedImportAsset[] = [],
  importKeptFiles: readonly ValidatedImportKeptFile[] = [],
): Promise<ResolvedImportPlan> {
  // Same loaders as detectImportPreview — the write-free re-read — plus
  // the local session-id set (issue #37; the preview carries no session
  // data because sessions never conflict and need no reader decision) and
  // the local subscription rows (issue #121 — the merge keys on the
  // NORMALIZED feed URL, not the row id).
  const [
    localArticles,
    localHighlights,
    localNotes,
    localArticleNotes,
    localBookmarks,
    localLocations,
    localBooksResult,
    localSessions,
    localSubscriptions,
    localCollectionsResult,
    localCompletions,
  ] = await Promise.all([
    dexieLibrarySource.list(),
    loadAllHighlights(),
    loadAllNotes(),
    loadAllArticleNotes(),
    loadAllBookmarks(),
    loadAllLocations(),
    listBooks(),
    loadAllReadingSessions(),
    loadAllSubscriptions(),
    // Issue #248 — the write-free re-read mirrors detectImportPreview (the
    // determinism note: decisions re-derive against FRESHLY re-read local
    // state).
    listCollections(),
    // The validated completion rows (T-246a rows already dropped by the
    // seam — a corrupt row can never masquerade as the local twin here).
    loadAllCompletions(),
  ]);
  const localBooks = localBooksResult.ok ? localBooksResult.books : [];
  const localCollections = localCollectionsResult.ok ? localCollectionsResult.collections : [];

  const localArticleById = new Map(localArticles.map((a) => [a.id, a]));
  const localBookById = new Map(localBooks.map((b) => [b.id, b]));
  const localHighlightIds = new Set(localHighlights.map((h) => h.id));
  const localNoteIds = new Set(localNotes.map((n) => n.id));
  const localArticleNoteIds = new Set(localArticleNotes.map((n) => n.id));
  const localBookmarkIds = new Set(localBookmarks.map((b) => b.id));
  const localLocationByKey = new Map(localLocations.map((l) => [locationKey(l), l]));
  const localSessionIds = new Set(localSessions.map((s) => s.id));
  // Issue #121 — local subscriptions keyed by normalized feedUrl (defensive
  // re-normalization: rows are normalized at save, but the merge key is
  // normalized at BOTH sides of every comparison) and by id (for collision
  // minting below).
  const localSubscriptionByFeedUrl = new Map<string, SubscriptionRecord>();
  for (const s of localSubscriptions) {
    const key = normalizeFeedUrl(s.feedUrl);
    if (key !== null) localSubscriptionByFeedUrl.set(key, s);
  }
  const localSubscriptionIds = new Set(localSubscriptions.map((s) => s.id));
  const planSubscriptionFeedUrls = new Set<string>();

  const plan: ResolvedImportPlan = {
    booksToWrite: [],
    articlesToWrite: [],
    highlightsToWrite: [],
    notesToWrite: [],
    articleNotesToWrite: [],
    bookmarksToWrite: [],
    locationsToWrite: [],
    assetsToWrite: [],
    keptFilesToWrite: [],
    printedPagesAdopted: { articleIds: [], bookIds: [] },
    sessionsToWrite: [],
    subscriptionsToWrite: [],
    collectionsToWrite: [],
    completionsToWrite: [],
    collectionActiveEntriesToWrite: [],
    localCollectionsBrokenByImport: 0,
    correctionsToWrite: [],
    correctionsNotApplied: 0,
    correctionsSetAside: 0,
    applyPreferences,
    starterRemoved: bundle.starterRemoved,
    ...(bundle.libraryName !== undefined ? { libraryName: bundle.libraryName } : {}),
    idRewrites: new Map<string, string>(),
    skipped: {
      books: 0,
      articles: 0,
      highlights: 0,
      notes: 0,
      articleNotes: 0,
      bookmarks: 0,
      locations: 0,
      collections: 0,
    },
  };
  if (applyPreferences) {
    plan.preferences = bundle.preferences;
  }

  // The metadata take-incoming predicate: the per-item "Use imported" choice
  // (D17-11) OR the per-kind overwrite as the honest bulk take-incoming.
  // Shared by books (issue #220) and articles — one rule for both.
  const metadataTakeIncoming = itemChoices?.metadataTakeIncoming ?? EMPTY_ITEM_CHOICE_SET;
  const takeIncomingMetadata = (id: string): boolean =>
    overrides["article-metadata-override"] === "overwrite" || metadataTakeIncoming.has(id);

  // ── Books: same-id different-hash conflict / overwrite / metadata choice /
  //    no-op duplicate — with the articles' merge-on-win override rule ──
  for (const b of bundle.books ?? []) {
    const local = localBookById.get(b.id);
    if (!local) {
      plan.booksToWrite.push(b); // new — always written (overrides ride)
      continue;
    }
    if (b.originalFileHash !== local.originalFileHash) {
      if (overrides["book"] === "overwrite") {
        // Incoming wins (same id — put over the local row); the reader's
        // LOCAL name survives unless take-incoming (D17-10 merge-on-win,
        // issue #220).
        plan.booksToWrite.push(
          withLocalPrintedPages(
            takeIncomingMetadata(b.id) ? b : withBookOverridesOf(b, local),
            local,
          ),
        );
      } else {
        plan.skipped.books++; // skip | keep-both (behaves as skip — no minted book ids)
      }
      continue;
    }
    let row: Book = local;
    let changed = false;
    if (
      b.coverAssetId !== undefined &&
      local.coverAssetId === undefined &&
      importAssets.some((a) => a.articleId === b.id && a.assetId === b.coverAssetId)
    ) {
      // Issue #207 — the same book, reprocessed on another device to gain
      // its cover: adopt the cover (and only the cover); every local field
      // stays as this device has it.
      row = { ...row, coverAssetId: b.coverAssetId };
      changed = true;
    }
    if (bookMetadataDiffers(b, local) && takeIncomingMetadata(b.id)) {
      // Issue #220 — a metadata-only book conflict resolved take-incoming:
      // the incoming overrides replace the local ones (a key-less incoming
      // side removes the local override — the explicit reader choice).
      row = withBookOverridesOf(row, b);
      changed = true;
    }
    if (changed) plan.booksToWrite.push(row);
    else plan.skipped.books++; // identical duplicate, or a metadata conflict kept local
  }

  // ── Articles: keep-higher-revision / content overwrite / metadata choice /
  //    no-op duplicate — with merge-on-win override protection (D17-10) ──
  // Phase 20 (20-05): the no-broken-refs gate — re-derived exactly as the
  // preview derived it (the determinism note above covers the window). A
  // dangling article skips BEFORE any conflict classification: no honest
  // import of it exists under ANY override (its images are not in the
  // bundle), and the preview already said so with the warning string.
  const dangling = danglingAssetArticleIds(bundle, importAssets);
  for (const a of bundle.articles) {
    if (dangling.has(a.id)) {
      plan.skipped.articles++; // the explicit dangling-assets skip reason
      continue;
    }
    const local = localArticleById.get(a.id);
    if (!local) {
      plan.articlesToWrite.push(a); // new — always written (overrides ride)
    } else if (!isSameSubstrate(a, local)) {
      // A revision (or repair) difference. Same revision, different words
      // is the content-divergence branch below (#144: isSameText would
      // also differ there, so it must not decide this one).
      // D-06 monotonic: only a STRICTLY higher incoming revision may replace
      // the local row (an explicit reader choice under Overwrite-all). The
      // LOCAL-wins path (equal-or-lower) stays untouched — no write, the
      // local row and its overrides are already safe.
      if (overrides["article-revision"] === "overwrite" && a.revision > local.revision) {
        plan.articlesToWrite.push(mergeOnWin(a, local, takeIncomingMetadata));
      } else {
        plan.skipped.articles++; // skip | keep-both(as skip) | lower revision
      }
    } else if (a.provenance.originalHtmlHash !== local.provenance.originalHtmlHash) {
      if (overrides["article-content-divergence"] === "overwrite") {
        // Incoming wins (content replaced) — the local name survives unless
        // take-incoming (D17-10).
        plan.articlesToWrite.push(mergeOnWin(a, local, takeIncomingMetadata));
      } else {
        plan.skipped.articles++;
      }
    } else if (metadataDiffers(a, local)) {
      // Metadata-only conflict (D17-11): keep-LOCAL by default; take-incoming
      // (per-item or bulk) writes the incoming row whole — a key-less
      // incoming row removes the local override (explicit reader choice).
      // Issue #114: the local addedAt is NOT reader metadata — it survives a
      // take-incoming whose incoming row lacks the stamp. The
      // always-take-incoming mergeOnWin IS that write: one helper owns both
      // the override-removal and the addedAt-fallback policy.
      if (takeIncomingMetadata(a.id)) {
        plan.articlesToWrite.push(mergeOnWin(a, local, () => true));
      } else {
        plan.skipped.articles++; // skip | keep-both (behaves as skip)
      }
    } else {
      plan.skipped.articles++; // identical duplicate INCLUDING override state — calm no-op
    }
  }

  // ── Highlights: keep-both mints ids FIRST so notes can follow (Pitfall 7) ──
  for (const h of bundle.highlights) {
    if (!localHighlightIds.has(h.id)) {
      plan.highlightsToWrite.push(h); // new — always written
    } else if (overrides["highlight-id"] === "keep-both") {
      const minted = crypto.randomUUID();
      plan.idRewrites.set(h.id, minted);
      plan.highlightsToWrite.push({ ...h, id: minted });
    } else if (overrides["highlight-id"] === "overwrite") {
      plan.highlightsToWrite.push(h); // same id — a put over the local row
    } else {
      plan.skipped.highlights++;
    }
  }

  // ── Notes: FK rewrite BEFORE any other decision (notes follow their
  // highlight), then the note-id conflict policy ──
  for (const n of bundle.notes) {
    let note = n;
    const rewrittenHighlightId = plan.idRewrites.get(n.highlightId);
    if (rewrittenHighlightId !== undefined) {
      note = { ...note, highlightId: rewrittenHighlightId };
    }
    if (!localNoteIds.has(note.id)) {
      plan.notesToWrite.push(note); // new — always written (FK already fixed)
    } else if (overrides["note-id"] === "keep-both") {
      const minted = crypto.randomUUID();
      plan.idRewrites.set(note.id, minted);
      plan.notesToWrite.push({ ...note, id: minted });
    } else if (overrides["note-id"] === "overwrite") {
      plan.notesToWrite.push(note); // same id — a put over the local row
    } else {
      plan.skipped.notes++;
    }
  }

  // ── Issue #211: article notes. Two gates before the note-id policy ──
  //
  // (1) THE NO-DETACHED-NOTES GATE. An article note is a pure association
  //     — no quote selector to re-resolve (highlights orphan-tolerantly
  //     ride because their text can re-anchor when the article arrives
  //     later; an article note with no article can NEVER render) — so a
  //     note whose article is nowhere on the receiving device after the
  //     import NEVER writes. The exact resolvable-after-import set: the
  //     plan's own articlesToWrite, the local articles (which the import
  //     never deletes), and the bundled fixtures. Every override-driven
  //     article skip keeps a local twin under the same id, so the only
  //     plan-time detach the preview could miss is the documented
  //     determinism window. Detached rows count as skipped (the
  //     dangling-assets discipline: plan.skipped + the preview warning
  //     carry the honest reason — never a silent drop).
  //
  // (2) THE NOTE-ID CONFLICT POLICY on the article-note id namespace — the
  //     passage-note semantics exactly: skip-by-default keeps the LOCAL
  //     row (its text, tags, timestamps, and association intact);
  //     overwrite puts the incoming row whole under its OWN id (every
  //     preserved field rides, the association included); keep-both mints
  //     a fresh uuid carrying the incoming text/tags/timestamps and the
  //     UNCHANGED articleId association. Article ids are never minted (no
  //     keep-both exists for article kinds), so — unlike passage notes,
  //     whose highlightId follows plan.idRewrites (Pitfall 7) — there is
  //     no FK to rewrite here and idRewrites stays the highlight/note FK
  //     map. NEVER a synthesized highlight or passage selector: the row
  //     rides byte-identically or under a minted id, nothing else.
  const starterRemoved = await isStarterRemovedAfterImport(bundle.starterRemoved);
  const resolvableAfterImport = new Set<string>([
    ...plan.articlesToWrite.map((a) => a.id),
    ...localArticleById.keys(),
    ...bundledFixtures.map((f) => f.id),
  ]);
  if (starterRemoved) resolvableAfterImport.delete(STARTER_ARTICLE_ID);
  for (const n of bundle.articleNotes ?? []) {
    if (!resolvableAfterImport.has(n.articleId)) {
      plan.skipped.articleNotes++; // detached — the preview warned (issue #211)
      continue;
    }
    if (!localArticleNoteIds.has(n.id)) {
      plan.articleNotesToWrite.push(n); // new — always written
    } else if (overrides["article-note-id"] === "keep-both") {
      const minted = crypto.randomUUID();
      plan.articleNotesToWrite.push({ ...n, id: minted });
    } else if (overrides["article-note-id"] === "overwrite") {
      plan.articleNotesToWrite.push(n); // same id — a put over the local row
    } else {
      plan.skipped.articleNotes++;
    }
  }

  // ── Bookmarks: the article notes' two gates on their own id namespace ──
  for (const b of bundle.bookmarks ?? []) {
    if (!resolvableAfterImport.has(b.articleId)) {
      plan.skipped.bookmarks++;
    } else if (!localBookmarkIds.has(b.id) || overrides["bookmark-id"] === "overwrite") {
      plan.bookmarksToWrite.push(b);
    } else if (overrides["bookmark-id"] === "keep-both") {
      plan.bookmarksToWrite.push({ ...b, id: crypto.randomUUID() });
    } else {
      plan.skipped.bookmarks++;
    }
  }

  // ── Locations: last-write-wins by savedAt under overwrite ──
  // Issue #144 — except that an incoming position saved against a
  // different original than the one this device keeps (a divergent article
  // skipped above) never replaces the local one: its offsets name other
  // words, and a position has no quote to re-match.
  const keptArticleById = new Map(localArticleById);
  for (const a of plan.articlesToWrite) keptArticleById.set(a.id, a);
  const bundleArticleById = new Map(bundle.articles.map((a) => [a.id, a]));
  for (const l of bundle.locations) {
    const local = localLocationByKey.get(locationKey(l));
    const kept = keptArticleById.get(l.articleId);
    if (isUnidentifiedLocation(l, bundleArticleById)) {
      plan.skipped.locations++; // no text in the bundle to identify — the preview warned
    } else if (!local) {
      plan.locationsToWrite.push(l); // new — always written
    } else if (kept !== undefined && !isSameOriginal(l, kept)) {
      plan.skipped.locations++; // another ingest's text — the local position stays
    } else if (
      overrides["location"] === "overwrite" &&
      l.savedAt > local.savedAt // strictly newer — LWW (D9-14)
    ) {
      plan.locationsToWrite.push(l);
    } else {
      plan.skipped.locations++; // skip | keep-both(as skip) | older incoming
    }
  }

  // ── Phase 20 (20-05): assets ride their article's resolution. Only the
  // WINNING articles' validated rows attach — an identical article is a
  // calm no-op (its local assets untouched), a skipped article writes
  // nothing, and rows belonging to no riding article drop inertly
  // (orphan-tolerant, the chapter precedent). applyImport consumes
  // assetsToWrite with per-article range-delete + puts inside the SAME
  // puts-only transaction (the 20-03 upsert-replacement discipline).
  const ridingArticleIds = new Set(plan.articlesToWrite.map((a) => a.id));
  // Issue #207 — a written book's cover rides with it (the asset row is
  // owned by the book id). Only the covers the written row names attach:
  // the book's own and the reader's chosen one.
  const ridingCoverKeys = new Set(
    plan.booksToWrite.flatMap((b) =>
      bookCoverAssetIds(b).map((assetId) => `${b.id}\u0000${assetId}`),
    ),
  );
  for (const asset of importAssets) {
    if (
      ridingArticleIds.has(asset.articleId) ||
      ridingCoverKeys.has(`${asset.articleId}\u0000${asset.assetId}`)
    ) {
      plan.assetsToWrite.push(asset);
    }
  }

  // ── Issue #234 (ADR 0027): kept PDFs follow their owner. A written owner
  // takes its file when Printed pages are on for the written row; a local
  // owner the plan does not write adopts Printed pages with the file when
  // its incoming twin (the same source) had them on. Either way the file
  // must carry the owner's saved source fingerprint — never attached to
  // text it did not come from. A written owner with them on but no file in
  // the bundle keeps a local file (applyImport deletes nothing for it), or
  // arrives without one and says so on this device.
  if (importKeptFiles.length > 0) {
    const writtenArticles = new Map(plan.articlesToWrite.map((a) => [a.id, a]));
    const writtenBooks = new Map(plan.booksToWrite.map((b) => [b.id, b]));
    const incomingArticles = new Map(bundle.articles.map((a) => [a.id, a]));
    const incomingBooks = new Map((bundle.books ?? []).map((b) => [b.id, b]));
    for (const file of importKeptFiles) {
      const written = writtenArticles.get(file.ownerId) ?? writtenBooks.get(file.ownerId);
      if (written !== undefined) {
        if (written.printedPages === true && sourceFingerprintOf(written) === file.fingerprint) {
          plan.keptFilesToWrite.push(file);
        }
        continue;
      }
      const incoming = incomingArticles.get(file.ownerId) ?? incomingBooks.get(file.ownerId);
      const local = localArticleById.get(file.ownerId) ?? localBookById.get(file.ownerId);
      if (
        incoming?.printedPages !== true ||
        local === undefined ||
        sourceFingerprintOf(local) !== file.fingerprint
      ) {
        continue; // no owner here for it — the file drops inertly
      }
      plan.keptFilesToWrite.push(file);
      if (local.printedPages !== true) {
        if ("originalFileHash" in local) plan.printedPagesAdopted.bookIds.push(local.id);
        else plan.printedPagesAdopted.articleIds.push(local.id);
      }
    }
  }

  // ── Spec #68 / issue #77: corrections follow their article (the rule on
  // ResolvedImportPlan.correctionsToWrite). Pure planning: the engine is a
  // pure function, so re-application happens HERE, never inside the
  // apply transaction. The first record per article wins (an
  // over-determined bundle never double-writes).
  if ((bundle.corrections ?? []).length > 0) {
    const writtenById = new Map(plan.articlesToWrite.map((a) => [a.id, a]));
    const ride = rideCorrections(bundle, await loadAllCorrections(), (id) => {
      const written = writtenById.get(id);
      if (written) return { article: written, local: false };
      const local = localArticleById.get(id);
      return local ? { article: local, local: true } : undefined;
    });
    plan.correctionsToWrite.push(...ride.toWrite);
    plan.correctionsNotApplied += ride.notApplied;
    plan.correctionsSetAside += ride.setAside;
  }

  // ── Issue #37: reading sessions merge by their per-visit uuid PRIMARY
  // KEY. A new id always writes (the history rides along); an id already
  // present locally keeps the LOCAL row — no duplication, no clobbering.
  // There is NO new ConflictKind and no reader choice: a visit row is
  // recorded history, not a reader-authored decision (the Phase 20 assets
  // ride-along precedent). The merge keys on the session's own PK only —
  // NOT on the article resolution above: a session whose article was
  // skipped as a conflict still rides (the local article under the same id
  // is exactly what the visit refers to), and a session whose article is
  // nowhere on this device rides as inert orphan history (the orphan-
  // tolerant highlight precedent — a visit HAPPENED; dropping it would be
  // silently discarding the reader's history).
  for (const session of bundle.readingSessions ?? []) {
    if (!localSessionIds.has(session.id)) {
      plan.sessionsToWrite.push(session);
    }
    // else: same-visit uuid already local — calm no-op (keep local).
  }

  // ── Issue #121: feed subscriptions merge by the NORMALIZED VALIDATED
  // FEED URL. A feedUrl already present locally keeps the LOCAL row — its
  // local preview cache is never clobbered by the incoming one (the cache
  // is the reader's own captured state; the ride-along has no reader
  // decision, the reading-sessions precedent). A new feedUrl always
  // writes; when the incoming ROW ID collides locally with a DIFFERENT
  // feed, a fresh uuid is minted so the put can never silently re-point a
  // local row. NO network request happens here or downstream — the bounded
  // previews ride inside the rows (the honesty constraint is structural:
  // nothing in the import path fetches).
  for (const subscription of bundle.subscriptions ?? []) {
    const incomingKey = normalizeFeedUrl(subscription.feedUrl);
    if (incomingKey !== null && localSubscriptionByFeedUrl.has(incomingKey)) {
      continue; // same feed already local — keep the LOCAL row + its cache
    }
    if (incomingKey === null) {
      // Unreachable through a validated bundle (httpUrl refinement) — a
      // non-http(s) feedUrl never parses. Refuse the ROW calmly rather
      // than write an un-mergeable key: the ride-along has no reader
      // decision to surface it against, and never-coerce (STATE-04)
      // forbids persisting a row whose merge key cannot normalize.
      continue;
    }
    // An over-determined bundle carrying the same feedUrl twice must not
    // double-write either — the FIRST incoming row wins (the first-seen
    // merge shape, LibrarySource L173-190 precedent).
    if (!planSubscriptionFeedUrls.has(incomingKey)) {
      const id = mintUniqueId(localSubscriptionIds, subscription.id);
      const row = { ...subscription, id, feedUrl: incomingKey };
      localSubscriptionIds.add(id);
      plan.subscriptionsToWrite.push(row);
      planSubscriptionFeedUrls.add(incomingKey);
    }
  }

  // Issue #236 — validate revision/range compatibility BEFORE accepting an
  // incoming structural snapshot. For unchanged canonical content, keep a
  // valid LOCAL snapshot frozen even when imported metadata wins: an absent,
  // invalid, or differently generated incoming map must not renumber local
  // destinations. Changed content/revision never inherits old structure.
  // Without compatible local structure, strip an invalid incoming snapshot
  // and let the reader derive on open; the article itself still imports.
  plan.articlesToWrite = plan.articlesToWrite.map((a) => {
    const local = localArticleById.get(a.id);
    if (
      local?.structure !== undefined &&
      isSameText(a, local) &&
      local.provenance.originalHtmlHash === a.provenance.originalHtmlHash
    ) {
      const frozen = validateWorkStructure(a, local.structure);
      if (frozen !== null) return { ...a, structure: frozen };
    }
    return withValidatedStructure(a);
  });

  // ── Issue #248: collections, shared completion, and Continue memories.
  // Runs AFTER the structure fold above so every work-chapter target
  // validates against the rows that will ACTUALLY exist (a frozen or
  // stripped snapshot included) — the boundary gate resolves against
  // winning state, never against the bundle's hopes.
  //
  // Collection rows: the ONE gate (collectionImportsCleanly) refuses an
  // invalid arrangement WHOLE (duplicate entry ids, duplicate targets, or
  // any target that does not resolve against the winning rows) — entries
  // are never silently stripped and a valid local collection is never
  // replaced by invalid data. A new valid collection always writes (the
  // fresh-library restore); a same-id IDENTICAL row is a calm no-op; a
  // same-id DIFFERENT row is the #249 explicit choice: use-imported (the
  // per-item set — the incoming arrangement whole, put over the local row)
  // or the keep-LOCAL default (the local arrangement untouched). Never an
  // order merge, never a quiet entry drop. All not-written outcomes count
  // in plan.skipped.collections so the post-import status is honest, while
  // the PREVIEW's unresolved/conflicting split and per-collection details
  // carry the reasons.
  const collectionUseImported = itemChoices?.collectionUseImported ?? EMPTY_ITEM_CHOICE_SET;
  const collectionKeepBoth = itemChoices?.collectionKeepBoth ?? EMPTY_ITEM_CHOICE_SET;
  // Issue #249 — keep-both rewrites: the incoming collection id → the minted
  // copy's id + the old→new entry-id map. The remembered active-entry
  // ride-along consumes this so the imported arrangement's Continue memory
  // follows its MINTED identities, not the bundle's original ones.
  const collectionIdRewrites = new Map<
    string,
    { collectionId: string; entryIds: Map<string, string> }
  >();
  const winningFolds = buildWinningFolds(
    plan.articlesToWrite,
    plan.booksToWrite,
    localArticles,
    localBooks,
    starterRemoved,
  );
  const localCollectionById = new Map(localCollections.map((c) => [c.id, c]));
  const ambiguousIds = ambiguousCollectionIds(bundle.collections ?? []);
  // Issue #249 — first-seen wins within the bundle itself (the LibrarySource
  // L173-190 merge shape): an over-determined bundle carrying one collection
  // id twice resolves the id ONCE — the repeated row is the honest skipped
  // no-op, never a second use-imported put or a second keep-both copy.
  const seenBundleCollectionIds = new Set<string>();
  for (const c of bundle.collections ?? []) {
    const local = localCollectionById.get(c.id);
    if (ambiguousIds.has(c.id) || !collectionImportsCleanly(c, winningFolds)) {
      plan.skipped.collections++; // invalid — refused whole (the preview warned)
      continue;
    }
    if (seenBundleCollectionIds.has(c.id)) {
      plan.skipped.collections++; // repeated row — the first one owned the id
      continue;
    }
    seenBundleCollectionIds.add(c.id);
    if (!local) {
      plan.collectionsToWrite.push(c); // new — always written (references validated above)
      localCollectionById.set(c.id, c); // identical incoming duplicates are no-ops
    } else if (sameCollectionRow(c, local)) {
      plan.skipped.collections++; // identical duplicate — calm no-op
    } else if (collectionKeepBoth.has(c.id)) {
      // #249 keep-both: the incoming arrangement lands as a SEPARATE
      // collection — a fresh collection id and FRESH entry identities (the
      // entry id is the stable membership identity later slices address;
      // two rows must never share them). Targets ride UNCHANGED: the copy
      // references the same winning readings — never a cloned article, book,
      // location, highlight, note, or completion (ADR 0011). The gate above
      // already validated every target against the winning rows, so the
      // copy lands valid by construction.
      const entryIds = new Map<string, string>();
      const entries = c.entries.map((entry) => {
        const id = crypto.randomUUID();
        entryIds.set(entry.id, id);
        return { ...entry, id };
      });
      const copyId = mintUniqueId(localCollectionById); // never collide
      const copy: Collection = { ...c, id: copyId, entries };
      plan.collectionsToWrite.push(copy);
      localCollectionById.set(copyId, copy);
      collectionIdRewrites.set(c.id, { collectionId: copyId, entryIds });
    } else if (collectionUseImported.has(c.id)) {
      // #249 use-imported: the incoming arrangement WHOLE (the gate above
      // already validated every target against the winning rows) — a put
      // over the local row, its order and its targets intact.
      plan.collectionsToWrite.push(c);
    } else {
      // #249 keep-local default — the local arrangement untouched. The
      // breakage admission happens in the whole-library preflight walk
      // below (AC 4 — it covers every affected local collection, with
      // blame attributed). The row is never destroyed or silently left.
      plan.skipped.collections++;
    }
  }

  // Issue #249 — the whole-library preflight (AC 4's protective core):
  // EVERY local collection — not only ids with an incoming twin — is
  // checked against the rows that ACTUALLY win, with blame attributed.
  // Valid against the pre-import rows but no longer resolving after the
  // reader's content choices ⇒ THIS import broke it ⇒ admitted on the plan
  // (the post-import status says so). Already-broken rows are never blamed
  // on this import, and a row the plan REPLACED (use-imported) is moot —
  // the winning arrangement now stands under that id. Rows are never
  // destroyed: the reader keeps valid local data, a clear post-import
  // reason, and the edit/delete tools to revise.
  const preImportFolds = buildWinningFolds([], [], localArticles, localBooks, starterRemoved);
  const replacedCollectionIds = new Set(plan.collectionsToWrite.map((c) => c.id));
  for (const local of localCollections) {
    if (replacedCollectionIds.has(local.id)) continue; // replaced — old targets moot
    if (
      collectionImportsCleanly(local, preImportFolds) &&
      !collectionImportsCleanly(local, winningFolds)
    ) {
      plan.localCollectionsBrokenByImport++;
    }
  }

  // Shared completion rows merge by their COMPUTED targetKey identity (the
  // primary key): a schema-valid row with no local twin always writes, and
  // a row STRICTLY NEWER than its local twin replaces it — the same
  // newest-signal arbitration the completion algebra applies between a
  // correction and a later reading signal (an older backup signal never
  // clobbers a newer local truth). A row whose carried key mismatches its
  // computed identity is corrupt (T-246a) and never coerces into the plan.
  // No ConflictKind and no reader choice: completion is recorded reading
  // state, not a reader-authored record (the sessions ride-along
  // precedent). Targets are NOT re-validated here — a completion for an
  // unavailable reading rides inertly (the orphan-tolerant session
  // precedent: the assertion happened; the derivation only ever reads rows
  // whose key matches a live target).
  //
  // Issue #259 — the Mark unread stamp (markedUnreadAt) merges apart from
  // the newest-signal rule: the LATER of the two stamps survives either
  // way. A newer finished/unfinished signal from a device that never saw
  // the Mark unread must not revive the Time read the reader gave up, and a
  // Mark unread made elsewhere reaches a local row that is otherwise newer.
  const localCompletionByKey = new Map(localCompletions.map((r) => [r.targetKey, r]));
  const planCompletionKeys = new Set<string>();
  for (const row of bundle.completions ?? []) {
    if (row.targetKey !== completionTargetKey(row.target)) continue; // T-246a — never coerce
    if (planCompletionKeys.has(row.targetKey)) continue; // over-determined bundle — first wins
    const local = localCompletionByKey.get(row.targetKey);
    if (local === undefined || row.updatedAt > local.updatedAt) {
      plan.completionsToWrite.push(withLaterUnreadStamp(row, local));
      planCompletionKeys.add(row.targetKey);
    } else if (laterUnreadStamp(row, local) !== local.markedUnreadAt) {
      // Same-or-older incoming signal — the LOCAL row stands, gaining only
      // the incoming row's later Mark unread stamp.
      plan.completionsToWrite.push(withLaterUnreadStamp(local, row));
      planCompletionKeys.add(row.targetKey);
    }
    // else: same-or-older incoming signal — keep the LOCAL row.
  }

  // Remembered active entries ride ONLY collections this plan writes, each
  // validated against the WRITTEN collection's CURRENT entries (a stale
  // entry id degrades to the Continue fallback — navigation context is
  // never worth blocking a restore, the fail-quiet store contract). A
  // kept-local collection keeps its LOCAL memory untouched; an over-
  // determined bundle writes the FIRST row per collection. Issue #249: a
  // keep-both copy wrote under MINTED identities, so a row addressed to the
  // bundle's ORIGINAL collection id follows the rewrite map — collection id
  // and entry id reminted together, the imported arrangement's Continue
  // memory landing on its copy, never on the reader's local arrangement.
  const writtenCollectionById = new Map(plan.collectionsToWrite.map((c) => [c.id, c]));
  const seenContextCollections = new Set<string>();
  for (const row of bundle.collectionActiveEntries ?? []) {
    const rewrite = collectionIdRewrites.get(row.collectionId);
    const collection =
      rewrite !== undefined
        ? writtenCollectionById.get(rewrite.collectionId)
        : writtenCollectionById.get(row.collectionId);
    if (collection === undefined) continue; // kept-local or refused — local memory stays
    const entryId = rewrite !== undefined ? rewrite.entryIds.get(row.entryId) : row.entryId;
    if (entryId === undefined || !collection.entries.some((e) => e.id === entryId)) continue; // stale pointer
    if (seenContextCollections.has(collection.id)) continue; // first row wins
    seenContextCollections.add(collection.id);
    plan.collectionActiveEntriesToWrite.push(
      rewrite !== undefined ? { ...row, collectionId: rewrite.collectionId, entryId } : row,
    );
  }

  return plan;
}

/** The row without its structural snapshot (the snapshot key omitted —
 * ArticleSchema's additive-optional contract: absence = derive locally). */
function stripInvalidStructure(a: CanonicalArticle): CanonicalArticle {
  const { structure: _stripped, ...rest } = a;
  return rest;
}

/**
 * withValidatedStructure — the ONE incoming-snapshot sanitize shape (the
 * #236 gate): keep a structure-carrying row only when its snapshot
 * VALIDATES; otherwise strip the snapshot so the winner derives structure
 * locally on open. Shared by the preview's two fold tiers and the plan's
 * final structure fold, so the three passes cannot fork the rule.
 */
function withValidatedStructure(a: CanonicalArticle): CanonicalArticle {
  if (a.structure === undefined) return a;
  return validateWorkStructure(a, a.structure) !== null ? a : stripInvalidStructure(a);
}

/**
 * mintUniqueId — the ONE mint-until-unique shape (keep-both collection
 * copies and colliding subscription ids): seed with `seed` when given
 * (the row's own id may already be free), otherwise a fresh
 * crypto.randomUUID — then mint until not in `taken`. `taken` may be a Set
 * or a Map keyed by id (the callers' collision domains differ); it is NOT
 * mutated — callers add the result to their own tracking structure.
 */
function mintUniqueId<K extends string>(
  taken: ReadonlySet<K> | ReadonlyMap<K, unknown>,
  seed?: string,
): string {
  let id = seed ?? crypto.randomUUID();
  while (taken.has(id as K)) id = crypto.randomUUID();
  return id;
}
