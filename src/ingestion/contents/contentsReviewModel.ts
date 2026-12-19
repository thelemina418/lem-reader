// src/ingestion/contents/contentsReview.ts
// Issue #208 (CONTEXT.md "Contents review", ADR 0023) — the model behind
// Contents review: the Contents a PDF or EPUB will have, shown as a tree,
// and the reader's edits to it. Pure.
//
//   - Any document: rename a heading, raise or lower its level, take it out
//     of the Contents (it stays as body text), turn a line into a heading.
//   - A book additionally: choose which entries start chapters (PDF books),
//     merge a chapter into the one before it (PDF books), leave a chapter
//     out, and name a chapter.
//
// Edits are never baked into what was ingested. `buildReviewSave` turns
// heading edits into ordinary corrections over the article (or chapter) as
// ingested (ADR 0014), so each shows in the correction view and "Restore
// original" undoes it; chapter boundaries, names and leave-outs become the
// book's chapter choice, which Reprocessing carries over. With no edits the
// save is exactly the default one ("Add now").
import { applyCorrections, blockTargetFor } from "../../content/corrections/engine";
import { normalizeRunText } from "../../content/normalizeText";
import type {
  Block,
  BlockTarget,
  BlockTypeChoice,
  Book,
  CanonicalArticle,
  ChapterChoice,
  Correction,
} from "../../content/schema";
import { namesTitle } from "../../content/titleMatch";
import type { PdfEvidence } from "../types";
import {
  availableLevels,
  chapterStartsAt,
  defaultChapterLevel,
  type ChapterLevel,
  type LevelEntry,
} from "./chapterLevels";
import {
  choiceFromPlan,
  OPENING_PAGES_TITLE,
  planFromChoice,
  plannedChapters,
  splitPdfBook,
  type PdfBookPlan,
  type PlannedStart,
} from "./pdfBook";

export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

/** The document Contents review shows, as ingested. */
export type ReviewDocument =
  | {
      readonly kind: "pdf";
      readonly article: CanonicalArticle;
      readonly evidence?: PdfEvidence;
      readonly asBook: boolean;
    }
  | { readonly kind: "epub"; readonly book: Book; readonly articles: readonly CanonicalArticle[] };

/** The reader's change to one block. */
export interface HeadingEdit {
  /** New words for the heading. */
  readonly text?: string;
  /** New level (2 = the top of the Contents). */
  readonly level?: HeadingLevel;
  /** Taken out of the Contents: the block stays, as body text. */
  readonly removed?: boolean;
  /** A line (paragraph) turned into a heading. */
  readonly added?: boolean;
}

export interface ReviewEdits {
  /** "Chapters from" (PDF books); absent = the default level. */
  readonly level?: ChapterLevel;
  /** Keyed by `blockKey(doc, block)`. */
  readonly headings: ReadonlyMap<string, HeadingEdit>;
  /** PDF books: blocks the reader made start a chapter / stop starting one. */
  readonly startsAdded: ReadonlySet<number>;
  readonly startsRemoved: ReadonlySet<number>;
  /** Chapter names, keyed by chapter key. */
  readonly chapterTitles: ReadonlyMap<string, string>;
  /** Chapters left out, by chapter key. */
  readonly leftOut: ReadonlySet<string>;
}

export const NO_EDITS: ReviewEdits = {
  headings: new Map(),
  startsAdded: new Set(),
  startsRemoved: new Set(),
  chapterTitles: new Map(),
  leftOut: new Set(),
};

/** The key of block `block` of document article `doc` (0 for a PDF). */
export function blockKey(doc: number, block: number): string {
  return `${doc}:${block}`;
}

export function hasEdits(edits: ReviewEdits): boolean {
  return (
    edits.level !== undefined ||
    edits.headings.size > 0 ||
    edits.startsAdded.size > 0 ||
    edits.startsRemoved.size > 0 ||
    edits.chapterTitles.size > 0 ||
    edits.leftOut.size > 0
  );
}

/** Are this document's headings uncertain, so review is suggested? A PDF
 * with no outline, or whose reading order was flagged (ADR 0016). An EPUB
 * declares its own contents. */
