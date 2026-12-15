// src/reader/progressMeasure.ts
// Issue #206 — the page indicator's progress measures (CONTEXT.md
// "Progress measure"): which measures apply to what is open, what the
// indicator shows for each, and what its button is called. Pure — no DOM,
// no React; PageIndicator renders it and the settings panel names its
// options from it.
//
//   - page-in-chapter: "3 of 10" — the shipped indicator, and the fallback
//     whenever the chosen measure does not apply.
//   - chapter-in-book: "Chapter 3 of 12" — a book chapter only (a book of
//     one chapter has nothing to step through).
//   - book-progress: "27%" — the book's text read (bookTextProgress); for
//     an article that is not a book chapter, its own progress.
//   - pages-left: "7 pages left" / "1 page left" / "Last page" — exact page
//     counts only.
//
// Never a time remaining: reading time describes the text, not the reader.
//
// When the page count is not exact (a giant work paginated in windows) the
// page-in-chapter slot keeps its shipped percent of the chapter, and the
// pages-left measure does not apply. A plain article whose page count is
// not exact offers nothing to step through: its book progress would repeat
// that same percent.
import type { ProgressMeasure } from "../content/schema";
import { PROGRESS_MEASURES } from "../content/schema";

export const DEFAULT_PROGRESS_MEASURE: ProgressMeasure = "page-in-chapter";

/** What the open text offers the indicator. */
export interface ProgressMeasureContext {
  /** 1-based current page. */
  page: number;
  /** Total pages (the chapter's, or the article's). */
  pageTotal: number;
  /** The page count is the whole chapter's exact count. */
  exactPages: boolean;
  /** The chapter's own progress, [0, 1] — the percent shown when the page
   * count is not exact. */
  chapterProgress: number;
  /** The book progress, [0, 1] — for a plain article, its own progress. */
  bookProgress: number;
  /** The chapter's place in its book, when the open text is a book chapter. */
  chapter?: { ordinal: number; total: number };
}

/** Is the open text a chapter of a book with more than one chapter? */
function inBook(ctx: ProgressMeasureContext): boolean {
  return ctx.chapter !== undefined && ctx.chapter.total > 1 && ctx.chapter.ordinal > 0;
}

/** The measures that apply to the open text, in pressing order. Always
 * starts with page-in-chapter (the fallback). */
export function applicableMeasures(ctx: ProgressMeasureContext): ProgressMeasure[] {
  const book = inBook(ctx);
  return PROGRESS_MEASURES.filter((measure) => {
    switch (measure) {
      case "page-in-chapter":
        return true;
      case "chapter-in-book":
        return book;
      case "book-progress":
        return ctx.exactPages || book;
      case "pages-left":
        return ctx.exactPages;
    }
  });
}

/** The measure the indicator shows: the stored choice when it applies,
 * else page in chapter. Absence reads as page in chapter. */
export function effectiveMeasure(
  chosen: ProgressMeasure | undefined,
  ctx: ProgressMeasureContext,
): ProgressMeasure {
  const measure = chosen ?? DEFAULT_PROGRESS_MEASURE;
  return applicableMeasures(ctx).includes(measure) ? measure : DEFAULT_PROGRESS_MEASURE;
}

/** The measure a press moves to: the next applicable one, wrapping. */
export function nextMeasure(
  current: ProgressMeasure,
  ctx: ProgressMeasureContext,
): ProgressMeasure {
  const measures = applicableMeasures(ctx);
  const index = measures.indexOf(current);
  return measures[(index + 1) % measures.length] ?? DEFAULT_PROGRESS_MEASURE;
}

function numberFormat(): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(navigator.language);
  } catch {
    return new Intl.NumberFormat();
  }
}

function percentFormat(): Intl.NumberFormat {
  const options: Intl.NumberFormatOptions = { style: "percent", maximumFractionDigits: 0 };
  try {
    return new Intl.NumberFormat(navigator.language, options);
  } catch {
    return new Intl.NumberFormat(undefined, options);
  }
}

/** Book progress as a whole percent, rounded DOWN the way the library's
 * percentRead rounds it, so the two show the same figure (100% only at the
 * very end). */
function bookPercent(ratio: number): string {
  const clamped = Math.min(1, Math.max(0, ratio));
  return percentFormat().format(Math.floor(clamped * 100) / 100);
}

/** What the indicator shows for a measure (assumed applicable). */
export function measureText(measure: ProgressMeasure, ctx: ProgressMeasureContext): string {
  const nf = numberFormat();
  switch (measure) {
    case "page-in-chapter":
      return ctx.exactPages
        ? `${nf.format(ctx.page)} of ${nf.format(ctx.pageTotal)}`
        : percentFormat().format(ctx.chapterProgress); // the shipped rounding
    case "chapter-in-book":
      return ctx.chapter
        ? `Chapter ${nf.format(ctx.chapter.ordinal)} of ${nf.format(ctx.chapter.total)}`
        : "";
    case "book-progress":
      return bookPercent(ctx.bookProgress);
    case "pages-left": {
      const left = Math.max(0, ctx.pageTotal - ctx.page);
      if (left === 0) return "Last page";
      return `${nf.format(left)} ${left === 1 ? "page" : "pages"} left`;
    }
  }
}

/** What the indicator shows, spoken: the visible text with what it is of
 * (the visible text is always contained — label-in-name). */
function measureSpoken(measure: ProgressMeasure, ctx: ProgressMeasureContext): string {
  const text = measureText(measure, ctx);
  const book = inBook(ctx);
  switch (measure) {
    case "page-in-chapter":
      return ctx.exactPages ? `Page ${text}` : `${text} of this ${book ? "chapter" : "article"}`;
    case "chapter-in-book":
      return text;
    case "book-progress":
      return `${text} of the ${book ? "book" : "article"}`;
    case "pages-left":
      if (text === "Last page") return `Last page of this ${book ? "chapter" : "article"}`;
      return `${text} in this ${book ? "chapter" : "article"}`;
  }
}

/** The action a press performs, as the button says it. */
function showAction(measure: ProgressMeasure, ctx: ProgressMeasureContext): string {
  switch (measure) {
    case "page-in-chapter":
      return ctx.exactPages ? "Show page number" : "Show chapter progress";
    case "chapter-in-book":
      return "Show chapter number";
    case "book-progress":
      return inBook(ctx) ? "Show book progress" : "Show article progress";
    case "pages-left":
      return "Show pages left";
  }
}

/** The indicator button's accessible name: what it shows, then what the
 * next press does — "Chapter 3 of 12. Show book progress." */
export function indicatorAccessibleName(
  measure: ProgressMeasure,
  ctx: ProgressMeasureContext,
): string {
  return `${measureSpoken(measure, ctx)}. ${showAction(nextMeasure(measure, ctx), ctx)}.`;
}

/** The Settings options: each measure's label and an example of what the
 * indicator shows. */
export const PROGRESS_MEASURE_OPTIONS: ReadonlyArray<{
  id: ProgressMeasure;
  label: string;
  example: string;
}> = [
  { id: "page-in-chapter", label: "Page number", example: "3 of 10" },
  { id: "chapter-in-book", label: "Chapter in book", example: "Chapter 3 of 12" },
  { id: "book-progress", label: "Book progress", example: "27%" },
  { id: "pages-left", label: "Pages left in chapter", example: "7 pages left" },
];
