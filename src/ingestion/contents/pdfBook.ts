// src/ingestion/contents/pdfBook.ts
// Issue #208 (CONTEXT.md "Book", ADR 0023) — a PDF the reader chose to add
// as a book, divided into chapter articles the way an EPUB is: one article
// per chapter, a thin book record holding them in order. Pure.
//
// The split runs in the browser, before saving, over the PDF ingested as one
// article (server/ingest.ts — unchanged), so Contents review can show the
// chapters and the reader can move their boundaries first. Each chapter is
// built like a server-built EPUB chapter:
//   - a stable id (`pdfbook-<hash>-cNN`, numbered in book order) and a
//     source fingerprint (`<pdf hash>#<start>`) that Reprocessing matches
//     chapters by, so a chapter keeps its highlights and progress;
//   - its own title (the outline entry, or the heading, or the reader's
//     name for it); a start block that is the chapter's title heading is
//     shown as the title, not repeated in the text (the D11-09 rule);
//   - the PDF's text, sanitized once at ingest — the split only slices the
//     block list, it never builds content of its own;
//   - its own ingest evidence: the reading-order flags of its own pages,
//     the page each of its blocks came from (issue #234, so Printed pages
//     show the pages its text spans), its own unsupported-part count, and its own round-trip anchor probe
//     (a chapter the probe can't anchor is skipped and counted, never
//     admitted silently — the EPUB rule).
// The PDF's confidence is the whole document's (it is a property of how the
// PDF was read, not of a chapter's length), carried to every chapter.
//
// Where the chapters begin is the reader's choice, saved on the book
// (ChapterChoice "pdf") and found again by text when the book is
// reprocessed — never by block index.
import { probeRoundTripAnchor } from "../../content/anchorProbe";
import { unsupportedPartsWarning } from "../../content/ingestWarnings";
import {
  articleGraphemeIndex,
  blockNormalizedText,
  deriveQuoteSelector,
  graphemeClusters,
} from "../../content/normalizeText";
import { matchesContext } from "../../annotations/resolution";
import {
  ArticleSchema,
  BookSchema,
  type Book,
  type CanonicalArticle,
  type ChapterChoice,
  type PdfChapterStart,
} from "../../content/schema";
import { fingerprintText } from "../../content/sameText";
import { deriveWorkStructure } from "../../content/structure";
import type { PdfEvidence } from "../types";
import type { ChapterLevel } from "./chapterLevels";

/** The opening chapter's name when chapters start after the first page. */
export const OPENING_PAGES_TITLE = "Opening pages";

/** One chapter of the plan: where it starts and what it's called. */
export interface PlannedStart {
  readonly blockIndex: number;
  readonly title: string;
  readonly leftOut?: boolean;
  /** The start block is the chapter's title heading (shown as its title). */
  readonly titleBlock?: boolean;
}

/** How a PDF is divided: chapter starts in ascending block order, and the
 * opening pages before the first start (absent when it starts at 0). */
export interface PdfBookPlan {
  readonly level: ChapterLevel;
  readonly opening?: { readonly title: string; readonly leftOut?: boolean };
  readonly starts: readonly PlannedStart[];
}

/** One planned chapter, with its block range in the PDF article. */
export interface PlannedChapter {
  /** "open" for the opening pages, `s<block>` for a start. */
  readonly key: string;
  readonly title: string;
  readonly leftOut: boolean;
  /** The PDF article's blocks [from, to) the chapter holds. */
  readonly from: number;
  readonly to: number;
  /** The start block, when the chapter drops it as its title heading. */
  readonly titleBlock: number | null;
}

/** The plan's chapters in book order, left-out ones included. */
export function plannedChapters(article: CanonicalArticle, plan: PdfBookPlan): PlannedChapter[] {
  const total = article.blocks.length;
  const starts = plan.starts.filter((s) => s.blockIndex >= 0 && s.blockIndex < total);
  const out: PlannedChapter[] = [];
  const firstStart = starts[0]?.blockIndex ?? total;
  if (firstStart > 0) {
    out.push({
      key: "open",
      title:
        plan.opening?.title ??
        (starts.length === 0 ? article.provenance.title : OPENING_PAGES_TITLE),
      leftOut: plan.opening?.leftOut === true,
      from: 0,
      to: firstStart,
      titleBlock: null,
    });
  }
  starts.forEach((start, i) => {
    const to = starts[i + 1]?.blockIndex ?? total;
    out.push({
      key: `s${start.blockIndex}`,
      title: start.title,
      leftOut: start.leftOut === true,
      from: start.blockIndex,
      to,
      // A chapter is never emptied by its title: a one-block chapter keeps it.
      titleBlock: start.titleBlock === true && to - start.blockIndex > 1 ? start.blockIndex : null,
    });
  });
  return out;
}

