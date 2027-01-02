// src/ingestion/addToLibrary.ts
// Issue #4 — the addToLibrary() policy service: ingest → dedupe-refuse →
// atomic save (article or book path) → navigation-ready outcome. The add
// dialog previously inlined this policy three times (url/paste, epub, and
// file submission arms) with the asset/book attribution logic beside it;
// this module is now the ONE home. The dialog keeps form chrome, size
// validation, and calm refusal copy, and calls the service once per
// submission arm.
//
// Contracts (carried verbatim from the dialog this was extracted from):
//   - D7-07 dedupe-refuse: has()/hasBook() BEFORE save/saveBook. Ids are
//     content-derived (slug or content hash), so identical input re-adds
//     refuse instead of overwriting (no orphaned highlights/notes).
//   - D16-09 refusal-only: a duplicate is refused as
//     `{outcome: "refused", reason: "already-in-library"}` — never
//     overwritten, never silently re-saved.
//   - D20-04/D20-15 atomic save: the article AND its validated envelope
//     assets ride ONE save call (LibrarySource.save's atomic upsert /
//     booksStore.saveBook's one transaction) — a saved item is always
//     complete.
//   - The outcome union (saved-article / saved-book / refused / failed) is
//     the whole policy surface: the service NEVER throws for policy reasons.
//     An IngestionError passes its typed reason through; the browser's
//     storage failing is `failed` (issue #250 — an Error, not a Refusal);
//     any other throw (file read, JSON parse, ZodError, unexpected client
//     bug) surfaces as the server-error catch-all. outcomeOfThrow is the one
//     home of that rule.
//
// Threat register:
//   - T-16-04 (dedupe-refuse regression) → the single saveArticle/
//     saveBook sequence keeps has()/hasBook() strictly before save.
//   - Transport re-validation is NOT relaxed by this move: ingest* (the
//     IngestionClient pipeline) still re-validates the response at the
//     network boundary before any result reaches this module.
import {
  browserPreferredLanguages,
  ingestUrl,
  ingestHtml,
  ingestMarkdown,
  ingestPdf,
  ingestEpub,
  ingestPastedTranscript,
  IngestionError,
  type IngestionSuccess,
  type ValidatedAsset,
} from "./IngestionClient";
import { extractYouTubeVideoId } from "./youtube";
import {
  NO_EDITS,
  buildReviewSave,
  type ReviewDocument,
  type ReviewEdits,
} from "./contents/contentsReviewModel";
import { pdfBookId } from "./contents/pdfBook";
import { renderPdfCover } from "./pdfClient";
import { dexieLibrarySource } from "./LibrarySource";
import { hasBook, saveBook } from "../persistence/booksStore";
import type { BookAsset } from "../persistence/booksStore";
import type { KeptFileRecordRow } from "../persistence/db";
import { isIndexedDbFailure } from "../persistence/errors";
import { keptFileRow, pdfFingerprint, sourceFingerprintOf } from "../persistence/keptFilesStore";
import { bytesToBase64 } from "./ingestCopy";
import { normalizeTags } from "./library/tagText";
import { effectiveBookTitle } from "./library/effectiveMetadata";
import type { IngestionFailureReason } from "./types";
import type { Block, CanonicalArticle } from "../content/types";
import type { Correction } from "../content/schema";
import { referencedAssetIds } from "../content/assets/referencedAssets";
import { isAddressOf, preQueryHashId } from "../content/articleIdentity";
import { requestPersistentStorageOnce } from "../persistence/persistentStorage";
// Issue #112 — the saved-result screen's "ingestion limits" copy is the ONE
// extraction-note derivation set (the same sentences ArticleView renders):
// this module derives them once at save time so the dialog never re-reads
// the article or forks the copy. Pure functions over the model — no cycle
// (extractionNote imports content/types only).
import {
  annotationsNote,
  extractionNote,
  partialContentWarnings,
  readingOrderNote,
} from "../routes/extractionNote";

