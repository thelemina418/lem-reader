// Reprocessing (#63, spec #66; CONTEXT.md "Reprocessing"): run an existing
// article through ingestion again, preview what would change, and apply only
// on the reader's explicit confirmation. Never automatic. Follows the PDF
// repair precedent (pdfRepairStore): preview performs NO writes; apply is one
// transaction that refuses a preview made against an older library state.
//
// The operation is split so other candidate sources plug in at one seam:
//   - previewReprocess(articleId, candidate) — the core. Takes an ingest
//     result from ANY source (URL re-fetch here; the re-chosen original file
//     in #64, which passes `requireSameSource`), adopts it as the next
//     revision of the saved article, and computes the consequences.
//   - previewUrlReprocess(articleId) — the URL source: re-fetches the stored
//     address through the existing guarded ingest endpoint.
//   - applyReprocess(preview) — writes the new revision.
// Embed cards (#52, spec #81 / #90) needed no stage of their own: the
// candidate already comes from current ingestion, so the proposed version
// holds its cards and their thumbnails (as assets) and the preview shows
// what apply will write. The one addition is the preview's explicit card
// list (`cards`): a card that captured nothing has no reading text, so the
// passage diff cannot show it.
//
// Corrections (spec #68 / #78, ADR 0014): the reader's corrections are
// re-applied to the proposed original at that seam (planRevision), by
// finding their text through the one engine. Every consequence — changed
// passages, highlight outcomes, the reading position, chapter consequences —
// is derived between what the reader sees now (the corrected current
// version) and what they will see (the corrected proposed version). The
// corrections list itself is never rewritten: corrections that no longer fit
// are listed in the preview and stay in the list as not applied (the engine
// derives the outcome over the stored original). Book reprocessing does this
// per chapter article.
//
// Carry-over rules on apply (spec #66 "Reprocessing"):
//   - The article keeps its id; revision increments (D-06 monotonic).
//   - Reader-owned row fields (tags, display overrides, addedAt) are kept.
//   - Highlights are never rewritten: they re-match against the new revision
//     by their stored quote (D5-01/D5-02), exactly as the preview reports; a
//     highlight inside a block a correction still hides is reported hidden.
//   - Article notes, reading sessions and whole-article completion/collection
//     targets are keyed by article id and carry over untouched.
//   - Reading position is re-anchored by quote to the new revision; a finished
//     position stays finished. A position that cannot be matched is disclosed
//     and left on its old revision (the article opens at the start).
//   - Chapter-targeted completions and collection entries whose chapter no
//     longer corresponds are disclosed and need explicit acceptance.
//   - Image assets (embed card thumbnails included) are replaced together
//     with the article.
import { resolveQuoteSelectorExact } from "../annotations/resolution";
import {
  ArticleSchema,
  BookSchema,
  type ArticleSource,
  type Block,
  type Book,
  type CanonicalArticle,
  type ChapterChoice,
  type CollectionEntryTarget,
  type Correction,
  type BookmarkRecord,
  type HighlightRecord,
  type LocationRecord,
  HighlightRecordSchema,
} from "../content/schema";
import {
  BLOCK_SEPARATOR,
  normalizeText,
  resolveQuoteSelector,
  type TextPositionSelector,
} from "../content/normalizeText";
import {
  embedCardGroupName,
  embedCardKey,
  forEachEmbedCard,
  type EmbedCard,
} from "../content/embedCard";
import { deriveWorkStructure, structureSourceOf } from "../content/structure";
import { applyCorrections, isHiddenByCorrections } from "../content/corrections/engine";
import { carryOffset, forwardQuote, isFinishedPosition } from "../content/corrections/positions";
import { reapplyCorrections, type NotAppliedCorrection } from "../content/corrections/reapply";
import {
  ingestEpub,
  ingestHtml,
  ingestMarkdown,
  ingestPdf,
  ingestUrl,
  IngestionError,
  type EpubIngestionSuccess,
  type IngestionSuccess,
  type ValidatedAsset,
} from "../ingestion/IngestionClient";
import { bytesToBase64, pdfTooLargeDetail } from "../ingestion/ingestCopy";
import { EPUB_MAX_BYTES, PDF_MAX_BYTES, type PdfEvidence } from "../ingestion/types";
import { carryEpubChoice, carryPdfChoice } from "../ingestion/contents/chapterChoiceCarry";
import { renderPdfCover } from "../ingestion/pdfClient";
import { bookAssetsForChapters } from "../ingestion/addToLibrary";
import type { BookAsset } from "./booksStore";
import { db, type AssetRecordRow } from "./db";
import {
  chapterConsequences,
  writeChapterConsequences,
  type ChapterConsequence,
} from "./chapterConsequences";
import { isSameText, textStamp, type TextStamp } from "../content/sameText";
import { resolveStoredHighlight } from "../annotations/storedHighlight";
import { loadBookmarks } from "./bookmarksStore";
import { loadCorrections } from "./correctionsStore";
import {
  ACCEPTANCE_REQUIRED,
  everyRevision,
  latestLocation,
  readerRowsSnapshot,
  STALE_PREVIEW,
} from "./readerRows";

/** A calm, reader-facing refusal. Nothing was changed when one is thrown. */
export class ReprocessRefusal extends Error {}

export type PassageChange = { kind: "removed" | "added"; text: string };

/** An embed card the new version adds or loses (spec #81 / #90), named as
 * the reader would see it ("X post by Ada Okafor", "Vimeo video, not
 * captured"). Listed explicitly because a card that captured nothing has no
 * reading text and so never appears among the changed passages. */
export type CardChange = { kind: "removed" | "added"; label: string };

/** "hidden": inside a block one of the reader's corrections still hides —
 * not shown while the block is hidden, matches again on unhide (spec #68). */
export type HighlightOutcome = "confident" | "ambiguous" | "orphan" | "hidden";

export interface HighlightConsequence {
  highlightId: string;
  /** The highlighted text as stored (the reader's own words for it). */
  exact: string;
  outcome: HighlightOutcome;
}

export type PositionConsequence =
  { kind: "none" } | { kind: "kept"; offset: number } | { kind: "unmatched" };

/** The reader's corrections re-applied to the proposed original (#78). */
export interface CorrectionsCarry {
  /** Corrections that apply to the proposed version. */
  reapplied: readonly Correction[];
  /** Corrections that apply today and would no longer fit; they stay in the
   * corrections list as not applied. */
  notApplied: readonly NotAppliedCorrection[];
}

/** What reprocessing one article would do, before any snapshot is taken:
 * the per-article unit a single-article preview and each kept chapter of a
 * book preview share. */
