// src/reader/pagePreflight.ts
// Issue #205 — check every page for overflow UP FRONT, while the chapter is
// still behind its loading state, instead of the post-render overflow guard
// discovering each page's overflow the first time the reader turns to it.
//
// The live guard (PaginatedSurface) still owns the page on screen; this
// module owns the bookkeeping for the pages that are not: which pages are
// known to fit (by content, so an overflow correction that renumbers pages
// keeps every untouched page verified), which to lay out next, and the
// ordered check pass over the hidden copies (PagePreflight.tsx renders
// them). A page's fit depends only on its slices and the page geometry, and
// page 1 of a work also carries the article-start chrome — so the key names
// that case apart. Geometry changes re-paginate, and the surface clears the
// verified set with them.
import type { PageFragment } from "../pagination/types";

/** Hidden pages laid out per pass: small enough that one pass stays a short
 * task on long chapters, large enough that a typical chapter needs a frame
 * or two. */
export const PREFLIGHT_BATCH_SIZE = 8;

/** The content identity of a page: its ordered source slices, plus whether
 * it is a work's first page (which shares the viewport with the chrome). */
export function pageKey(page: PageFragment, firstWithChrome: boolean): string {
  let key = firstWithChrome ? "1|" : "0|";
  for (const entry of page.blocks) {
    key += `${entry.footnoteIndex ?? ""}:${entry.blockIndex}:${entry.startGrapheme}:${entry.endGrapheme},`;
  }
  return key;
}

export interface PreflightLayout {
  /** The page shown on screen — the live guard checks it in place. */
  currentIdx: number;
  /** Page 1 shares the viewport with the article-start chrome: it is checked
   * live when shown (a hidden copy cannot reproduce the chrome's box). */
  firstPageHasChrome: boolean;
}

/** Keys for every page, in order. */
export function pageKeys(pages: readonly PageFragment[], layout: PreflightLayout): string[] {
  return pages.map((page, i) => pageKey(page, i === 0 && layout.firstPageHasChrome));
}

/** Pages still to check off screen, in reading order (the pages nearest the
 * reader first — after the current page, then before it), at most `max`. */
export function preflightBatch(
  pages: readonly PageFragment[],
  verified: ReadonlySet<string>,
  layout: PreflightLayout,
  max: number = PREFLIGHT_BATCH_SIZE,
): number[] {
  const keys = pageKeys(pages, layout);
  const order: number[] = [];
  for (let i = layout.currentIdx + 1; i < pages.length; i++) order.push(i);
  for (let i = 0; i < Math.min(layout.currentIdx, pages.length); i++) order.push(i);
  const batch: number[] = [];
  for (const i of order) {
    if (i === 0 && layout.firstPageHasChrome) continue;
    if (verified.has(keys[i]!)) continue;
    batch.push(i);
    if (batch.length >= max) break;
  }
  return batch;
}

/**
 * True when nothing is left to check: the current page passed the live
 * guard and every other page passed off screen. A chrome-bearing page 1
 * that is not on screen is the one page left to the live guard.
 */
export function allPagesVerified(
  pages: readonly PageFragment[],
  verified: ReadonlySet<string>,
  layout: PreflightLayout,
): boolean {
  const keys = pageKeys(pages, layout);
  return keys.every(
    (key, i) =>
      verified.has(key) || (i === 0 && layout.firstPageHasChrome && layout.currentIdx !== 0),
  );
}

export type PreflightOutcome =
  /** Every laid-out page fits. */
  | { kind: "verified"; verified: number[] }
  /** A page overflowed; `pages` is the corrected set (renumbered). Pages
   * checked before it fit; the rest wait for the next pass. */
  | { kind: "corrected"; verified: number[]; correctedIndex: number; pages: PageFragment[] }
  /** A page cannot be laid out at all (the guard emitted dom-fallback). */
  | { kind: "fallback"; verified: number[]; failedIndex: number };

/**
 * The ordered check pass over the laid-out hidden pages. `check` is the
 * overflow guard bound to one hidden page: null = fits, a page set = the
 * correction, [] = fallback. A page without a laid-out element is skipped
 * (it stays unverified for the next pass).
 */
export function runPreflightChecks(
  indices: readonly number[],
  elementFor: (index: number) => HTMLElement | null,
  check: (index: number, fragmentEl: HTMLElement) => PageFragment[] | null,
): PreflightOutcome {
  const verified: number[] = [];
  for (const index of [...indices].sort((a, b) => a - b)) {
    const el = elementFor(index);
    if (!el) continue;
    const result = check(index, el);
    if (result === null) {
      verified.push(index);
      continue;
    }
    if (result.length === 0) return { kind: "fallback", verified, failedIndex: index };
    return { kind: "corrected", verified, correctedIndex: index, pages: result };
  }
  return { kind: "verified", verified };
}