/**
 * AddToLibraryInput — one submission arm of the add dialog. The file arm
 * carries the picked File whole: the service owns the extension dispatch
 * and the read/base64 encoding (the DIALOG still owns the size-cap
 * refusal BEFORE any read — T-16-05 earliest-enforcement stays upstream
 * of this module).
 */
export type AddToLibraryInput =
  | { kind: "url"; url: string }
  | { kind: "paste"; html: string }
  // Issue #208 — `asBook`: a PDF the reader chose to add as a book (ADR
  // 0023). Absent or false, a PDF is one article, exactly as before.
  // Issue #234 (ADR 0027) — `printedPages`: the reader chose to open the PDF
  // in Printed pages. Keepbook then keeps the file (one per book) in the
  // same save. Absent, a PDF opens in the text, exactly as before.
  | { kind: "file"; file: File; asBook?: boolean; printedPages?: boolean }
  // Issue #208 — a file already read for Contents review (prepareFile),
  // saved with the reader's edits (NO_EDITS = "Add now", the default save).
  | { kind: "prepared"; prepared: PreparedFile; edits: ReviewEdits; printedPages?: boolean }
  // The youtube-bot-check fallback — the reader pasted the transcript text
  // from YouTube's transcript panel; `title` is the reader-provided name
  // (required — the dialog refuses an empty one, so ingest never fabricates
  // a neutral title) and `url` is the refused video's URL (provenance +
  // the yt-<hash> identity, never re-fetched).
  | { kind: "transcript-paste"; text: string; title: string; url?: string };

/**
 * SavedArticleResult — the saved-article outcome's display payload (issue
 * #112): title, provenance sourceUrl, and the extraction-note
 * disclosures, ALL derived from the SAME row that just saved so the dialog
 * never re-reads the article or forks the copy derivations.
 */
export type SavedArticleResult = {
  outcome: "saved-article";
  articleId: string;
  /** The saved article's canonical title (provenance.title). */
  title: string;
  /** The canonical original link (provenance.sourceUrl) — absent for
   * paste/upload arms (D7-08). Renders the "See the original" link. */
  sourceUrl?: string;
  /** The low-confidence disclosure sentence, or undefined for a
   * confident save (the ONE extractionNote derivation). */
  note?: string;
  /** Per-part disclosure lines ([] when nothing fell — ADR-0003). */
  warnings: string[];
  /** The degraded-anchoring disclosure, or undefined when reliable. */
  degraded?: string;
  /** The uncertain-reading-order disclosure naming the PDF pages (ADR
   * 0016), or undefined when every page's order was sure. */
  readingOrder?: string;
};

/**
 * SavedBookResult — the saved-book outcome's display payload (issue #113):
 * the book title, the D12-11 skipped-chapter count, and the first AVAILABLE
 * chapter's article id — the "Open book" target. Chapters ARE articles (the
 * same #/article/<id> hash route), so no separate book route is introduced.
 */
export type SavedBookResult = {
  outcome: "saved-book";
  bookId: string;
  /** The saved book's display name (effectiveBookTitle — a fresh save has
   * no override, so this is the ingested title). */
  title: string;
  /** The D12-11 skip-disclosure count (0 when every chapter admitted). */
  skippedChapterCount: number;
  /**
   * The first chapter the reader can open, in the book's declared TOC order
   * (the same partial-import-tolerant resolution BookRow's title link uses:
   * first DECLARED chapter that is live, falling back to the first live
   * article). Undefined when no chapter row is live — "Open book" stays
   * hidden, the honest nothing-to-open state (BookRow's unlinked-title twin).
   */
  firstChapterArticleId?: string;
};

/** AddToLibraryFailure — a failed add: an Error, never a refusal reason. */
export type AddToLibraryFailure = { outcome: "failed"; cause: "storage" };