export function headingsUncertain(doc: ReviewDocument): boolean {
  if (doc.kind === "epub") return false;
  const flagged = (doc.article.ingestionMeta?.readingOrderUncertainPages ?? []).length > 0;
  return flagged || doc.evidence === undefined || doc.evidence.outline.length === 0;
}

// ── Headings ───────────────────────────────────────────────────────────────

const runsText = (block: Block): string =>
  block.kind === "heading" || block.kind === "paragraph"
    ? block.content.map((r) => r.text).join("")
    : "";

/** One row of the Contents to be: a heading (or a line made one). */
export interface HeadingRow {
  readonly key: string;
  readonly doc: number;
  readonly block: number;
  /** The words the Contents will show. */
  readonly text: string;
  readonly originalText: string;
  readonly level: HeadingLevel;
  readonly originalLevel: HeadingLevel | null;
  /** Nesting depth among the rows of its list (the Contents panel rule). */
  readonly depth: number;
  /** Taken out of the Contents (still listed so it can be put back). */
  readonly removed: boolean;
  /** A line the reader made a heading. */
  readonly added: boolean;
  /** PDF books: may this heading start a chapter? */
  readonly canStartChapter: boolean;
}

const clampLevel = (level: number): HeadingLevel => Math.max(2, Math.min(6, level)) as HeadingLevel;

/** Every heading row of `article` (h2–h6 and lines made headings), in
 * document order; h1 is the article's title, never a Contents entry. */
function headingRows(
  article: CanonicalArticle,
  doc: number,
  edits: ReviewEdits,
  canStartChapter: boolean,
): HeadingRow[] {
  const rows: HeadingRow[] = [];
  article.blocks.forEach((block, i) => {
    const edit = edits.headings.get(blockKey(doc, i));
    const isHeading = block.kind === "heading" && block.level >= 2;
    const isAdded = !isHeading && block.kind === "paragraph" && edit?.added === true;
    if (!isHeading && !isAdded) return;
    const originalText = normalizeRunText(runsText(block));
    const originalLevel = isHeading ? clampLevel((block as { level: number }).level) : null;
    const removed = isHeading && edit?.removed === true;
    rows.push({
      key: blockKey(doc, i),
      doc,
      block: i,
      text: edit?.text ?? originalText,
      originalText,
      level: edit?.level ?? originalLevel ?? 2,
      originalLevel,
      depth: 0,
      removed,
      added: isAdded,
      canStartChapter: canStartChapter && !removed,
    });
  });
  return withDepths(rows);
}

/** Nesting depths for one list of rows — the Contents panel's rule (a
 * skipped level nests one deeper, never inventing a row). A row taken out
 * of the Contents keeps the depth it would have, without parenting rows
 * after it. */
function withDepths(rows: readonly HeadingRow[]): HeadingRow[] {
  const stack: { level: number; depth: number }[] = [];
  return rows.map((row) => {
    while (stack.length > 0 && stack[stack.length - 1]!.level >= row.level) stack.pop();
    const parent = stack[stack.length - 1];
    const depth = parent === undefined ? 0 : parent.depth + (row.level > parent.level + 1 ? 2 : 1);
    if (!row.removed) stack.push({ level: row.level, depth });
    return { ...row, depth };
  });
}

/** A line the reader could turn into a heading: a short top-level
 * paragraph. */
export interface LineCandidate {
  readonly doc: number;
  readonly block: number;
  readonly text: string;
}

const LINE_MAX_WORDS = 20;
const LINE_MAX_RESULTS = 8;

/** Short lines whose words contain `query` (case-insensitive), at most a
 * handful, in document order. An empty query finds nothing. */
export function lineCandidates(
  doc: ReviewDocument,
  edits: ReviewEdits,
  query: string,
): LineCandidate[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const articles = doc.kind === "pdf" ? [doc.article] : doc.articles;
  const out: LineCandidate[] = [];
  articles.forEach((article, d) => {
    article.blocks.forEach((block, i) => {
      if (out.length >= LINE_MAX_RESULTS || block.kind !== "paragraph") return;
      if (edits.headings.get(blockKey(d, i))?.added === true) return;
      const text = normalizeRunText(runsText(block));
      if (text.length === 0 || text.split(/\s+/).length > LINE_MAX_WORDS) return;
      if (text.toLowerCase().includes(needle)) out.push({ doc: d, block: i, text });
    });
  });
  return out;
}