export interface ReprocessPlan {
  articleId: string;
  proposed: CanonicalArticle;
  assets: ValidatedAsset[];
  /** The source fingerprint differs from the one stored when it was added. */
  sourceChanged: boolean;
  changes: PassageChange[];
  cards: CardChange[];
  highlights: HighlightConsequence[];
  position: PositionConsequence;
  consequences: ChapterConsequence[];
  corrections: CorrectionsCarry;
  /** The text stamp of what the reader will see (the corrected proposed
   * version): the re-anchored position is saved against it. */
  substrate: TextStamp;
}

export interface ReprocessPreview extends ReprocessPlan {
  /** Snapshot identity of everything apply depends on: never apply a preview
   * against a newer library state. */
  snapshot: string;
}

export interface PreviewOptions {
  /** Uploaded sources (#64): the candidate must come from the same source
   * bytes as the saved article, or the preview is refused. */
  requireSameSource?: { refusal: string };
}

/** Reader-owned row fields that are never ingestion's to decide. */
const READER_OWNED = [
  "tags",
  "readerTitle",
  "readerAuthor",
  "readerPublishedAt",
  "readerSourceUrl",
  "addedAt",
  // Issue #234 (ADR 0027) — Printed pages on, and the view last read in.
  "printedPages",
  "lastView",
] as const;

/** Issue #220 — a book's reader-owned display overrides, present keys only
 * (an absent override stays absent: no `undefined` key is introduced). The
 * reader's chosen cover is one of them: its asset row is kept by
 * applyBookReprocess. */
function readerBookOverrides(
  book: Book,
): Partial<
  Pick<Book, "readerTitle" | "readerAuthor" | "readerPublishedAt" | "readerCoverAssetId">
> {
  return {
    ...(book.readerTitle !== undefined ? { readerTitle: book.readerTitle } : {}),
    ...(book.readerAuthor !== undefined ? { readerAuthor: book.readerAuthor } : {}),
    ...(book.readerPublishedAt !== undefined ? { readerPublishedAt: book.readerPublishedAt } : {}),
    ...(book.readerCoverAssetId !== undefined
      ? { readerCoverAssetId: book.readerCoverAssetId }
      : {}),
  };
}

/** Bounded copy for the preview list; the article itself is never truncated. */
const PASSAGE_PREVIEW_LIMIT = 280;

async function loadSaved(articleId: string): Promise<CanonicalArticle> {
  const row = await db.articles.get(articleId);
  const parsed = ArticleSchema.safeParse(row);
  if (!parsed.success)
    throw new ReprocessRefusal("This article is no longer in your library; nothing was changed.");
  return parsed.data;
}

function adoptCandidate(saved: CanonicalArticle, fresh: CanonicalArticle): CanonicalArticle {
  const keep: Partial<CanonicalArticle> = {};
  for (const key of READER_OWNED) {
    if (saved[key] !== undefined) Object.assign(keep, { [key]: saved[key] });
  }
  const aliases = [
    ...(saved.provenance.sourceAliases ?? []),
    ...(fresh.provenance.sourceAliases ?? []),
    ...(saved.provenance.sourceUrl !== undefined &&
    saved.provenance.sourceUrl !== fresh.provenance.sourceUrl
      ? [saved.provenance.sourceUrl]
      : []),
  ].filter((url, n, all) => all.indexOf(url) === n && url !== fresh.provenance.sourceUrl);
  const proposed = ArticleSchema.parse({
    ...fresh,
    ...keep,
    id: saved.id,
    revision: saved.revision + 1,
    provenance: {
      ...fresh.provenance,
      ...(aliases.length > 0 ? { sourceAliases: aliases } : { sourceAliases: undefined }),
    },
    structure: undefined,
  });
  proposed.structure = deriveWorkStructure(structureSourceOf(proposed));
  return proposed;
}

/** Passage-level diff of the two normalized texts (longest common
 * subsequence over passages, after trimming the shared ends). */
export function passageChanges(before: string[], after: string[]): PassageChange[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const bound = (text: string): string =>
    text.length > PASSAGE_PREVIEW_LIMIT ? `${text.slice(0, PASSAGE_PREVIEW_LIMIT)}…` : text;
  const out: PassageChange[] = [];
  const push = (kind: PassageChange["kind"], text: string) => {
    if (text.trim() !== "") out.push({ kind, text: bound(text) });
  };
  // Very large rewrites skip the quadratic table: everything in the changed
  // middle is honestly reported as removed then added.
  if (a.length * b.length > 4_000_000) {
    for (const text of a) push("removed", text);
    for (const text of b) push("added", text);
    return out;
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) push("removed", a[i++]!);
    else push("added", b[j++]!);
  }
  while (i < a.length) push("removed", a[i++]!);
  while (j < b.length) push("added", b[j++]!);
  return out;
}

function cardsOf(blocks: readonly Block[]): EmbedCard[] {
  const out: EmbedCard[] = [];
  forEachEmbedCard(blocks, (card) => out.push(card));
  return out;
}

const cardLabel = (card: EmbedCard): string =>
  card.capture === "not-captured"
    ? `${embedCardGroupName(card)}, not captured`
    : embedCardGroupName(card);

/** The cards `after` adds and `before` loses, matched by provider and
 * address (a card whose capture improved is the same card). Cards a
 * correction hides are absent from both shown versions, so a hidden card
 * that stays hidden is not listed. */
export function cardChanges(before: CanonicalArticle, after: CanonicalArticle): CardChange[] {
  const key = embedCardKey;
  const unmatched = cardsOf(before.blocks);
  const out: CardChange[] = [];
  for (const card of cardsOf(after.blocks)) {
    const at = unmatched.findIndex((old) => key(old) === key(card));
    if (at === -1) out.push({ kind: "added", label: cardLabel(card) });
    else unmatched.splice(at, 1);
  }
  for (const card of unmatched) out.push({ kind: "removed", label: cardLabel(card) });
  return out;
}

/** Re-anchor a reading position by the text that follows it: from what
 * the reader sees now (or the uncorrected original it was saved against)
 * into what they will see. Finished stays finished (carried to the
 * proposed version's main-text end, never the end of its notes; the legacy
 * notes-end pin is a finish), and the very start stays the start. */
function carryPosition(
  saved: CanonicalArticle,
  shownBefore: CanonicalArticle,
  shownAfter: CanonicalArticle,
  location: LocationRecord | undefined,
): PositionConsequence {
  if (!location) return { kind: "none" };
  const from = isSameText(location, shownBefore)
    ? shownBefore
    : isSameText(location, saved)
      ? saved
      : null;
  if (from === null) return { kind: "unmatched" };
  const offset = carryOffset(from, shownAfter, location.graphemeOffset);
  return offset === null ? { kind: "unmatched" } : { kind: "kept", offset };
}