/**
 * AddToLibraryOutcome — the navigation-ready result of one submission.
 * - `saved-article` → the caller shows the saved-result screen (issue #112):
 *   the display payload is the SavedArticleResult above; "Open article"
 *   navigates to the `articleId` hash anchor.
 * - `saved-book` → the caller shows the SAME saved-result screen (issue
 *   #113: the dialog stays open; the book never auto-opens — an auto-opened
 *   chapter would mark the book started and destroy Unread). The payload is
 *   the SavedBookResult above; "Open book" navigates to
 *   `firstChapterArticleId`'s hash anchor; the skip count renders the D12-11
 *   disclosure in the card.
 * - `refused` → the caller stays open and renders the calm DOC-06 phrase
 *   via mapReasonToCopy(reason); `already-in-library` is the D7-07
 *   dedupe-refuse (D16-09 refusal-only — no save ever happened). Issue
 *   #124: an article-path duplicate carries `existingArticleId` — the
 *   canonical id of the row ALREADY in the library (the server-derived
 *   slug the refusal just checked). Display metadata only: it lets an
 *   inline adder (Discover's + affordance) offer "Open" on the existing
 *   row; it never re-saves, never overwrites, and is absent for refusals
 *   where no id is known.
 * - `failed` → the operation failed, though the content was fine (issue
 *   #250). `cause: "storage"`: the browser's storage refused, and nothing was
 *   added. The caller renders STORAGE_SAVE_FAILED_COPY.
 */
export type AddToLibraryOutcome =
  | SavedArticleResult
  | SavedBookResult
  | AddToLibraryFailure
  | {
      outcome: "refused";
      reason: IngestionFailureReason;
      /** The already-saved article's canonical id (article-path
       * `already-in-library` only — see the module header). */
      existingArticleId?: string;
      /** Issue #15 — the already-saved book's content-hash id (EPUB-path
       * `already-in-library` only). Same display-metadata contract as
       * existingArticleId: it lets a collection import reference the
       * existing book; it never re-saves or overwrites. */
      existingBookId?: string;
      /** Issue #157 — a `rate-limited` refusal's wait before retrying, in
       * seconds, so the copy can say when to try again. */
      retryAfterSeconds?: number;
    };

/**
 * bookAssetsForChapters — attribute validated envelope assets to chapter
 * articles, producing the flat BookAsset list saveBook persists (the
 * 20-03 contract). An asset referenced by TWO chapters produces TWO rows
 * (the [articleId+assetId] compound key makes rows article-owned — D20-15);
 * an envelope asset no chapter references is dropped (the attribution is
 * model-driven, never envelope-driven).
 */
export function bookAssetsForChapters(
  chapters: readonly { id: string; blocks: readonly Block[] }[],
  assets: readonly ValidatedAsset[],
): BookAsset[] {
  const byId = new Map(assets.map((asset) => [asset.assetId, asset]));
  const out: BookAsset[] = [];
  for (const chapter of chapters) {
    for (const assetId of referencedAssetIds(chapter.blocks)) {
      const asset = byId.get(assetId);
      if (asset) {
        out.push({ articleId: chapter.id, ...asset });
      }
    }
  }
  return out;
}

/**
 * cleanTagsForSave — the one input-sanitizing seam for the optional tags
 * riding an addToLibrary call (issue #75, decision #71): delegates to the
 * shared tagText.normalizeTags — trim, drop empties (mirrors the
 * `z.string().min(1)` schema constraint — a stray empty string would
 * produce an invalid row the next read drops), and dedupe
 * case-insensitively (first-seen casing wins — no case twins from a
 * hand-rolled caller). The TagPicker routes case-insensitive duplicates to
 * the stored casing; the persisted write seams re-route at save.
 */
function cleanTagsForSave(tags: readonly string[]): string[] {
  return normalizeTags(tags);
}

/**
 * withTags — returns the record carrying the cleaned tags when any exist,
 * else the record untouched (an empty tag list must not introduce a field
 * the ingest result didn't have — the additive `.default([])` hydration
 * makes both shapes valid, but the untouched pass-through is the honest
 * no-op).
 */
function withTags<T extends { tags?: string[] }>(record: T, tags: readonly string[]): T {
  const cleaned = cleanTagsForSave(tags);
  return cleaned.length > 0 ? { ...record, tags: cleaned } : record;
}