// ── Chapters ───────────────────────────────────────────────────────────────

/** One chapter of a book in review. */
export interface ChapterRow {
  readonly key: string;
  readonly title: string;
  readonly defaultTitle: string;
  readonly leftOut: boolean;
  /** PDF books: the block the chapter starts at (null = opening pages). */
  readonly startBlock: number | null;
  /** EPUB books: the chapter article's index. */
  readonly doc: number;
  /** Can it merge into the chapter before (PDF books)? */
  readonly canMerge: boolean;
  /** Can it be left out (never the last chapter kept)? */
  readonly canLeaveOut: boolean;
  /** The chapter's own headings. */
  readonly headings: readonly HeadingRow[];
}

export interface ReviewTree {
  readonly kind: "article" | "book";
  /** Articles: the Contents rows. */
  readonly headings: readonly HeadingRow[];
  /** Books: the chapters in book order. */
  readonly chapters: readonly ChapterRow[];
  /** PDF books: the "Chapters from" levels on offer and the one in use. */
  readonly levels: readonly ChapterLevel[];
  readonly level: ChapterLevel | null;
}

/** The outline (or, with none, the headings as edited) as level entries. */
function levelEntries(
  doc: Extract<ReviewDocument, { kind: "pdf" }>,
  edits: ReviewEdits,
): LevelEntry[] {
  if (doc.evidence !== undefined && doc.evidence.outline.length > 0) return doc.evidence.outline;
  return headingRows(doc.article, 0, edits, false)
    .filter((row) => !row.removed)
    .map((row) => ({ blockIndex: row.block, title: row.text, depth: row.level - 2 }));
}

/** The PDF book plan for these edits, plus the chapter keys' default
 * titles (before the reader named them). */
export function pdfBookPlan(
  doc: Extract<ReviewDocument, { kind: "pdf" }>,
  edits: ReviewEdits,
): { plan: PdfBookPlan; defaultTitles: ReadonlyMap<string, string>; levels: ChapterLevel[] } {
  const { article } = doc;
  const entries = levelEntries(doc, edits);
  const levels = availableLevels(entries);
  const level = edits.level ?? defaultChapterLevel(entries);
  const titles = new Map<number, string>();
  for (const start of chapterStartsAt(entries, level)) titles.set(start.blockIndex, start.title);
  for (const block of edits.startsRemoved) titles.delete(block);
  for (const block of edits.startsAdded) {
    if (titles.has(block) || block < 0 || block >= article.blocks.length) continue;
    const edit = edits.headings.get(blockKey(0, block));
    const text = edit?.text ?? normalizeRunText(runsText(article.blocks[block]!));
    titles.set(block, text.length > 0 ? text : `Chapter at block ${block + 1}`);
  }
  const blocks = [...titles.keys()].sort((a, b) => a - b);
  const isHeadingNow = (i: number): boolean => {
    const block = article.blocks[i]!;
    const edit = edits.headings.get(blockKey(0, i));
    if (block.kind === "heading") return edit?.removed !== true;
    return block.kind === "paragraph" && edit?.added === true;
  };
  const defaultTitles = new Map<string, string>();
  const starts: PlannedStart[] = blocks.map((blockIndex) => {
    const key = `s${blockIndex}`;
    const defaultTitle = titles.get(blockIndex)!;
    defaultTitles.set(key, defaultTitle);
    const words =
      edits.headings.get(blockKey(0, blockIndex))?.text ??
      normalizeRunText(runsText(article.blocks[blockIndex]!));
    return {
      blockIndex,
      title: chapterTitle(edits, key, defaultTitle),
      ...(edits.leftOut.has(key) ? { leftOut: true } : {}),
      // The D11-09 rule: a heading naming the chapter is its title.
      ...(isHeadingNow(blockIndex) && namesTitle(words, defaultTitle) ? { titleBlock: true } : {}),
    };
  });
  const firstStart = blocks[0] ?? article.blocks.length;
  let opening: PdfBookPlan["opening"];
  if (firstStart > 0) {
    const defaultTitle = blocks.length === 0 ? article.provenance.title : OPENING_PAGES_TITLE;
    defaultTitles.set("open", defaultTitle);
    opening = {
      title: chapterTitle(edits, "open", defaultTitle),
      ...(edits.leftOut.has("open") ? { leftOut: true } : {}),
    };
  }
  return {
    plan: { level, ...(opening !== undefined ? { opening } : {}), starts },
    defaultTitles,
    levels,
  };
}