const structureOf = (article: CanonicalArticle) =>
  article.structure ?? deriveWorkStructure(structureSourceOf(article));

/**
 * previewReprocess — the core. No writes. Adopts `candidate` (a fresh ingest
 * result from any source) as the next revision of the saved article and
 * reports every consequence apply would have.
 */
export async function previewReprocess(
  articleId: string,
  candidate: IngestionSuccess,
  options: PreviewOptions = {},
): Promise<ReprocessPreview> {
  const snapshot = await readerRowsSnapshot(articleId);
  const saved = await loadSaved(articleId);
  const fresh = ArticleSchema.parse(candidate.article);
  const sourceChanged = saved.provenance.originalHtmlHash !== fresh.provenance.originalHtmlHash;
  if (options.requireSameSource && sourceChanged)
    throw new ReprocessRefusal(options.requireSameSource.refusal);
  const { plan } = await planRevision(
    saved,
    adoptCandidate(saved, fresh),
    candidate.assets,
    sourceChanged,
    await loadCorrections(articleId),
  );
  return { snapshot, ...plan };
}

/** No writes. Every consequence of replacing `saved` with `proposed`, with
 * the reader's corrections re-applied to `proposed` first (#78): every
 * consequence is between the corrected current and corrected proposed
 * versions — what the reader reads. Uncorrected, both are the originals.
 * Also returns both shown versions, which a book preview matches other
 * chapters' highlights against (#237). */
async function planRevision(
  saved: CanonicalArticle,
  proposed: CanonicalArticle,
  assets: ValidatedAsset[],
  sourceChanged: boolean,
  corrections: readonly Correction[],
): Promise<{ plan: ReprocessPlan; shownBefore: CanonicalArticle; shownAfter: CanonicalArticle }> {
  const articleId = saved.id;
  const carry = reapplyCorrections(saved, proposed, corrections);
  const shownBefore = carry.before.article;
  const shownAfter = carry.after.article;
  const highlights: HighlightConsequence[] = [];
  for (const row of await everyRevision(db.highlights, articleId).toArray()) {
    const parsed = HighlightRecordSchema.safeParse(row);
    if (!parsed.success) continue;
    const resolved = parsed.data.skips
      ? resolveQuoteSelectorExact(shownAfter, parsed.data.quote)
      : resolveQuoteSelector(shownAfter, parsed.data.quote, parsed.data.position);
    highlights.push({
      highlightId: parsed.data.id,
      exact: parsed.data.quote.exact,
      outcome:
        typeof resolved !== "string"
          ? "confident"
          : isHiddenByCorrections(carry.after, parsed.data.quote)
            ? "hidden"
            : resolved,
    });
  }

  const plan: ReprocessPlan = {
    articleId,
    proposed,
    assets,
    sourceChanged,
    changes: passageChanges(
      normalizeText(shownBefore).split(BLOCK_SEPARATOR),
      normalizeText(shownAfter).split(BLOCK_SEPARATOR),
    ),
    cards: cardChanges(shownBefore, shownAfter),
    highlights,
    position: carryPosition(saved, shownBefore, shownAfter, await latestLocation(articleId)),
    consequences: await chapterConsequences(
      articleId,
      structureOf(shownBefore),
      structureOf(shownAfter),
    ),
    corrections: { reapplied: carry.reapplied, notApplied: carry.notApplied },
    substrate: textStamp(shownAfter),
  };
  return { plan, shownBefore, shownAfter };
}

/**
 * previewUrlReprocess — the URL source. Re-fetches the saved address through
 * the existing guarded ingest endpoint (SSRF/size/redirect caps unchanged).
 * An unreachable or refused source rejects with the IngestionError; the
 * article is untouched because nothing has been written.
 */
export async function previewUrlReprocess(
  articleId: string,
  fetchSource: (url: string) => Promise<IngestionSuccess> = ingestUrl,
): Promise<ReprocessPreview> {
  const saved = await loadSaved(articleId);
  const url = saved.provenance.sourceUrl;
  if (saved.ingestionMeta?.source !== "url" || url === undefined)
    throw new ReprocessRefusal(
      "This article was not added from a web address, so it cannot be fetched again.",
    );
  return previewReprocess(articleId, await fetchSource(url));
}

/** Uploaded article sources (#64): Keepbook keeps no original file for
 * these (it keeps a PDF only while Printed pages are on — ADR 0027), so
 * the reader chooses the original again. An HTML file upload is stored as
 * "paste" (the client posts its text through the paste channel, origin
 * "paste" too), so it cannot be told apart from typed paste: paste articles
 * take the same path and the fingerprint check decides. PDF is not here
 * (spec #66: "PDF ingestion is unchanged" — PDF articles have their own
 * repair flow). */
export const UPLOAD_SOURCES = ["markdown", "html-upload", "paste"] as const;
export type UploadSource = (typeof UPLOAD_SOURCES)[number];

export const isUploadSource = (source: ArticleSource | undefined): source is UploadSource =>
  (UPLOAD_SOURCES as readonly string[]).includes(source ?? "");

/** The copy for a re-chosen file whose fingerprint does not match. */
export const NOT_THE_ORIGINAL =
  "This is not the original file for this article: its fingerprint does not match the one saved when you added it. Nothing was changed.";

/** Process a re-chosen original with the SAME ingestion channel the article
 * was added through (the add dialog's dispatch, keyed by the saved source
 * rather than the new file's name). */
export async function ingestOriginalFile(
  file: File,
  source: UploadSource,
): Promise<IngestionSuccess> {
  if (file.size > 5 * 1024 * 1024) throw new IngestionError("response-too-large");
  if (source === "markdown") return ingestMarkdown(await file.text(), file.name);
  return ingestHtml(await file.text());
}

/**
 * previewUploadReprocess — the upload source (#64). The re-chosen file must
 * come from the same bytes as the saved article (its stored source
 * fingerprint), or the preview is refused calmly with nothing written.
 */
export async function previewUploadReprocess(
  articleId: string,
  file: File,
  ingestFile: (file: File, source: UploadSource) => Promise<IngestionSuccess> = ingestOriginalFile,
): Promise<ReprocessPreview> {
  const saved = await loadSaved(articleId);
  const source = saved.ingestionMeta?.source;
  if (!isUploadSource(source))
    throw new ReprocessRefusal(
      "This article was not added from a file, so there is no original file to choose.",
    );
  return previewReprocess(articleId, await ingestFile(file, source), {
    requireSameSource: { refusal: NOT_THE_ORIGINAL },
  });
}