/** outcomeOfThrow — what a throw anywhere in the add flow means to the reader. */
function outcomeOfThrow(
  e: unknown,
):
  | AddToLibraryFailure
  | { outcome: "refused"; reason: IngestionFailureReason; retryAfterSeconds?: number } {
  if (e instanceof IngestionError) {
    return e.retryAfterSeconds === undefined
      ? { outcome: "refused", reason: e.reason }
      : { outcome: "refused", reason: e.reason, retryAfterSeconds: e.retryAfterSeconds };
  }
  if (isIndexedDbFailure(e)) return { outcome: "failed", cause: "storage" };
  return { outcome: "refused", reason: "server-error" };
}

/**
 * addToLibrary — the ONE ingest-and-persist policy. One call per dialog
 * submission arm; never throws for policy reasons (see AddToLibraryOutcome).
 *
 * Issue #75 (decision #71) — the optional `tags` apply to the SAVED record
 * (article or book) in the same atomic save; empty/absent saves exactly as
 * before. Tags never influence dedupe-refusal (D7-07 stays identity-only).
 */
export async function addToLibrary(
  input: AddToLibraryInput,
  tags: readonly string[] = [],
): Promise<AddToLibraryOutcome> {
  try {
    const outcome = await addInput(input, tags);
    // Issue #155 (review P6) — once something is saved, ask the browser to
    // keep the library. Firefox prompts here, in context, not at app start.
    if (outcome.outcome === "saved-article" || outcome.outcome === "saved-book") {
      void requestPersistentStorageOnce();
    }
    return outcome;
  } catch (e) {
    return outcomeOfThrow(e);
  }
}

/** addInput — the one dispatch over what the reader offered; throws on failure. */
async function addInput(
  input: AddToLibraryInput,
  tags: readonly string[],
): Promise<AddToLibraryOutcome> {
  if (input.kind === "prepared") {
    return await savePrepared(input.prepared, input.edits, tags, input.printedPages === true);
  }
  if (input.kind === "file" && /\.epub$/i.test(input.file.name)) {
    return await addEpubBook(input.file, tags);
  }
  if (input.kind === "file" && input.asBook === true && /\.pdf$/i.test(input.file.name)) {
    const prepared = await prepareFile(input.file, true);
    if (prepared.outcome !== "prepared") return prepared;
    return await savePrepared(prepared.prepared, NO_EDITS, tags, input.printedPages === true);
  }
  if (input.kind === "file" && input.printedPages === true && /\.pdf$/i.test(input.file.name)) {
    const bytes = new Uint8Array(await input.file.arrayBuffer());
    const result = await ingestPdf(bytesToBase64(bytes), input.file.name);
    const kept = await printedPagesSave(result.article, bytes);
    return await saveArticle({ ...result, article: kept.article }, tags, [], kept.row);
  }
  return await saveArticle(await ingestArticleInput(input), tags);
}

/**
 * ingestArticleInput — the single-article ingest dispatch: url / paste /
 * picked file (`.md` → ingestMarkdown, filename forwarded ONLY as the
 * D8-17 title hint; `.pdf` → chunked base64 → ingestPdf; else →
 * ingestHtml, title derived from content metadata).
 */
async function ingestArticleInput(
  input: Exclude<AddToLibraryInput, { kind: "prepared" }>,
): Promise<IngestionSuccess> {
  if (input.kind === "url") {
    // Issue #59 (decisions #56/#57) — the reader's ordered browser languages
    // ride ONLY the YouTube-URL branch (the server's caption track
    // selection); an ordinary article URL keeps the byte-identical {url}
    // body (extractYouTubeVideoId is the same dispatcher the server runs —
    // no fork, and the branch is request-free).
    return extractYouTubeVideoId(input.url) !== null
      ? ingestUrl(input.url, browserPreferredLanguages())
      : ingestUrl(input.url);
  }
  if (input.kind === "paste") return ingestHtml(input.html);
  if (input.kind === "transcript-paste") {
    return ingestPastedTranscript(input.text, input.title, input.url);
  }
  const { file } = input;
  if (/\.md$/i.test(file.name)) {
    return ingestMarkdown(await file.text(), file.name);
  }
  if (/\.pdf$/i.test(file.name)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return ingestPdf(bytesToBase64(bytes), file.name);
  }
  return ingestHtml(await file.text());
}