function chapterTitle(edits: ReviewEdits, key: string, fallback: string): string {
  const named = edits.chapterTitles.get(key)?.trim();
  return named !== undefined && named.length > 0 ? named : fallback;
}

/**
 * A book's saved PDF chapter choice as review edits over a (fresh) ingest
 * of its original file, so Contents review reopens where the reader left
 * it. Each saved start is found again by its text, as Reprocessing finds
 * it; one that can't be found is dropped, its pages joining the chapter
 * before. Heading edits are not seeded: for a book in the library they are
 * corrections, which live in the correction view.
 */
export function editsFromChoice(
  doc: Extract<ReviewDocument, { kind: "pdf" }>,
  choice: ChapterChoice | undefined,
): ReviewEdits {
  if (choice?.kind !== "pdf") return NO_EDITS;
  const plan = planFromChoice(doc.article, choice);
  const level = choice.level;
  const defaults = new Set(
    chapterStartsAt(levelEntries(doc, NO_EDITS), level).map((s) => s.blockIndex),
  );
  const chosen = new Set(plan.starts.map((s) => s.blockIndex));
  const bounds: ReviewEdits = {
    ...NO_EDITS,
    level,
    startsAdded: new Set([...chosen].filter((b) => !defaults.has(b))),
    startsRemoved: new Set([...defaults].filter((b) => !chosen.has(b))),
  };
  // The titles the boundaries alone give, to tell the reader's names apart.
  const { defaultTitles } = pdfBookPlan(doc, bounds);
  const chapterTitles = new Map<string, string>();
  const leftOut = new Set<string>();
  for (const start of plan.starts) {
    const key = `s${start.blockIndex}`;
    if (start.title !== defaultTitles.get(key)) chapterTitles.set(key, start.title);
    if (start.leftOut === true) leftOut.add(key);
  }
  if (defaultTitles.has("open") && plan.opening !== undefined) {
    if (plan.opening.title !== defaultTitles.get("open"))
      chapterTitles.set("open", plan.opening.title);
    if (plan.opening.leftOut === true) leftOut.add("open");
  }
  return { ...bounds, chapterTitles, leftOut };
}

/** A PDF book's chapter choice for these edits (what Reprocessing divides
 * the re-read PDF by). */
export function choiceFromEdits(
  doc: Extract<ReviewDocument, { kind: "pdf" }>,
  edits: ReviewEdits,
): ChapterChoice {
  return choiceFromPlan(doc.article, pdfBookPlan(doc, edits).plan);
}

/** The Contents tree the document will have with these edits. */
export function reviewTree(doc: ReviewDocument, edits: ReviewEdits): ReviewTree {
  if (doc.kind === "pdf" && !doc.asBook) {
    return {
      kind: "article",
      headings: headingRows(doc.article, 0, edits, false),
      chapters: [],
      levels: [],
      level: null,
    };
  }
  if (doc.kind === "pdf") {
    const { plan, defaultTitles, levels } = pdfBookPlan(doc, edits);
    const planned = plannedChapters(doc.article, plan);
    const rows = headingRows(doc.article, 0, edits, true);
    const kept = planned.filter((c) => !c.leftOut).length;
    const chapters = planned.map((chapter, n): ChapterRow => {
      const from = chapter.titleBlock !== null ? chapter.from + 1 : chapter.from;
      return {
        key: chapter.key,
        title: chapter.title,
        defaultTitle: defaultTitles.get(chapter.key) ?? chapter.title,
        leftOut: chapter.leftOut,
        startBlock: chapter.key === "open" ? null : chapter.from,
        doc: 0,
        canMerge: chapter.key !== "open" && n > 0,
        canLeaveOut: chapter.leftOut || kept > 1,
        // Each chapter's Contents starts at its own shallowest heading; a
        // chapter's start is its own row, so its heading is not repeated.
        headings: withDepths(
          rows.filter(
            (row) =>
              row.block >= from &&
              row.block < chapter.to &&
              (row.block !== chapter.from || chapter.key === "open"),
          ),
        ),
      };
    });
    return { kind: "book", headings: [], chapters, levels, level: plan.level };
  }
  const kept = doc.articles.filter((_, d) => !edits.leftOut.has(`a${d}`)).length;
  const chapters = doc.articles.map((article, d): ChapterRow => {
    const key = `a${d}`;
    const leftOut = edits.leftOut.has(key);
    return {
      key,
      title: chapterTitle(edits, key, article.provenance.title),
      defaultTitle: article.provenance.title,
      leftOut,
      startBlock: null,
      doc: d,
      canMerge: false,
      canLeaveOut: leftOut || kept > 1,
      headings: headingRows(article, d, edits, false),
    };
  });
  return { kind: "book", headings: [], chapters, levels: [], level: null };
}