function assetRowsOf(
  assets: readonly (ValidatedAsset & { articleId?: string })[],
  articleId: string,
  createdAt: string,
): AssetRecordRow[] {
  return assets.map((asset) => ({
    articleId: asset.articleId ?? articleId,
    assetId: asset.assetId,
    contentType: asset.contentType,
    byteLength: asset.byteLength,
    data: new Blob([new Uint8Array(asset.bytes)], { type: asset.contentType }),
    createdAt,
  }));
}

/** Inside a transaction: write one planned revision, its re-anchored
 * position and its replacement assets. `row` adds stored-only fields (the
 * denormalized chapter `bookId` index). */
async function writeRevision(
  plan: Pick<ReprocessPlan, "articleId" | "proposed" | "position" | "substrate">,
  assetRows: readonly AssetRecordRow[],
  createdAt: string,
  row: Record<string, unknown> = {},
): Promise<void> {
  const { articleId, proposed } = plan;
  if (plan.position.kind === "kept") {
    const latest = await latestLocation(articleId);
    await everyRevision(db.location, articleId).delete();
    // The savedAt stays the reader's own: reprocessing is not reading. The
    // position is saved against what the reader will see (the corrected
    // proposed version, #78), so it is trusted directly when they open it.
    await db.location.put({
      schemaVersion: 1,
      articleId,
      ...plan.substrate,
      graphemeOffset: plan.position.offset,
      savedAt: latest?.savedAt ?? createdAt,
    });
  }
  await db.assets.where("articleId").equals(articleId).delete();
  await db.articles.put({ ...proposed, ...row });
  for (const asset of assetRows) await db.assets.put(asset);
}

/** Apply a preview as one transaction. Refuses a preview made against an
 * older library state, and chapter consequences that were not accepted. */
export async function applyReprocess(
  preview: ReprocessPreview,
  options: { acceptConsequences?: boolean } = {},
): Promise<void> {
  const createdAt = new Date().toISOString();
  const assetRows = assetRowsOf(preview.assets, preview.articleId, createdAt);
  await db.transaction(
    "rw",
    [
      db.articles,
      db.assets,
      db.highlights,
      db.location,
      db.completions,
      db.collections,
      db.collectionActiveEntries,
      db.corrections,
    ],
    async () => {
      if ((await readerRowsSnapshot(preview.articleId)) !== preview.snapshot)
        throw new ReprocessRefusal(STALE_PREVIEW);
      if (preview.consequences.length > 0 && options.acceptConsequences !== true)
        throw new ReprocessRefusal(ACCEPTANCE_REQUIRED);
      await writeChapterConsequences(preview.consequences, createdAt);
      await writeRevision(preview, assetRows, createdAt);
    },
  );
}

// ── EPUB books (#64, spec #66 story 59) ─────────────────────────────────────
// A book reprocesses as a whole book: the reader re-chooses the original
// EPUB, whose file fingerprint must match the saved book's. Chapters are
// matched to the saved chapters by their own source fingerprint (the
// chapter's source document hash), never by position: a chapter that is
// admitted, skipped or reordered differently by current ingestion cannot
// take over another chapter's identity, highlights or progress.
//   - A matched chapter keeps its article id and becomes its next revision,
//     with the same carry-over rules as a single article.
//   - A newly admitted chapter is added under an id no saved chapter ever
//     used (its fresh positional id may name a different saved chapter).
//   - A saved chapter with no match leaves the book. That deletes it with
//     its highlights, notes and position, so it is a disclosed consequence
//     that needs explicit acceptance, together with every completion and
//     collection entry that targets it.
//   - Issue #237 (ADR 0027) — a chapter merged into another (Change chapters) keeps
//     what the receiving chapter can find: each highlight that exactly one
//     chapter sharing its text resolves confidently moves there (notes
//     follow by highlight id), and so does the newest reading position
//     (when newer than the receiving chapter's own). The
//     same holds for a kept chapter's orphans when its tail now starts a
//     chapter of its own (a split). The rest stays a listed consequence.
//     Completions and collection entries do not transfer: the chapter it
//     joined is a different chapter.

export const NOT_THE_ORIGINAL_BOOK =
  "This is not the original file for this book: its fingerprint does not match the one saved when you added it. Nothing was changed.";

export type BookConsequence =
  ChapterConsequence | { kind: "chapter-removed"; articleId: string; label: string };

/** Issue #237 — a highlight that moves to the chapter now holding its text:
 * a chapter merged into another (or a split chapter's part) keeps its
 * highlights where their words went. Notes follow (keyed by highlight). */
export interface HighlightMove {
  highlightId: string;
  /** The highlighted text as stored. */
  exact: string;
  /** Chapter titles, for the preview: where it was and where it goes. */
  from: string;
  to: string;
  /** The receiving chapter, and where the highlight lands in what the
   * reader will see there (stamped with that text). */
  articleId: string;
  position: TextPositionSelector;
  stamp: TextStamp;
}

/** A bookmark that moves with its words, as a highlight does. */
export interface BookmarkMove {
  bookmarkId: string;
  articleId: string;
  position: TextPositionSelector;
  stamp: TextStamp;
}

/** Issue #237 — a reading position that moves with its text into another
 * chapter, replacing that chapter's own only because it is newer. */
export interface PositionMove {
  from: string;
  to: string;
  fromArticleId: string;
  articleId: string;
  offset: number;
  /** The reader's own time for it: reprocessing is not reading. */
  savedAt: string;
  substrate: TextStamp;
}

export interface BookChapterSummary {
  articleId: string;
  title: string;
}

export interface BookReprocessPreview {
  bookId: string;
  snapshot: string;
  proposedBook: Book;
  /** Matched chapters, in the new book order. */
  kept: ReprocessPlan[];
  added: (BookChapterSummary & { article: CanonicalArticle })[];
  removed: (BookChapterSummary & { highlightCount: number })[];
  chaptersBefore: string[];
  chaptersAfter: string[];
  changes: (PassageChange & { chapter: string })[];
  /** Cards each kept chapter adds or loses, and every card in a newly
   * admitted chapter (spec #81 / #90), in the new book order. */
  cards: (CardChange & { chapter: string })[];
  highlights: (HighlightConsequence & { chapter: string })[];
  /** Highlights that move into the chapter now holding their text (#237). */
  highlightsMoved: HighlightMove[];
  /** Bookmarks that move into the chapter now holding their words. */
  bookmarksMoved: BookmarkMove[];
  /** Reading positions that move into the chapter now holding their text
   * (#237). */
  positionsMoved: PositionMove[];
  /** Titles of kept chapters whose reading position cannot be matched. */
  positionsUnmatched: string[];
  consequences: BookConsequence[];
  assets: BookAsset[];
  /** Issue #207 — the reprocessed book's declared cover (an asset of the
   * book), when the original file declares one: reprocessing an older book
   * with its original EPUB is how it gains its cover. */
  cover?: ValidatedAsset;
  /** Kept chapters' corrections re-applied (#78): how many still fit, and
   * the ones that no longer do, by chapter. */
  correctionsReapplied: number;
  correctionsNotApplied: (NotAppliedCorrection & { chapter: string })[];
}