/**
 * savedPreQueryHashId — issue #143 (ADR 0021). A query address's id
 * carries a `-q-<hash>` suffix; rows saved before #143 hold the same id
 * WITHOUT it (the old scheme ignored the query, so /post?id=1, /post?id=2
 * and /post all shared one id). Existing rows keep their ids — nothing is
 * migrated — so a re-add of the same address must find the old row here.
 *
 * The old id alone is ambiguous, and `provenance.sourceUrl` may be the
 * page's DECLARED canonical (shared by every ?id= variant), so comparing
 * declared addresses could merge distinct articles. Instead the row counts
 * only when one of its addresses (sourceUrl or a remembered alias) hashes
 * to the suffix in the new id — i.e. it is the exact address the new id
 * was minted from. When no address proves that, the add saves a second
 * row: a visible duplicate is the honest failure, a merge is not.
 * Returns the old row's id, or null.
 */
async function savedPreQueryHashId(article: CanonicalArticle): Promise<string | null> {
  const candidate = preQueryHashId(article.id);
  if (candidate === null) return null;
  const row = await dexieLibrarySource.open(candidate.oldId);
  if (!row) return null;
  for (const url of [row.provenance.sourceUrl, ...(row.provenance.sourceAliases ?? [])]) {
    if (url !== undefined && (await isAddressOf(url, candidate.addressHash))) {
      return candidate.oldId;
    }
  }
  return null;
}

/**
 * saveArticle — the D7-07 dedupe-refuse + D20-04 atomic article save, the
 * ONE home of the policy the three article arms used to repeat. The
 * optional tags ride the SAME atomic save (issue #75, decision #71) — a
 * saved article is always complete, tags included.
 *
 * Issue #112 — the outcome carries the saved-result display payload derived
 * from the SAME row that just saved: canonical title, provenance sourceUrl,
 * and the extraction-note disclosures (low-confidence sentence, per-part
 * warnings, degraded anchoring, uncertain PDF reading order) via the ONE copy
 * derivations the reader view renders. A confident save carries
 * note/degraded/readingOrder undefined and
 * warnings [] — the dialog renders silence.
 */
async function saveArticle(
  result: Pick<IngestionSuccess, "article" | "assets">,
  tags: readonly string[],
  corrections: readonly Correction[] = [],
  keptFile?: KeptFileRecordRow,
): Promise<AddToLibraryOutcome> {
  const preQueryId = await savedPreQueryHashId(result.article);
  if (preQueryId !== null) {
    return { outcome: "refused", reason: "already-in-library", existingArticleId: preQueryId };
  }
  if (await dexieLibrarySource.has(result.article.id)) {
    // Issue #124 — the refusal carries the existing row's canonical id so
    // an inline adder can offer "Open" on it. The row itself is NEVER
    // touched here (D7-07/D16-09): no save, no overwrite, no annotation
    // orphaning.
    return {
      outcome: "refused",
      reason: "already-in-library",
      existingArticleId: result.article.id,
    };
  }
  const article = withTags(result.article, tags);
  // Only a PDF read in printed pages carries a kept file: every other save
  // stays exactly the call it was.
  const inserted =
    keptFile === undefined
      ? await dexieLibrarySource.saveIfAbsent(article, result.assets, corrections)
      : await dexieLibrarySource.saveIfAbsent(article, result.assets, corrections, keptFile);
  if (!inserted) {
    return {
      outcome: "refused",
      reason: "already-in-library",
      existingArticleId: result.article.id,
    };
  }
  return {
    outcome: "saved-article",
    articleId: result.article.id,
    title: result.article.provenance.title,
    sourceUrl: result.article.provenance.sourceUrl,
    note: extractionNote(result.article),
    warnings: partialContentWarnings(result.article),
    degraded: annotationsNote(result.article),
    readingOrder: readingOrderNote(result.article),
  };
}