/** The book id of a PDF ingested as article `pdf-<hash>`. */
export function pdfBookId(articleId: string): string {
  return `pdfbook-${articleId.replace(/^pdf-/, "")}`;
}

/** The quote of block `index` (the whole block's text plus context). */
function blockQuote(article: CanonicalArticle, index: number) {
  const { blockStartOffsets, perBlockLengths } = articleGraphemeIndex(article);
  const start = blockStartOffsets[index]!;
  return deriveQuoteSelector(article, { start, end: start + perBlockLengths[index]! });
}

/** The chapter's source fingerprint: the PDF's own plus the start's text
 * (counted, so two starts with the same words stay apart). Reprocessing
 * matches chapters by it. */
function sourceKeys(article: CanonicalArticle, chapters: readonly PlannedChapter[]): string[] {
  const base = article.ingestionMeta?.originalHtmlHash ?? article.provenance.originalHtmlHash;
  const seen = new Map<string, number>();
  return chapters.map((chapter) => {
    if (chapter.key === "open") return `${base}#opening`;
    const text = blockNormalizedText(article.blocks[chapter.from]!);
    const n = seen.get(text) ?? 0;
    seen.set(text, n + 1);
    return `${base}#${fingerprintText(text)}${n > 0 ? `-${n}` : ""}`;
  });
}

/** The reader's chapter choice (saved on the book) for a plan. A start
 * whose block has no text can't be found again by text, so it is not
 * saved; on Reprocessing its pages join the chapter before it. */
export function choiceFromPlan(article: CanonicalArticle, plan: PdfBookPlan): ChapterChoice {
  const starts: PdfChapterStart[] = [];
  for (const start of plan.starts) {
    if (start.blockIndex < 0 || start.blockIndex >= article.blocks.length) continue;
    const quote = blockQuote(article, start.blockIndex);
    if (quote.exact.length === 0) continue;
    starts.push({
      quote,
      title: start.title,
      ...(start.leftOut === true ? { leftOut: true } : {}),
      ...(start.titleBlock === true ? { titleBlock: true } : {}),
    });
  }
  return {
    kind: "pdf",
    level: plan.level,
    ...(plan.opening !== undefined ? { opening: plan.opening } : {}),
    starts,
  };
}

/** Where a saved start's block is in `article`: the one top-level block with
 * exactly its words, narrowed by the words around it. Null when it is gone
 * or can't be told apart. */
function resolveStart(article: CanonicalArticle, start: PdfChapterStart): number | null {
  const candidates: number[] = [];
  article.blocks.forEach((block, i) => {
    if (blockNormalizedText(block) === start.quote.exact) candidates.push(i);
  });
  if (candidates.length <= 1) return candidates[0] ?? null;
  const { clusters, blockStartOffsets } = articleGraphemeIndex(article);
  const length = graphemeClusters(start.quote.exact, article.lang).length;
  const narrowed = candidates.filter((i) =>
    matchesContext(clusters, blockStartOffsets[i]!, length, start.quote, article.lang),
  );
  return narrowed.length === 1 ? narrowed[0]! : null;
}

/** A saved choice applied to a (freshly ingested) PDF article: each start
 * found again by its text. A start that can't be found, or that would land
 * before the start ahead of it, is dropped on purpose: its pages stay with
 * the chapter before, and the Reprocessing preview lists that chapter as
 * leaving the book. */
export function planFromChoice(
  article: CanonicalArticle,
  choice: Extract<ChapterChoice, { kind: "pdf" }>,
): PdfBookPlan {
  const starts: PlannedStart[] = [];
  for (const saved of choice.starts) {
    const at = resolveStart(article, saved);
    if (at === null) continue;
    if (starts.length > 0 && at <= starts[starts.length - 1]!.blockIndex) continue;
    starts.push({
      blockIndex: at,
      title: saved.title,
      ...(saved.leftOut === true ? { leftOut: true } : {}),
      ...(saved.titleBlock === true ? { titleBlock: true } : {}),
    });
  }
  return {
    level: choice.level,
    ...(choice.opening !== undefined ? { opening: choice.opening } : {}),
    starts,
  };
}

export interface PdfBookSplit {
  readonly book: Book;
  /** The admitted chapter articles, in book order. */
  readonly articles: CanonicalArticle[];
  /** Chapters the anchor probe could not admit (D12-11 disclosure). */
  readonly skippedCount: number;
  /** For each planned chapter (book order, left-out included): its article
   * id when admitted, else null; and the PDF block its first block is. */
  readonly chapters: readonly (PlannedChapter & { articleId: string | null; offset: number })[];
}