const boundTitle = (title: string): string =>
  `“${title.length > 120 ? `${title.slice(0, 120)}…` : title}”`;

/** A chapter as the reader will see it after the reprocess (#237). */
interface ShownChapter {
  articleId: string;
  title: string;
  shown: CanonicalArticle;
  passages: ReadonlySet<string>;
}

const passagesOf = (article: CanonicalArticle): Set<string> =>
  new Set(
    normalizeText(article)
      .split(BLOCK_SEPARATOR)
      .filter((text) => text.trim() !== ""),
  );

/** Issue #237 — the one chapter, other than the highlight's own, that now
 * holds its text: among the chapters sharing a passage with the text the
 * highlight was made on (`fromPassages`), exactly one must find it
 * confidently (the rule planRevision uses; `exactOnly` for a highlight with
 * skipped sections). Found in
 * none or in several, it does not move. */
interface ReceivingChapter {
  chapter: ShownChapter;
  /** Where the text is found in what the reader will see there. */
  position: TextPositionSelector;
}

function receivingChapter(
  fromId: string,
  fromPassages: ReadonlySet<string>,
  chapters: readonly ShownChapter[],
  quote: HighlightRecord["quote"],
  exactOnly = false,
): ReceivingChapter | null {
  if (quote.exact === "") return null;
  let found: ReceivingChapter | null = null;
  for (const chapter of chapters) {
    if (chapter.articleId === fromId) continue;
    if (![...chapter.passages].some((text) => fromPassages.has(text))) continue;
    const resolved = exactOnly
      ? resolveQuoteSelectorExact(chapter.shown, quote)
      : resolveQuoteSelector(chapter.shown, quote);
    if (typeof resolved === "string") continue;
    if (found !== null) return null;
    found = { chapter, position: resolved };
  }
  return found;
}

const listed = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const targetsArticle = (target: CollectionEntryTarget, articleId: string): boolean =>
  target.kind !== "book" && target.articleId === articleId;

async function loadBook(bookId: string): Promise<Book> {
  const parsed = BookSchema.safeParse(await db.books.get(bookId));
  if (!parsed.success)
    throw new ReprocessRefusal("This book is no longer in your library; nothing was changed.");
  return parsed.data;
}

/** Declared TOC ∪ live bookId carriers (the removeBook live-truth rule). */
async function bookChapterIds(book: Book): Promise<string[]> {
  const ids = [...book.chapterArticleIds];
  for (const key of await db.articles.where("bookId").equals(book.id).primaryKeys())
    if (!ids.includes(String(key))) ids.push(String(key));
  return ids;
}

/** Everything a book apply reads, serialized in a stable order. */
async function bookSnapshotOf(bookId: string): Promise<string> {
  const row = await db.books.get(bookId);
  const chapterIds = row ? await bookChapterIds(BookSchema.parse(row)) : [];
  const chapters = [];
  for (const id of chapterIds) {
    chapters.push({
      id,
      row: await db.articles.get(id),
      highlights: await everyRevision(db.highlights, id).toArray(),
      locations: await everyRevision(db.location, id).toArray(),
      notes: await db.articleNotes.where("articleId").equals(id).toArray(),
      bookmarks: await loadBookmarks(id),
      corrections: await db.corrections.get(id),
    });
  }
  return JSON.stringify({
    row,
    chapters,
    completions: await db.completions.toArray(),
    collections: await db.collections.toArray(),
  });
}

/** A book read again from its original file: the shape both the EPUB
 * channel and a PDF book's division produce. */
export type BookCandidate = Pick<EpubIngestionSuccess, "book" | "articles" | "assets" | "cover">;

/** Process a re-chosen original EPUB through the same book channel the add
 * dialog uses. */
export async function ingestOriginalBook(file: File): Promise<EpubIngestionSuccess> {
  if (file.size > EPUB_MAX_BYTES) throw new IngestionError("epub-too-large");
  return ingestEpub(bytesToBase64(new Uint8Array(await file.arrayBuffer())), file.name);
}

/** A PDF book's original file, read again (once) and not yet divided. */
export interface OriginalPdf {
  readonly article: CanonicalArticle;
  readonly evidence?: PdfEvidence;
  readonly assets: BookCandidate["assets"];
  readonly bytes: Uint8Array;
}