/**
 * printedPagesSave — issue #234 (ADR 0027): a PDF the reader chose to open
 * in Printed pages. The kept file must be the file the text came from: the
 * server's source fingerprint is checked against the bytes (a mismatch is a
 * server fault, refused calmly with nothing saved). The article opens in
 * Printed pages (its remembered view).
 */
async function printedPagesSave(
  article: CanonicalArticle,
  bytes: Uint8Array,
): Promise<{ article: CanonicalArticle; row: KeptFileRecordRow }> {
  const fingerprint = sourceFingerprintOf(article);
  if ((await pdfFingerprint(bytes)) !== fingerprint) throw new IngestionError("server-error");
  return {
    article: { ...article, printedPages: true, lastView: "printed-pages" },
    row: keptFileRow(article.id, fingerprint, bytes),
  };
}

/**
 * addEpubBook — the book path: binary read → chunked base64 → ingestEpub;
 * book-level dedupe-refuse (hasBook BEFORE saveBook — re-uploading
 * identical bytes produces the same content-hash book id); ONE
 * saveBook transaction with the per-chapter asset attribution. The
 * optional tags ride the same transaction on the BOOK record (D12-04 —
 * book tags, never per-chapter; issue #75, decision #71).
 *
 * Issue #113 — the outcome carries the saved-result display payload derived
 * from the SAME envelope that just saved: the book title, the D12-11 skip
 * count, and the first AVAILABLE chapter id (declared-TOC order first —
 * BookRow's title-link resolution; the fallback covers a declared id with
 * no live row). The envelope refuses zero-chapter books upstream (D12-11
 * epub-empty), so a defined id is the expected shape; the optional field
 * keeps the nothing-to-open edge honest instead of a dead button.
 */
async function addEpubBook(file: File, tags: readonly string[]): Promise<AddToLibraryOutcome> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await ingestEpub(bytesToBase64(bytes), file.name);

  if (await hasBook(result.book.id)) {
    return { outcome: "refused", reason: "already-in-library", existingBookId: result.book.id };
  }

  await saveBook(
    withTags(result.book, tags),
    result.articles,
    bookAssetsForChapters(result.articles, result.assets),
    result.cover,
  );
  const liveIds = new Set(result.articles.map((article) => article.id));
  return {
    outcome: "saved-book",
    bookId: result.book.id,
    title: effectiveBookTitle(result.book),
    skippedChapterCount: result.skippedCount,
    firstChapterArticleId:
      result.book.chapterArticleIds.find((id) => liveIds.has(id)) ?? result.articles[0]?.id,
  };
}

// ── Contents review (issue #208) ───────────────────────────────────────────

/**
 * PreparedFile — a PDF or EPUB read and checked against the library, ready
 * for Contents review. Nothing is saved yet.
 */
export interface PreparedFile {
  readonly doc: ReviewDocument;
  readonly assets: ValidatedAsset[];
  /** EPUB: the cover it declares. */
  readonly cover?: ValidatedAsset;
  /** PDF: the file's bytes, kept to draw a book's cover from its first page. */
  readonly bytes?: Uint8Array;
  /** EPUB: the chapters it could not read (the D12-11 disclosure count). */
  readonly skippedCount?: number;
}

export type PrepareOutcome =
  | { outcome: "prepared"; prepared: PreparedFile }
  | Extract<AddToLibraryOutcome, { outcome: "refused" | "failed" }>;

/**
 * prepareFile — read a PDF (as an article or a book) or an EPUB for
 * Contents review, refusing a duplicate before the reader spends any time
 * on it (D7-07: the same content-derived ids the save checks again).
 * Never throws for policy reasons.
 */