// ── Saving ─────────────────────────────────────────────────────────────────

export interface CorrectionMeta {
  readonly createdAt: string;
  readonly newId: () => string;
}

/** Heading edits on `article` (block indices into it) → ordinary
 * corrections, each targeting its block by text over the article as the
 * corrections before it leave it. `failed` counts corrections that could
 * not be made or would not apply (a block that can't be told apart by its
 * words); those are left out of the list, never saved not applying. */
export function headingCorrections(
  article: CanonicalArticle,
  edits: readonly { block: number; edit: HeadingEdit }[],
  meta: CorrectionMeta,
): { corrections: Correction[]; failed: number } {
  const made: Correction[] = [];
  let failed = 0;
  // The engine memoizes on the list's identity: always hand it a fresh copy.
  const push = (i: number, build: (target: BlockTarget) => Correction) => {
    const target = blockTargetFor(applyCorrections(article, [...made]).view.article, [i]);
    if (target === null) failed += 1;
    else made.push(build(target));
  };
  for (const { block: i, edit } of [...edits].sort((a, b) => a.block - b.block)) {
    const block = article.blocks[i];
    if (block === undefined) continue;
    const isHeading = block.kind === "heading";
    let to: BlockTypeChoice | null = null;
    if (isHeading && edit.removed === true) to = { type: "paragraph" };
    else if (isHeading && edit.level !== undefined && edit.level !== block.level)
      to = { type: "heading", level: edit.level };
    else if (!isHeading && block.kind === "paragraph" && edit.added === true)
      to = { type: "heading", level: edit.level ?? 2 };
    if (to !== null) {
      const choice = to;
      push(i, (target) => ({
        kind: "set-type",
        id: meta.newId(),
        createdAt: meta.createdAt,
        target,
        to: choice,
      }));
    }
    const becomesHeading =
      (isHeading && edit.removed !== true) || (!isHeading && edit.added === true);
    const text = edit.text?.trim();
    if (
      becomesHeading &&
      text !== undefined &&
      text.length > 0 &&
      normalizeRunText(text) !== normalizeRunText(runsText(block))
    ) {
      push(i, (target) => ({
        kind: "rename-heading",
        id: meta.newId(),
        createdAt: meta.createdAt,
        target,
        text,
      }));
    }
  }
  const outcomes = applyCorrections(article, [...made]).outcomes;
  const corrections = made.filter((_, n) => outcomes[n]?.status === "applied");
  return { corrections, failed: failed + made.length - corrections.length };
}

export type ReviewSave =
  | {
      readonly kind: "article";
      readonly article: CanonicalArticle;
      readonly corrections: Correction[];
    }
  | {
      readonly kind: "book";
      readonly book: Book;
      readonly articles: CanonicalArticle[];
      readonly skippedCount: number;
      /** Corrections per chapter article id (only chapters that have any). */
      readonly corrections: ReadonlyMap<string, Correction[]>;
    };

/** The reader's edits that could not be kept (their blocks can't be told
 * apart by their words); the review says so before anything saves. */
export class ReviewSaveError extends Error {
  constructor(readonly failed: number) {
    super(`${failed} change${failed === 1 ? "" : "s"} can't be saved reliably`);
  }
}

/**
 * What saving the document with these edits writes: the article (PDF as an
 * article, unchanged) or the book and its chapters, plus the corrections
 * the heading edits become. With NO_EDITS this is the default save.
 * Throws ReviewSaveError when a heading edit could not become a correction
 * that applies.
 */
