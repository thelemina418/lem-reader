// tests/e2e/pagination/chapter-open-single-pass.spec.ts
// Issue #204 — opening a book chapter measures and paginates ONCE unless
// something actually changes. Before the fix, the settings effect's first
// run queued a second, identical measurement 400 ms after open; its new
// trusted view re-ran pagination (a `repagination` publication with no
// settings change) and dropped the overflow guard's corrections exactly when
// the reader started turning. The opt-in pagination trail is the evidence.
import { expect, test, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { prepareFreshPage } from "../portability/_portability";
import {
  attachPaginationTrail,
  enablePaginationTrail,
  readPagination,
  readPaginationTrail,
  waitForPaginationSettled,
} from "./_harness";

/** Comfortably past the 400 ms trigger debounce plus a measurement pass. */
const QUIET_MS = 1_500;

test.beforeEach(async ({ page }) => {
  await enablePaginationTrail(page);
  await prepareFreshPage(page);
  await seedChapterBook(page);
  await page.setViewportSize({ width: 360, height: 640 });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await attachPaginationTrail(page);
});

async function publicationsFor(page: Page, articleId: string) {
  const trail = await readPaginationTrail(page);
  expect(trail?.recording, "the trail must be recording").toBe(true);
  return trail!.events.filter((e) => e.kind === "publication" && e.articleId === articleId);
}

test("opening a chapter publishes one initial pagination and no spurious repagination", async ({
  page,
}) => {
  const chapter = CHAPTER_BOOK_CHAPTERS[1]!;
  await page.goto(`${BASE}/#/article/${chapter.id}`);
  await expect(page.getByRole("heading", { level: 1, name: chapter.provenance.title })).toBeVisible(
    { timeout: 10_000 },
  );
  const settled = await waitForPaginationSettled(page);
  expect(settled.pagesLength).toBeGreaterThan(3);
  await page.waitForTimeout(QUIET_MS);

  const causes = (await publicationsFor(page, chapter.id)).map((e) => e.cause);
  expect(causes.filter((c) => c === "initial" || c === "scope-change")).toHaveLength(1);
  expect(causes).not.toContain("repagination");
  // Nothing changed, so the settled publication is still the open's.
  expect((await readPagination(page))?.publicationSeq).toBe(settled.publicationSeq);
});

test("changing to another chapter in-app is also a single pass", async ({ page }) => {
  const [first, second] = CHAPTER_BOOK_CHAPTERS;
  await page.goto(`${BASE}/#/article/${first!.id}`);
  await waitForPaginationSettled(page);
  await page.waitForTimeout(QUIET_MS);
  // In-app route change (the reader view persists; the surface remounts for
  // the new chapter) — the chapter-change path the issue reports.
  await page.evaluate((id) => {
    window.location.hash = `#/article/${id}`;
  }, second!.id);
  await expect(page.getByRole("heading", { level: 1, name: second!.provenance.title })).toBeVisible(
    { timeout: 10_000 },
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          ((window as unknown as Record<string, unknown>).__lemPagination as { articleId?: string })
            ?.articleId,
      ),
    )
    .toBe(second!.id);
  const settled = await waitForPaginationSettled(page);
  await page.waitForTimeout(QUIET_MS);
  const causes = (await publicationsFor(page, second!.id)).map((e) => e.cause);
  expect(causes).not.toContain("repagination");
  expect((await readPagination(page))?.publicationSeq).toBe(settled.publicationSeq);
});