export async function prepareFile(file: File, asBook: boolean): Promise<PrepareOutcome> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.epub$/i.test(file.name)) {
      const result = await ingestEpub(bytesToBase64(bytes), file.name);
      if (await hasBook(result.book.id)) {
        return { outcome: "refused", reason: "already-in-library", existingBookId: result.book.id };
      }
      return {
        outcome: "prepared",
        prepared: {
          doc: { kind: "epub", book: result.book, articles: result.articles },
          assets: result.assets,
          ...(result.cover !== undefined ? { cover: result.cover } : {}),
          skippedCount: result.skippedCount,
        },
      };
    }
    const result = await ingestPdf(bytesToBase64(bytes), file.name);
    if (asBook) {
      const bookId = pdfBookId(result.article.id);
      if (await hasBook(bookId)) {
        return { outcome: "refused", reason: "already-in-library", existingBookId: bookId };
      }
    } else if (await dexieLibrarySource.has(result.article.id)) {
      return {
        outcome: "refused",
        reason: "already-in-library",
        existingArticleId: result.article.id,
      };
    }
    return {
      outcome: "prepared",
      prepared: {
        doc: {
          kind: "pdf",
          article: result.article,
          ...(result.pdf !== undefined ? { evidence: result.pdf } : {}),
          asBook,
        },
        assets: result.assets,
        bytes,
      },
    };
  } catch (e) {
    return outcomeOfThrow(e);
  }
}

/**
 * savePrepared — save a prepared file with the reader's Contents edits:
 * the article or book buildReviewSave describes, the corrections its
 * heading edits became in the same transaction, and (a PDF book) the
 * first page drawn as its cover — or no cover, so the shelf shows a
 * typeset one, when the page can't be drawn here.
 */
async function savePrepared(
  prepared: PreparedFile,
  edits: ReviewEdits,
  tags: readonly string[],
  printedPages = false,
): Promise<AddToLibraryOutcome> {
  const { doc } = prepared;
  const save = buildReviewSave(doc, edits, {
    createdAt: new Date().toISOString(),
    newId: () => globalThis.crypto.randomUUID(),
  });
  // Issue #234 — Printed pages apply to a PDF only (an EPUB has no pages to
  // show), and need the bytes the file was read from.
  const keepPdf = printedPages && doc.kind === "pdf" && prepared.bytes !== undefined;
  if (save.kind === "article") {
    if (keepPdf) {
      const kept = await printedPagesSave(save.article, prepared.bytes!);
      return saveArticle(
        { article: kept.article, assets: prepared.assets },
        tags,
        save.corrections,
        kept.row,
      );
    }
    return saveArticle({ article: save.article, assets: prepared.assets }, tags, save.corrections);
  }
  if (await hasBook(save.book.id)) {
    return { outcome: "refused", reason: "already-in-library", existingBookId: save.book.id };
  }
  // A PDF book always has a chapter (Contents review keeps one); an EPUB's
  // chapters are what its envelope admitted, saved as before.
  if (doc.kind === "pdf" && save.articles.length === 0) {
    return { outcome: "refused", reason: "server-error" };
  }
  let cover = prepared.cover;
  let book = save.book;
  let chapters = save.articles;
  let keptFile: KeptFileRecordRow | undefined;
  if (doc.kind === "pdf" && prepared.bytes !== undefined) {
    cover = (await renderPdfCover(prepared.bytes)) ?? undefined;
    if (cover !== undefined) book = { ...book, coverAssetId: cover.assetId };
  }
  if (keepPdf) {
    // One kept file for the whole book; every chapter opens in Printed
    // pages, each showing the pages its text spans.
    const fingerprint = book.originalFileHash;
    if ((await pdfFingerprint(prepared.bytes!)) !== fingerprint) {
      return { outcome: "refused", reason: "server-error" };
    }
    book = { ...book, printedPages: true };
    chapters = chapters.map((chapter) => ({ ...chapter, lastView: "printed-pages" as const }));
    keptFile = keptFileRow(book.id, fingerprint, prepared.bytes!);
  }
  await saveBook(
    withTags(book, tags),
    chapters,
    bookAssetsForChapters(chapters, prepared.assets),
    cover,
    save.corrections,
    keptFile,
  );
  const liveIds = new Set(chapters.map((article) => article.id));
  return {
    outcome: "saved-book",
    bookId: book.id,
    title: effectiveBookTitle(book),
    skippedChapterCount: prepared.skippedCount ?? save.skippedCount,
    firstChapterArticleId: book.chapterArticleIds.find((id) => liveIds.has(id)) ?? chapters[0]?.id,
  };
}