export function buildReviewSave(
  doc: ReviewDocument,
  edits: ReviewEdits,
  meta: CorrectionMeta,
): ReviewSave {
  if (doc.kind === "pdf" && !doc.asBook) {
    const list = editsFor(edits, 0, () => true).map(({ block, edit }) => ({ block, edit }));
    const { corrections, failed } = headingCorrections(doc.article, list, meta);
    if (failed > 0) throw new ReviewSaveError(failed);
    return { kind: "article", article: doc.article, corrections };
  }
  if (doc.kind === "pdf") {
    const { plan } = pdfBookPlan(doc, edits);
    const split = splitPdfBook({
      article: doc.article,
      ...(doc.evidence !== undefined ? { evidence: doc.evidence } : {}),
      plan,
      addedAt: meta.createdAt,
    });
    const corrections = new Map<string, Correction[]>();
    let failed = 0;
    for (const chapter of split.chapters) {
      if (chapter.articleId === null) continue;
      const article = split.articles.find((a) => a.id === chapter.articleId)!;
      const list = editsFor(edits, 0, (b) => b >= chapter.offset && b < chapter.to).map(
        ({ block, edit }) => ({ block: block - chapter.offset, edit }),
      );
      if (list.length === 0) continue;
      const made = headingCorrections(article, list, meta);
      failed += made.failed;
      if (made.corrections.length > 0) corrections.set(article.id, made.corrections);
    }
    if (failed > 0) throw new ReviewSaveError(failed);
    // A PDF book always carries its chapter choice, defaults included:
    // Reprocessing divides the re-read PDF by it, so chapters keep their
    // identity even when a better ingest would default differently.
    return {
      kind: "book",
      book: split.book,
      articles: split.articles,
      skippedCount: split.skippedCount,
      corrections,
    };
  }
  // EPUB: chapters are the EPUB's own documents.
  const kept: CanonicalArticle[] = [];
  const corrections = new Map<string, Correction[]>();
  const choice: Extract<ChapterChoice, { kind: "epub" }>["chapters"][number][] = [];
  let failed = 0;
  doc.articles.forEach((article, d) => {
    const key = `a${d}`;
    const leftOut = edits.leftOut.has(key);
    const named = edits.chapterTitles.get(key)?.trim();
    const title = named !== undefined && named.length > 0 ? named : undefined;
    if (leftOut || title !== undefined) {
      choice.push({
        source: article.provenance.originalHtmlHash,
        ...(title !== undefined ? { title } : {}),
        ...(leftOut ? { leftOut: true } : {}),
      });
    }
    if (leftOut) return;
    const chapter: CanonicalArticle = {
      ...article,
      provenance: title !== undefined ? { ...article.provenance, title } : article.provenance,
      ingestionMeta:
        article.ingestionMeta !== undefined
          ? { ...article.ingestionMeta, chapterIndex: kept.length }
          : article.ingestionMeta,
    };
    kept.push(chapter);
    const list = editsFor(edits, d, () => true);
    if (list.length === 0) return;
    const made = headingCorrections(chapter, list, meta);
    failed += made.failed;
    if (made.corrections.length > 0) corrections.set(chapter.id, made.corrections);
  });
  if (failed > 0) throw new ReviewSaveError(failed);
  // The declared order stays as the EPUB gave it, minus the chapters left
  // out (with no edits, exactly the book as ingested).
  const leftOutIds = new Set(
    doc.articles.filter((_, d) => edits.leftOut.has(`a${d}`)).map((a) => a.id),
  );
  const book: Book = {
    ...doc.book,
    chapterArticleIds: doc.book.chapterArticleIds.filter((id) => !leftOutIds.has(id)),
    ...(choice.length > 0 ? { chapterChoice: { kind: "epub", chapters: choice } } : {}),
  };
  return {
    kind: "book",
    book,
    articles: kept,
    skippedCount: doc.book.skippedChapterCount,
    corrections,
  };
}

/** The heading edits on document `doc` whose block passes `inRange`. */
function editsFor(
  edits: ReviewEdits,
  doc: number,
  inRange: (block: number) => boolean,
): { block: number; edit: HeadingEdit }[] {
  const out: { block: number; edit: HeadingEdit }[] = [];
  for (const [key, edit] of edits.headings) {
    const [d, b] = key.split(":").map(Number) as [number, number];
    if (d === doc && inRange(b)) out.push({ block: b, edit });
  }
  return out;
}