/** Read a PDF book's original file again through the ingest pipeline. */
export async function readOriginalPdf(file: File): Promise<OriginalPdf> {
  if (file.size > PDF_MAX_BYTES) {
    throw new IngestionError("pdf-too-large", undefined, {
      detail: pdfTooLargeDetail(file.size),
    });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await ingestPdf(bytesToBase64(bytes), file.name);
  return {
    article: result.article,
    ...(result.pdf !== undefined ? { evidence: result.pdf } : {}),
    assets: result.assets,
    bytes,
  };
}

/** A re-read PDF divided into a book by `choice` (none: today's defaults),
 * its first page drawn again as the cover. */
export async function pdfBookCandidate(
  original: OriginalPdf,
  choice: ChapterChoice | undefined,
): Promise<BookCandidate> {
  const split = carryPdfChoice({
    article: original.article,
    ...(original.evidence !== undefined ? { evidence: original.evidence } : {}),
    ...(choice !== undefined ? { choice } : {}),
  });
  const cover = (await renderPdfCover(original.bytes)) ?? undefined;
  return {
    book: cover !== undefined ? { ...split.book, coverAssetId: cover.assetId } : split.book,
    articles: split.articles,
    assets: original.assets,
    cover,
  };
}

/**
 * Issue #208 (ADR 0023) — read a book's original file again the way it was
 * added, carrying the reader's chapter choice over: a PDF book is the PDF
 * re-read and divided where the saved choice says (its first page drawn
 * again as the cover); an EPUB keeps its left-out and renamed chapters.
 */
export async function ingestOriginalBookFor(file: File, saved: Book): Promise<BookCandidate> {
  if (saved.source === "pdf-upload")
    return pdfBookCandidate(await readOriginalPdf(file), saved.chapterChoice);
  const result = await ingestOriginalBook(file);
  const carried = carryEpubChoice(result.book, result.articles, saved.chapterChoice);
  return { ...result, book: carried.book, articles: carried.articles };
}

/**
 * previewBookReprocess — no writes. Re-ingests the re-chosen original EPUB
 * and reports the whole book's consequences: chapters before and after,
 * added and removed chapters, changed passages, every highlight's re-match
 * outcome and every chapter consequence.
 */
export async function previewBookReprocess(
  bookId: string,
  file: File,
  ingestBook: (file: File, saved: Book) => Promise<BookCandidate> = ingestOriginalBookFor,
): Promise<BookReprocessPreview> {
  const candidate = await ingestBook(file, await loadBook(bookId));
  const snapshot = await bookSnapshotOf(bookId);
  const savedBook = await loadBook(bookId);
  if (candidate.book.originalFileHash !== savedBook.originalFileHash)
    throw new ReprocessRefusal(NOT_THE_ORIGINAL_BOOK);

  const savedChapters: CanonicalArticle[] = [];
  for (const id of await bookChapterIds(savedBook)) {
    const parsed = ArticleSchema.safeParse(await db.articles.get(id));
    if (parsed.success) savedChapters.push(parsed.data);
  }
  const usedIds = new Set(savedChapters.map((c) => c.id));
  const matched = new Set<string>();
  const kept: ReprocessPlan[] = [];
  const added: BookReprocessPreview["added"] = [];
  const finalChapters: CanonicalArticle[] = [];
  const shownAfter = new Map<string, CanonicalArticle>();
  const shownBefore = new Map<string, CanonicalArticle>();
  const addedAt = new Date().toISOString();
  for (const freshRow of candidate.articles) {
    const fresh = ArticleSchema.parse(freshRow);
    const saved = savedChapters.find(
      (c) =>
        !matched.has(c.id) && c.provenance.originalHtmlHash === fresh.provenance.originalHtmlHash,
    );
    const meta = { ...fresh.ingestionMeta!, bookId };
    if (saved) {
      matched.add(saved.id);
      const proposed = adoptCandidate(saved, { ...fresh, ingestionMeta: meta });
      const {
        plan,
        shownBefore: before,
        shownAfter: shown,
      } = await planRevision(saved, proposed, [], false, await loadCorrections(saved.id));
      kept.push(plan);
      shownAfter.set(saved.id, shown);
      shownBefore.set(saved.id, before);
      finalChapters.push(proposed);
      continue;
    }
    let id = fresh.id;
    for (let n = 2; usedIds.has(id) || (await db.articles.get(id)) !== undefined; n++)
      id = `${fresh.id}-r${n}`;
    usedIds.add(id);
    const article = ArticleSchema.parse({
      ...fresh,
      id,
      ingestionMeta: meta,
      addedAt,
      structure: undefined,
    });
    article.structure = deriveWorkStructure(structureSourceOf(article));
    added.push({ articleId: id, title: article.provenance.title, article });
    finalChapters.push(article);
  }

  const shownChapters: ShownChapter[] = finalChapters.map((chapter) => {
    const shown = shownAfter.get(chapter.id) ?? chapter;
    return {
      articleId: chapter.id,
      title: chapter.provenance.title,
      shown,
      passages: passagesOf(shown),
    };
  });
  const highlightsMoved: HighlightMove[] = [];
  const titleBefore = (id: string) =>
    savedChapters.find((c) => c.id === id)?.provenance.title ?? "";
  /** Issue #237 — carry highlight `rows` of chapter `fromId` (all of a
   * removed chapter's, or a kept chapter's orphans) to the one chapter now
   * holding their text. Returns the ids that moved, with the receiving
   * chapter's title. */
  const moveHighlights = (
    fromId: string,
    fromPassages: ReadonlySet<string>,
    rows: readonly unknown[],
  ): Map<string, string> => {
    const moved = new Map<string, string>();
    for (const row of rows) {
      // A row that does not parse cannot be placed: it stays with its
      // chapter, counted among the highlights a removed chapter takes.
      const parsed = HighlightRecordSchema.safeParse(row);
      if (!parsed.success) continue;
      const home = receivingChapter(
        fromId,
        fromPassages,
        shownChapters,
        parsed.data.quote,
        parsed.data.skips !== undefined,
      );
      if (home === null) continue;
      highlightsMoved.push({
        highlightId: parsed.data.id,
        exact: parsed.data.quote.exact,
        from: titleBefore(fromId),
        to: home.chapter.title,
        articleId: home.chapter.articleId,
        position: home.position,
        stamp: textStamp(home.chapter.shown),
      });
      moved.set(parsed.data.id, home.chapter.title);
    }
    return moved;
  };
  const bookmarksMoved: BookmarkMove[] = [];
  /** The same for `rows` of a chapter's bookmarks: returns how many moved,
   * by the receiving chapter's title. */
  const moveBookmarks = (
    fromId: string,
    fromPassages: ReadonlySet<string>,
    rows: readonly BookmarkRecord[],
  ): string[] =>
    rows.flatMap((row) => {
      const home = receivingChapter(fromId, fromPassages, shownChapters, row.quote);
      if (home === null) return [];
      bookmarksMoved.push({
        bookmarkId: row.id,
        articleId: home.chapter.articleId,
        position: home.position,
        stamp: textStamp(home.chapter.shown),
      });
      return [home.chapter.title];
    });
  /** Issue #237 — where a chapter's reading position goes with its text:
   * the one chapter now holding the text that follows it. A finished
   * chapter's end is not a place in another chapter, so it does not move. */
  const positionCandidate = async (
    saved: CanonicalArticle,
    before: CanonicalArticle,
  ): Promise<PositionMove | null> => {
    const location = await latestLocation(saved.id);
    if (location === undefined) return null;
    const from = isSameText(location, before) ? before : isSameText(location, saved) ? saved : null;
    if (from === null || isFinishedPosition(from, location.graphemeOffset)) return null;
    const quote = forwardQuote(from, location.graphemeOffset);
    const home =
      quote === null ? null : receivingChapter(saved.id, passagesOf(before), shownChapters, quote);
    if (home === null) return null;
    return {
      from: saved.provenance.title,
      to: home.chapter.title,
      fromArticleId: saved.id,
      articleId: home.chapter.articleId,
      offset: home.position.start,
      savedAt: location.savedAt,
      substrate: textStamp(home.chapter.shown),
    };
  };
  const removedChapters = savedChapters.filter((c) => !matched.has(c.id));
  for (const chapter of removedChapters)
    shownBefore.set(
      chapter.id,
      applyCorrections(chapter, await loadCorrections(chapter.id)).article,
    );
  // Positions that can move: a removed chapter's, or a kept chapter's that
  // no longer matches (a split). Into each chapter only the newest goes,
  // and only when it is newer than that chapter's own.
  const newest = new Map<string, PositionMove>();
  for (const chapter of [
    ...kept.filter((plan) => plan.position.kind === "unmatched").map((plan) => plan.articleId),
    ...removedChapters.map((c) => c.id),
  ]) {
    const saved = savedChapters.find((c) => c.id === chapter)!;
    const move = await positionCandidate(saved, shownBefore.get(chapter)!);
    if (move === null) continue;
    const rival = newest.get(move.articleId) ?? (await latestLocation(move.articleId));
    if (rival !== undefined && rival.savedAt >= move.savedAt) continue;
    newest.set(move.articleId, move);
  }
  const positionsMoved = [...newest.values()];
  const positionTo = (id: string) => positionsMoved.find((m) => m.fromArticleId === id)?.to;
  // A split chapter: highlights and the position in the part that now
  // starts a chapter of its own no longer match their own chapter.
  for (const plan of kept) {
    const orphans = new Set(
      plan.highlights.filter((h) => h.outcome === "orphan").map((h) => h.highlightId),
    );
    if (orphans.size > 0) {
      const rows = (await everyRevision(db.highlights, plan.articleId).toArray()).filter((row) =>
        orphans.has(row.id),
      );
      const moved = moveHighlights(
        plan.articleId,
        passagesOf(shownBefore.get(plan.articleId)!),
        rows,
      );
      plan.highlights = plan.highlights.filter((h) => !moved.has(h.highlightId));
    }
    const shown = shownAfter.get(plan.articleId)!;
    moveBookmarks(
      plan.articleId,
      passagesOf(shownBefore.get(plan.articleId)!),
      (await loadBookmarks(plan.articleId)).filter(
        (row) => resolveStoredHighlight(shown, row) === "orphan",
      ),
    );
    if (positionTo(plan.articleId) !== undefined) plan.position = { kind: "none" };
  }
  const removed: BookReprocessPreview["removed"] = [];
  const consequences: BookConsequence[] = kept.flatMap((plan) => plan.consequences);
  const completions = await db.completions.toArray();
  const collections = await db.collections.toArray();
  for (const chapter of removedChapters) {
    const title = chapter.provenance.title;
    // Issue #237 — a chapter merged into another: its highlights and
    // position whose text the receiving chapter holds go there; the rest
    // go with it. Its completion and collection entries still go: the
    // chapter it joined is a different chapter (chapterConsequences).
    const rows = await everyRevision(db.highlights, chapter.id).toArray();
    const moved = moveHighlights(chapter.id, passagesOf(shownBefore.get(chapter.id)!), rows);
    const positionGoesTo = positionTo(chapter.id);
    const highlightCount = rows.length - moved.size;
    const bookmarks = await loadBookmarks(chapter.id);
    const bookmarksTo = moveBookmarks(
      chapter.id,
      passagesOf(shownBefore.get(chapter.id)!),
      bookmarks,
    );
    const bookmarkCount = bookmarks.length - bookmarksTo.length;
    removed.push({ articleId: chapter.id, title, highlightCount });
    const carried = [
      ...(moved.size > 0
        ? [
            `its ${plural(moved.size, "highlight")} ${moved.size === 1 ? "moves" : "move"} to ${listed([...new Set(moved.values())].map(boundTitle))}, with any notes`,
          ]
        : []),
      ...(bookmarksTo.length > 0
        ? [
            `its ${plural(bookmarksTo.length, "bookmark")} ${bookmarksTo.length === 1 ? "moves" : "move"} to ${listed([...new Set(bookmarksTo)].map(boundTitle))}`,
          ]
        : []),
      ...(positionGoesTo !== undefined
        ? [`its reading position moves to ${boundTitle(positionGoesTo)}`]
        : []),
    ];
    const gone = [
      ...(highlightCount > 0
        ? [`${moved.size > 0 ? "other " : ""}${plural(highlightCount, "highlight")}`]
        : []),
      ...(bookmarkCount > 0
        ? [`${bookmarksTo.length > 0 ? "other " : ""}${plural(bookmarkCount, "bookmark")}`]
        : []),
      "chapter notes",
      ...(positionGoesTo === undefined ? ["reading position"] : []),
    ];
    const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
    consequences.push({
      kind: "chapter-removed",
      articleId: chapter.id,
      label:
        carried.length === 0
          ? `Remove chapter ${boundTitle(title)} with its ${plural(highlightCount, "highlight")}, ${bookmarkCount > 0 ? `${plural(bookmarkCount, "bookmark")}, ` : ""}notes, and reading position; it is not in the reprocessed book.`
          : `Remove chapter ${boundTitle(title)}; it is not in the reprocessed book. ${sentence(carried.join("; "))} ${sentence(`its ${listed(gone)} go with it`)}`,
    });
    for (const completion of completions)
      if (targetsArticle(completion.target, chapter.id))
        consequences.push({
          kind: "completion",
          id: completion.targetKey,
          label: `Remove ${completion.finished ? "finished" : "unfinished"} status for chapter ${boundTitle(title)}.`,
        });
    for (const collection of collections)
      for (const entry of collection.entries)
        if (targetsArticle(entry.target, chapter.id))
          consequences.push({
            kind: "collection-entry",
            collectionId: collection.id,
            entryId: entry.id,
            label: `Remove chapter ${boundTitle(title)}, entry ${entry.id}, from “${collection.name}”; it is no longer in the book.`,
          });
  }

  const titleOf = (id: string) =>
    kept.find((plan) => plan.articleId === id)?.proposed.provenance.title ?? "";
  return {
    bookId,
    snapshot,
    proposedBook: BookSchema.parse({
      ...candidate.book,
      id: bookId,
      chapterArticleIds: finalChapters.map((c) => c.id),
      tags: savedBook.tags,
      addedAt: savedBook.addedAt,
      // Issue #220 — the reader's display overrides are the reader's, never
      // ingestion's to decide: carried like tags and the chapter choice.
      ...readerBookOverrides(savedBook),
      // Issue #234 (ADR 0027) — Printed pages are the reader's choice; the
      // kept file is the same file (the fingerprint matched above).
      ...(savedBook.printedPages === true ? { printedPages: true } : {}),
    }),
    kept,
    added,
    removed,
    chaptersBefore: savedChapters.map((c) => c.provenance.title),
    chaptersAfter: finalChapters.map((c) => c.provenance.title),
    changes: kept.flatMap((plan) =>
      plan.changes.map((change) => ({ ...change, chapter: titleOf(plan.articleId) })),
    ),
    cards: finalChapters.flatMap((chapter) => {
      const plan = kept.find((p) => p.articleId === chapter.id);
      const cards = plan ? plan.cards : cardChanges({ ...chapter, blocks: [] }, chapter);
      return cards.map((card) => ({ chapter: chapter.provenance.title, ...card }));
    }),
    highlights: kept.flatMap((plan) =>
      plan.highlights.map((h) => ({ ...h, chapter: titleOf(plan.articleId) })),
    ),
    highlightsMoved,
    bookmarksMoved,
    positionsMoved,
    positionsUnmatched: kept
      .filter((plan) => plan.position.kind === "unmatched")
      .map((plan) => titleOf(plan.articleId)),
    consequences,
    assets: bookAssetsForChapters(finalChapters, candidate.assets),
    ...(candidate.cover !== undefined ? { cover: candidate.cover } : {}),
    correctionsReapplied: kept.reduce((n, plan) => n + plan.corrections.reapplied.length, 0),
    correctionsNotApplied: kept.flatMap((plan) =>
      plan.corrections.notApplied.map((n) => ({ ...n, chapter: titleOf(plan.articleId) })),
    ),
  };
}

/** Apply a book preview as one transaction: every chapter, the removed
 * chapters' reader data and the book row commit together or not at all. */
export async function applyBookReprocess(
  preview: BookReprocessPreview,
  options: { acceptConsequences?: boolean } = {},
): Promise<void> {
  const createdAt = new Date().toISOString();
  const assetRows = assetRowsOf(preview.assets, "", createdAt);
  const rowsFor = (id: string) => assetRows.filter((row) => row.articleId === id);
  const coverRows =
    preview.cover !== undefined && preview.proposedBook.coverAssetId === preview.cover.assetId
      ? assetRowsOf([preview.cover], preview.bookId, createdAt)
      : [];
  await db.transaction(
    "rw",
    [
      db.books,
      db.articles,
      db.assets,
      db.highlights,
      db.notes,
      db.noteDrafts,
      db.articleNotes,
      db.bookmarks,
      db.articleNoteDrafts,
      db.location,
      db.readingSessions,
      db.completions,
      db.collections,
      db.collectionActiveEntries,
      db.corrections,
    ],
    async () => {
      let stale = (await bookSnapshotOf(preview.bookId)) !== preview.snapshot;
      for (const { articleId } of preview.added)
        stale ||= (await db.articles.get(articleId)) !== undefined;
      if (stale) throw new ReprocessRefusal(STALE_PREVIEW);
      if (preview.consequences.length > 0 && options.acceptConsequences !== true)
        throw new ReprocessRefusal(ACCEPTANCE_REQUIRED);
      await writeChapterConsequences(
        preview.consequences.filter((c): c is ChapterConsequence => c.kind !== "chapter-removed"),
        createdAt,
      );
      // Issue #237 — moved highlights first, so the removed chapters'
      // deletion below no longer finds them (their notes stay theirs).
      for (const move of preview.highlightsMoved) {
        const row = await db.highlights.get(move.highlightId);
        if (row === undefined) throw new ReprocessRefusal(STALE_PREVIEW);
        const { fingerprint: _fingerprint, textId: _textId, ...rest } = row;
        await db.highlights.put({
          ...rest,
          articleId: move.articleId,
          ...move.stamp,
          position: move.position,
        });
      }
      for (const move of preview.bookmarksMoved) {
        const row = await db.bookmarks.get(move.bookmarkId);
        if (row === undefined) throw new ReprocessRefusal(STALE_PREVIEW);
        const { fingerprint: _fingerprint, textId: _textId, ...rest } = row;
        await db.bookmarks.put({
          ...rest,
          articleId: move.articleId,
          ...move.stamp,
          position: move.position,
        });
      }
      for (const { articleId } of preview.removed) {
        const highlightIds = (await everyRevision(db.highlights, articleId).primaryKeys()).map(
          (k) => (Array.isArray(k) ? String(k[0]) : String(k)),
        );
        if (highlightIds.length > 0) {
          await db.notes.where("highlightId").anyOf(highlightIds).delete();
          await db.noteDrafts.bulkDelete(highlightIds);
        }
        await everyRevision(db.highlights, articleId).delete();
        await everyRevision(db.location, articleId).delete();
        await db.articleNotes.where("articleId").equals(articleId).delete();
        await db.bookmarks.where("articleId").equals(articleId).delete();
        await db.articleNoteDrafts.where("articleId").equals(articleId).delete();
        await db.assets.where("articleId").equals(articleId).delete();
        await db.readingSessions.where("articleId").equals(articleId).delete();
        // Spec #68 / #71 — a dropped chapter's corrections go with it.
        await db.corrections.delete(articleId);
        await db.articles.delete(articleId);
      }
      const bookRow = { bookId: preview.bookId };
      for (const plan of preview.kept)
        await writeRevision(plan, rowsFor(plan.articleId), createdAt, bookRow);
      for (const { articleId, article } of preview.added)
        await writeRevision(
          {
            articleId,
            proposed: article,
            position: { kind: "none" },
            substrate: textStamp(article),
          },
          rowsFor(articleId),
          createdAt,
          bookRow,
        );
      // Issue #237 — positions that moved with their text: the receiving
      // chapter's own (older) position is replaced, and a kept chapter's
      // position that moved out is not left behind on its old revision.
      for (const move of preview.positionsMoved) {
        await everyRevision(db.location, move.fromArticleId).delete();
        await everyRevision(db.location, move.articleId).delete();
        await db.location.put({
          schemaVersion: 1,
          articleId: move.articleId,
          ...move.substrate,
          graphemeOffset: move.offset,
          savedAt: move.savedAt,
        });
      }
      await db.books.put(preview.proposedBook);
      // Issue #207 — the book's own asset rows (its cover) are replaced
      // with the reprocessed book's. The reader's chosen cover is theirs,
      // not ingestion's: its row is kept.
      const readerCover = preview.proposedBook.readerCoverAssetId;
      const keptReaderCover =
        readerCover !== undefined ? await db.assets.get([preview.bookId, readerCover]) : undefined;
      await db.assets.where("articleId").equals(preview.bookId).delete();
      for (const row of coverRows) await db.assets.put(row);
      if (keptReaderCover !== undefined) await db.assets.put(keptReaderCover);
    },
  );
}
