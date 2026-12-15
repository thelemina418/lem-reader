// tests/e2e/pagination/chapter-prepared-turns.spec.ts
// Issue #205 — a chapter is prepared completely before page 1 shows: every
// page is laid out and checked for overflow up front (off screen, behind
// the loading state), so turning pages within the chapter does no layout
// work — no repagination, no overflow split, no live overflow read. The
// opt-in pagination trail is the evidence: after the open settles, every
// turn's guard pass reads "page verified up front", and the only
// publications are the turns themselves.
import { expect, test, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { prepareFreshPage } from "../portability/_portability";
import {
  attachPaginationTrail,
  enablePaginationTrail,
  readPagination,
  readPaginationTrail,
  waitForPageSettled,
  waitForPaginationSettled,
} from "./_harness";

test.beforeEach(async ({ page }) => {
  await enablePaginationTrail(page);
  await prepareFreshPage(page);
  await seedChapterBook(page);
  await page.setViewportSize({ width: 360, height: 640 });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await attachPaginationTrail(page);
});

async function trailSeq(page: Page): Promise<number> {
  const trail = await readPaginationTrail(page);
  expect(trail?.recording, "the trail must be recording").toBe(true);
  return trail!.events.at(-1)?.seq ?? 0;
}

test("turning through a prepared chapter does no repagination, overflow split or layout read", async ({
  page,
}) => {
  const chapter = CHAPTER_BOOK_CHAPTERS[1]!;
  await page.goto(`${BASE}/#/article/${chapter.id}`);
  await expect(page.getByRole("heading", { level: 1, name: chapter.provenance.title })).toBeVisible(
    { timeout: 10_000 },
  );
  const settled = await waitForPaginationSettled(page);
  expect(settled.pagesLength).toBeGreaterThan(3);
  // Prepared means uncovered: the loading state has handed over to page 1.
  await expect(page.locator(".reader-cover")).toHaveCount(0);
  const mark = await trailSeq(page);

  const pagesLength = (await readPagination(page))!.pagesLength;
  for (let idx = 1; idx < pagesLength; idx++) {
    await page.keyboard.press("ArrowRight");
    await waitForPageSettled(page, idx);
  }
  for (let idx = pagesLength - 2; idx >= 0; idx--) {
    await page.keyboard.press("ArrowLeft");
    await waitForPageSettled(page, idx);
  }

  const trail = await readPaginationTrail(page);
  const after = trail!.events.filter((e) => e.seq > mark && e.articleId === chapter.id);
  expect(after.filter((e) => e.kind === "overflow-correction")).toEqual([]);
  const publications = after.filter((e) => e.kind === "publication");
  expect(publications.length).toBe((pagesLength - 1) * 2);
  expect(publications.every((e) => e.cause === "turn")).toBe(true);
  const checks = after.filter((e) => e.kind === "overflow-check");
  expect(checks.length).toBeGreaterThanOrEqual((pagesLength - 1) * 2);
  // Page 1 carries the article-start chrome; every page was verified before
  // the reader reached it, page 1 included (checked live while covered).
  expect(checks.every((e) => e.note === "page verified up front — no layout read")).toBe(true);
  expect((await readPagination(page))!.pagesLength).toBe(pagesLength);
});