/** Split the PDF article into a book by `plan`. */
export function splitPdfBook(input: {
  article: CanonicalArticle;
  evidence?: PdfEvidence;
  plan: PdfBookPlan;
  addedAt?: string;
}): PdfBookSplit {
  const { article, evidence, plan } = input;
  const meta = article.ingestionMeta;
  const bookId = pdfBookId(article.id);
  const planned = plannedChapters(article, plan);
  const keys = sourceKeys(article, planned);
  const uncertain = meta?.readingOrderUncertainPages ?? [];
  const unplaced = meta?.unplacedOutlineEntries;
  // Issue #234 — the stored page evidence, or (an older server) the
  // response's; both name one page per block of the whole PDF.
  const blockPages = meta?.blockPages ?? evidence?.blockPages;
  const articles: CanonicalArticle[] = [];
  const chapters: (PlannedChapter & { articleId: string | null; offset: number })[] = [];
  let skippedCount = 0;

  planned.forEach((chapter, n) => {
    const offset = chapter.titleBlock !== null ? chapter.from + 1 : chapter.from;
    if (chapter.leftOut) {
      chapters.push({ ...chapter, articleId: null, offset });
      return;
    }
    const id = `${bookId}-c${String(articles.length).padStart(2, "0")}`;
    const blocks = article.blocks.slice(offset, chapter.to);
    // The chapter's pages (its title heading's page included). Without the
    // page evidence the chapter can't be placed, so it carries every flag.
    const pages =
      blockPages !== undefined ? new Set(blockPages.slice(chapter.from, chapter.to)) : null;
    // Issue #234 — the chapter's own blocks' pages (its consumed title
    // heading excluded, as its blocks exclude it): the pages Printed pages
    // show for this chapter.
    const chapterPages = blockPages?.slice(offset, chapter.to);
    const flagged = pages === null ? uncertain : uncertain.filter((p) => pages.has(p));
    const source = keys[n]!;
    try {
      const built = ArticleSchema.parse({
        id,
        revision: 1,
        lang: article.lang,
        provenance: {
          title: chapter.title,
          ...(article.provenance.author !== undefined ? { author: article.provenance.author } : {}),
          ...(article.provenance.publishedAt !== undefined
            ? { publishedAt: article.provenance.publishedAt }
            : {}),
          retrievedAt: article.provenance.retrievedAt,
          originalHtmlHash: source,
        },
        blocks,
        footnotes: [],
        structure: deriveWorkStructure({
          id,
          revision: 1,
          lang: article.lang,
          blocks,
          footnotes: [],
          provenanceTitle: chapter.title,
        }),
        ingestionMeta: {
          source: "pdf",
          origin: "upload",
          originalHtmlHash: source,
          extractionConfidence: meta?.extractionConfidence ?? "high",
          extractionWarnings: unsupportedPartsWarning(
            blocks.filter((b) => b.kind === "unsupported").length,
          ),
          ...(flagged.length > 0 ? { readingOrderUncertainPages: flagged } : {}),
          ...(chapterPages !== undefined && chapterPages.length === blocks.length
            ? { blockPages: chapterPages }
            : {}),
          bookId,
          chapterIndex: articles.length,
        },
      });
      const probe = probeRoundTripAnchor(built);
      if (probe === "orphan") throw new Error("round-trip-anchor-failed");
      if (probe === "ambiguous") built.ingestionMeta!.annotationsDegraded = true;
      articles.push(built);
      chapters.push({ ...chapter, articleId: id, offset });
    } catch {
      // A chapter that fails validation or the anchor probe is skipped and
      // counted (the D12-11 disclosure), never admitted half-built.
      skippedCount += 1;
      chapters.push({ ...chapter, articleId: null, offset });
    }
  });

  const book = BookSchema.parse({
    id: bookId,
    title: article.provenance.title,
    authors: article.provenance.author !== undefined ? [article.provenance.author] : [],
    language: article.lang,
    chapterArticleIds: articles.map((a) => a.id),
    skippedChapterCount: skippedCount,
    source: "pdf-upload",
    originalFileHash: meta?.originalHtmlHash ?? article.provenance.originalHtmlHash,
    tags: [],
    addedAt: input.addedAt ?? new Date().toISOString(),
    chapterChoice: choiceFromPlan(article, plan),
    // Issue #225 — evidence about the whole PDF, so it lands on the book;
    // chapters rebuild their ingestionMeta field by field and leave it out.
    ...(unplaced !== undefined && unplaced.length > 0 ? { unplacedOutlineEntries: unplaced } : {}),
  });
  return { book, articles, skippedCount, chapters };
}
