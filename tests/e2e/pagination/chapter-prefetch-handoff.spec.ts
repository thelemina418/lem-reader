// tests/e2e/pagination/chapter-prefetch-handoff.spec.ts
// Issue #205 — from the last three pages of a book chapter the next chapter
// is prepared ahead (read in idle time, its first pages measured off
// screen), so turning past the chapter's end opens it without a loading
// state: no loading card, no "Opening…" announcement, no loading route — and
// its first pages come from the prepared measurement (no measurement pass of
// its own).
import { expect, test, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { prepareFreshPage } from "../portability/_portability";
import { readPagination, waitForPageSettled, waitForPaginationSettled } from "./_harness";

type Prefetch = { kept: () => string[]; prepared: (id: string) => boolean };

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedChapterBook(page);
  await page.setViewportSize({ width: 360, height: 640 });
});

/** Record, from now on, any loading state the reader shows. */
async function watchForLoading(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __loadingSeen: string[] };
    w.__loadingSeen = [];
    const check = () => {
      if (document.querySelector(".reader-loading-card")) w.__loadingSeen.push("card");
      for (const region of document.querySelectorAll('[role="status"]')) {
        if (region.textContent?.startsWith("Opening")) w.__loadingSeen.push(region.textContent);
      }
    };
    new MutationObserver(check).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
}

test("turning past a chapter's end after reaching its last pages shows no loader", async ({
  page,
}) => {
  const [first, second] = CHAPTER_BOOK_CHAPTERS;
  await page.goto(`${BASE}/#/article/${first!.id}`);
  const settled = await waitForPaginationSettled(page);
  expect(settled.pagesLength).toBeGreaterThan(3);
  // Nothing is prepared while the reader is far from the chapter's end.
  const prefetch = () =>
    page.evaluate((id) => {
      const hook = (window as unknown as { __lemChapterPrefetch?: Prefetch }).__lemChapterPrefetch;
      return { kept: hook?.kept() ?? [], prepared: hook?.prepared(id) ?? false };
    }, second!.id);
  expect((await prefetch()).kept).not.toContain(second!.id);

  for (let idx = 1; idx < settled.pagesLength; idx++) {
    await page.keyboard.press("ArrowRight");
    await waitForPageSettled(page, idx);
  }
  await expect.poll(async () => (await prefetch()).prepared, { timeout: 10_000 }).toBe(true);

  await watchForLoading(page);
  // DEV: the constraints object of the last committed measurement pass.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__constraintsBefore = w.__lemLastTrustedConstraints;
  });
  await page.keyboard.press("ArrowRight");
  await page.waitForURL(new RegExp(`#/article/${second!.id}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: second!.provenance.title }),
  ).toBeVisible();
  await waitForPaginationSettled(page);
  await expect(page.locator(".reader-cover")).toHaveCount(0);
  // Past the card's delay: it never appeared, and nothing announced a load.
  await page.waitForTimeout(400);
  expect(
    await page.evaluate(() => (window as unknown as { __loadingSeen: string[] }).__loadingSeen),
  ).toEqual([]);
  // The arriving chapter opens at its start, on its own pages — laid out
  // from the prepared measurement: no measurement pass committed since.
  const after = (await readPagination(page))!;
  expect(after.currentPageIdx).toBe(0);
  expect(
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return w.__constraintsBefore === w.__lemLastTrustedConstraints;
    }),
  ).toBe(true);
  // The previous chapter stays kept (a turn back reads nothing either).
  expect((await prefetch()).kept).toContain(first!.id);
});
