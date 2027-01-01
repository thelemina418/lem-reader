// Bookmarks (CONTEXT.md; docs/specs/study-and-review.md, batch 3): S marks the
// reader's place, a small mark shows beside the block, and Highlights and
// notes lists it. A second S on the same block opens its note.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { prepareFreshPage } from "../portability/_portability";
import { waitForPaginationSettled } from "../pagination/_harness";
import {
  announcementRegion,
  drawerTrigger,
  openArticle,
  SHEET_VIEWPORT,
  switchMode,
  turnToPage,
  waitForReadingSurface,
  wipeDatabase,
} from "./_fixtures";

const FIXTURE = "essay-long-form";

const marks = (page: Page) => page.locator(".bookmark-mark:visible");
const editor = (page: Page) => page.getByRole("dialog", { name: "Bookmark", exact: true });
const note = (page: Page) => editor(page).getByRole("textbox");
const entry = (page: Page) => page.locator(".hn-entry[data-bookmark-id]");

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

for (const mode of ["pages", "scrolling"] as const) {
  test(`${mode}: S marks the place beside its block, again opens its note`, async ({ page }) => {
    await openArticle(page, FIXTURE);
    if (mode === "scrolling") await switchMode(page);
    await page.keyboard.press("s");
    await expect(marks(page)).toHaveCount(1);
    await expect(announcementRegion(page)).toContainText("Bookmark added");
    const text = (await page.locator(".article-body:visible").first().boundingBox())!;
    const mark = (await marks(page).boundingBox())!;
    expect(mark.x + mark.width).toBeLessThanOrEqual(text.x);

    await page.keyboard.press("s");
    await expect(note(page)).toBeFocused();
    await page.keyboard.type("Start again here");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toBeHidden();
    await expect(marks(page)).toHaveAttribute("title", "Start again here");

    await page.reload();
    await waitForReadingSurface(page);
    await expect(marks(page)).toHaveCount(1);
    await marks(page).click();
    await expect(note(page)).toHaveValue("Start again here");
    await editor(page).getByRole("button", { name: "Remove bookmark" }).click();
    await expect(marks(page)).toHaveCount(0);
    await expect(announcementRegion(page)).toContainText("Bookmark removed");
  });
}

test("in block mode S marks the current block", async ({ page }) => {
  await openArticle(page, FIXTURE);
  await page.keyboard.press("b");
  await page.keyboard.press("ArrowDown");
  const current = page.locator("[data-block-current]");
  const before = (await current.boundingBox())!;
  await page.keyboard.press("s");
  const mark = (await marks(page).boundingBox())!;
  expect(mark.y).toBeGreaterThanOrEqual(before.y - 6);
  expect(mark.y).toBeLessThan(before.y + 30);
  // Marking it moves nothing.
  expect(await current.boundingBox()).toEqual(before);
});

test("the panel lists bookmarks, filters to them and goes back to one", async ({ page }) => {
  await openArticle(page, FIXTURE);
  await page.keyboard.press("s");
  await expect(marks(page)).toHaveCount(1);
  await turnToPage(page, 2);
  await expect(marks(page)).toHaveCount(0);
  await drawerTrigger(page).click();
  await expect(entry(page)).toHaveCount(1);
  await page.locator(".hn-panel").getByRole("button", { name: "Bookmark this place" }).click();
  await expect(entry(page)).toHaveCount(2);
  await expect(marks(page)).toHaveCount(1);

  const only = page.locator(".hn-panel").getByRole("button", { name: "Bookmarks, 2" });
  await only.click();
  await expect(only).toHaveAttribute("aria-pressed", "true");
  await expect(entry(page)).toHaveCount(2);

  // Going back to the first one shows its mark on its own page.
  const id = await entry(page).first().getAttribute("data-bookmark-id");
  await entry(page).first().locator(".hn-jump").click();
  await expect(marks(page)).toHaveAttribute("data-bookmark-id", id!);
  // The list keeps focus; D removes a bookmark that has no note.
  await expect(entry(page).first().locator(".hn-jump")).toBeFocused();
  await page.keyboard.press("d");
  await expect(entry(page)).toHaveCount(1);
  await expect(marks(page)).toHaveCount(0);

  // One with a note opens it first.
  await entry(page)
    .getByRole("button", { name: /^Edit bookmark/ })
    .click();
  await page.keyboard.type("Keep");
  await editor(page).getByRole("button", { name: "Done" }).click();
  await expect(entry(page)).toContainText("Keep");
  await entry(page).locator(".hn-jump").focus();
  await page.keyboard.press("Delete");
  await expect(note(page)).toHaveValue("Keep");
});

test("from the sheet, going to a bookmark closes it and focuses the block", async ({ page }) => {
  await page.setViewportSize(SHEET_VIEWPORT);
  await openArticle(page, FIXTURE);
  await page.keyboard.press("s");
  await turnToPage(page, 2);
  await drawerTrigger(page).click();
  await entry(page).locator(".hn-jump").click();
  await expect(page.locator(".hn-panel")).toBeHidden();
  await expect(marks(page)).toHaveCount(1);
  await expect(page.locator("[data-block-index]:focus, [data-block-index] :focus")).toHaveCount(1);
});

test("a book lists every chapter's bookmarks, and goes to one in another chapter", async ({
  page,
}) => {
  const [here, there] = CHAPTER_BOOK_CHAPTERS;
  await prepareFreshPage(page);
  await seedChapterBook(page);
  await page.goto(`${BASE}/#/article/${there!.id}`);
  await waitForPaginationSettled(page);
  await turnToPage(page, 2);
  await page.keyboard.press("s");
  await expect(marks(page)).toHaveCount(1);
  const id = await marks(page).getAttribute("data-bookmark-id");

  await page.goto(`${BASE}/#/article/${here!.id}`);
  await waitForPaginationSettled(page);
  await expect(marks(page)).toHaveCount(0);
  await drawerTrigger(page).click();
  const panel = page.locator(".hn-panel");
  await panel.getByRole("button", { name: /Choose a chapter/ }).click();
  await panel.getByRole("button", { name: /^Whole book/ }).click();
  await expect(entry(page)).toHaveCount(1);
  await entry(page).locator(".hn-jump").click();
  await expect(marks(page)).toHaveAttribute("data-bookmark-id", id!);
  await expect(page).toHaveURL(new RegExp(`#/article/${there!.id}$`));
});

test("a bookmark remembers its block by the words that open it", async ({ page }) => {
  await openArticle(page, FIXTURE);
  await page.keyboard.press("s");
  await expect(marks(page)).toHaveCount(1);
  const [stored] = await page.evaluate(
    () =>
      new Promise<{ quote: { exact: string }; note: string }[]>((resolve, reject) => {
        const open = indexedDB.open("lem-reader");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("bookmarks").objectStore("bookmarks").getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result);
          };
        };
      }),
  );
  expect(stored!.note).toBe("");
  expect(stored!.quote.exact.length).toBeLessThanOrEqual(160);
  expect(stored!.quote.exact).toMatch(/^In January 2026/);
});
