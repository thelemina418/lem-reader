// Issue #205 — the up-front overflow check's bookkeeping: which pages are
// known to fit (by content, so a correction that renumbers pages keeps the
// untouched ones verified), which hidden pages to lay out next, when the
// chapter counts as prepared, and the ordered check pass.
import { describe, expect, it } from "vitest";
import type { PageFragment } from "../../../src/pagination/types";
import {
  allPagesVerified,
  pageKey,
  pageKeys,
  preflightBatch,
  runPreflightChecks,
} from "../../../src/reader/pagePreflightModel";

function page(pageIndex: number, blockIndex: number, start = 0, end = 100): PageFragment {
  return {
    schemaVersion: 1,
    pageIndex,
    blocks: [{ blockIndex, startGrapheme: start, endGrapheme: end }],
  };
}

const pages = [page(0, 0), page(1, 1), page(2, 2), page(3, 3), page(4, 4)];

describe("pageKey", () => {
  it("names a page by its slices, independent of its page number", () => {
    expect(pageKey(page(0, 2), false)).toBe(pageKey(page(7, 2), false));
    expect(pageKey(page(0, 2, 0, 50), false)).not.toBe(pageKey(page(0, 2, 0, 60), false));
  });

  it("tells a work's first page (which shares the viewport with the chrome) apart", () => {
    expect(pageKey(page(0, 0), true)).not.toBe(pageKey(page(0, 0), false));
  });
});

describe("preflightBatch", () => {
  it("skips the page on screen and the chrome page, nearest pages first", () => {
    const layout = { currentIdx: 2, firstPageHasChrome: true };
    expect(preflightBatch(pages, new Set(), layout)).toEqual([3, 4, 1]);
  });

  it("checks page 1 off screen when it carries no chrome", () => {
    const layout = { currentIdx: 2, firstPageHasChrome: false };
    expect(preflightBatch(pages, new Set(), layout)).toEqual([3, 4, 0, 1]);
  });

  it("leaves out verified pages and caps the batch", () => {
    const layout = { currentIdx: 0, firstPageHasChrome: true };
    const keys = pageKeys(pages, layout);
    expect(preflightBatch(pages, new Set([keys[1]!, keys[3]!]), layout)).toEqual([2, 4]);
    expect(preflightBatch(pages, new Set(), layout, 2)).toEqual([1, 2]);
  });
});

describe("allPagesVerified", () => {
  it("needs the page on screen and every other page", () => {
    const layout = { currentIdx: 0, firstPageHasChrome: true };
    const keys = pageKeys(pages, layout);
    expect(allPagesVerified(pages, new Set(keys.slice(1)), layout)).toBe(false);
    expect(allPagesVerified(pages, new Set(keys), layout)).toBe(true);
  });

  it("leaves an off-screen chrome page to the live guard", () => {
    const layout = { currentIdx: 3, firstPageHasChrome: true };
    const keys = pageKeys(pages, layout);
    expect(allPagesVerified(pages, new Set(keys.slice(1)), layout)).toBe(true);
  });

  it("keeps untouched pages verified across a correction that renumbers them", () => {
    const layout = { currentIdx: 0, firstPageHasChrome: false };
    const verified = new Set(pageKeys(pages, layout));
    // Page 2 splits in two: pages 3 and 4 move to indices 4 and 5.
    const corrected = [
      page(0, 0),
      page(1, 1),
      page(2, 2, 0, 50),
      page(3, 2, 50, 100),
      page(4, 3),
      page(5, 4),
    ];
    expect(preflightBatch(corrected, verified, layout)).toEqual([2, 3]);
  });
});

describe("runPreflightChecks", () => {
  const el = (i: number) => ({ dataset: { i: String(i) } }) as unknown as HTMLElement;

  it("verifies every laid-out page that fits, in page order", () => {
    const outcome = runPreflightChecks([3, 1, 2], el, () => null);
    expect(outcome).toEqual({ kind: "verified", verified: [1, 2, 3] });
  });

  it("stops at the first overflow with the corrected pages", () => {
    const fixed = [page(0, 0), page(1, 1)];
    const outcome = runPreflightChecks([1, 2, 3], el, (i) => (i === 2 ? fixed : null));
    expect(outcome).toEqual({ kind: "corrected", verified: [1], correctedIndex: 2, pages: fixed });
  });

  it("reports a page that cannot be laid out", () => {
    const outcome = runPreflightChecks([1, 2], el, (i) => (i === 2 ? [] : null));
    expect(outcome).toEqual({ kind: "fallback", verified: [1], failedIndex: 2 });
  });

  it("skips a page without a laid-out copy", () => {
    const outcome = runPreflightChecks(
      [1, 2],
      (i) => (i === 1 ? null : el(i)),
      () => null,
    );
    expect(outcome).toEqual({ kind: "verified", verified: [2] });
  });
});
