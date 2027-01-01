// tests/e2e/annotations/highlights-and-notes.spec.ts
// Highlights and notes in the margin (CONTEXT.md "Highlights and notes",
// "Highlight stepping"; ADR 0025). The pure rules (dock band, search,
// you-are-here, stepping) are pinned in
// tests/unit/annotations/highlightsAndNotesModel.test.ts; these specs prove the
// real-DOM wiring:
//   - it docks in the margin band without moving the reading column, is a
//     labelled region (not a modal), and is remembered as a device setting;
//   - a row brings its passage into view while focus stays in the list;
//   - search narrows rows and marks the match;
//   - ] / [ step between highlights from the reading, landing on the mark;
//   - Escape closes it; a too-narrow window hides it and wider brings it back.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithTextAsync,
  switchMode,
  drawerTrigger,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.use({ viewport: { width: 1600, height: 900 } });

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

const panel = (page: Page) => page.getByRole("complementary", { name: /Highlights and notes/ });

async function columnBox(page: Page) {
  return page.evaluate(() => {
    const body = Array.from(document.querySelectorAll<HTMLElement>(".article-body")).find(
      (el) => !el.closest(".article-body-measurement"),
    )!;
    const r = body.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

/** The stored device setting (the settings row in IndexedDB). */
async function dockedSetting(page: Page): Promise<boolean | undefined> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const row = await new Promise<unknown>((resolve, reject) => {
        const get = db.transaction("settings").objectStore("settings").get("reader-prefs");
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
      return (row as { value?: { highlightsAndNotesDocked?: boolean } } | undefined)?.value
        ?.highlightsAndNotesDocked;
    } finally {
      db.close();
    }
  });
}

/** Three highlights on separate blocks, in scrolling mode (every block is
 *  selectable without page walking). */
async function threeHighlights(page: Page): Promise<string[]> {
  await openArticle(page, FIXTURE);
  await switchMode(page);
  const used: number[] = [];
  for (let i = 0; i < 3; i++) {
    const block = await findFirstBlockWithTextAsync(page, used, 40);
    expect(block).not.toBe(-1);
    used.push(block);
    expect(await selectRangeInBlock(page, block, 0, 24)).toBeTruthy();
    await page
      .locator(".selection-toolbar")
      .getByRole("button", { name: /^Slot 1/ })
      .click();
    await expect(page.locator("mark.highlight")).toHaveCount(i + 1);
  }
  return page
    .locator("article.article-body mark.highlight[data-highlight-id]")
    .evaluateAll((marks) => [
      ...new Set(marks.map((m) => (m as HTMLElement).dataset.highlightId!)),
    ]);
}

test("docks in the margin without moving the reading column, and is remembered", async ({
  page,
}) => {
  await threeHighlights(page);
  const before = await columnBox(page);
  await drawerTrigger(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(drawerTrigger(page)).toHaveAttribute("aria-expanded", "true");
  // Not a modal: no dialog, the reading stays usable.
  await expect(page.locator("dialog.annotations-drawer")).not.toBeVisible();
  expect(await columnBox(page)).toEqual(before);
  // Beside the column, never over it.
  const box = (await panel(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(before.x + before.width);
  await expect(panel(page).locator(".hn-entry")).toHaveCount(3);

  // A device setting: it is still docked after a reload.
  await expect.poll(() => dockedSetting(page)).toBe(true);
  await page.reload();
  await expect(panel(page)).toBeVisible();

  const axe = await new AxeBuilder({ page }).include(".hn-panel").analyze();
  expect(axe.violations).toEqual([]);
});

test("a row brings its passage into view and focus stays in the list", async ({ page }) => {
  const ids = await threeHighlights(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await drawerTrigger(page).click();
  const first = panel(page).locator(`.hn-entry[data-highlight-id="${ids[0]}"]`);
  await first.locator(".hn-jump").click();
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(first.locator(".hn-jump")).toBeFocused();
  await expect(async () => {
    const onScreen = await page.evaluate((id) => {
      const mark = document.querySelector<HTMLElement>(
        `article.article-body mark.highlight[data-highlight-id="${id}"]`,
      );
      const r = mark?.getBoundingClientRect();
      return !!r && r.bottom > 0 && r.top < window.innerHeight;
    }, ids[0]);
    expect(onScreen).toBe(true);
  }).toPass({ timeout: 3000 });
  // Arrows study entry after entry without leaving the list.
  await page.keyboard.press("ArrowDown");
  await expect(
    panel(page).locator(`.hn-entry[data-highlight-id="${ids[1]}"] .hn-jump`),
  ).toBeFocused();
});

test("search narrows the rows and marks the match; Escape clears it first", async ({ page }) => {
  await threeHighlights(page);
  await drawerTrigger(page).click();
  const firstQuote = (await panel(page).locator(".hn-quote").first().innerText()).trim();
  const word = firstQuote
    .split(/\s+/)
    .find((w) => w.length >= 5)!
    .replace(/[^\p{L}]/gu, "");
  await panel(page).getByRole("button", { name: "Search", exact: true }).click();
  const search = panel(page).getByRole("searchbox", { name: "Search highlights and notes" });
  await search.fill(word);
  await expect(panel(page).locator(".hn-entry").first().locator(".hn-match").first()).toHaveText(
    new RegExp(word, "i"),
  );
  await search.fill("zzqnomatchzzq");
  await expect(panel(page).locator(".hn-entry")).toHaveCount(0);
  await expect(panel(page)).toContainText("No highlights match.");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator(".hn-entry")).toHaveCount(3);
  // A second Escape closes the panel.
  await search.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("] and [ step between highlights from the reading, landing on the mark", async ({ page }) => {
  const ids = await threeHighlights(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator("article.article-body").first().focus();
  await page.keyboard.press("]");
  await expect(page.locator(`#hl-${ids[0]}`)).toBeFocused();
  await page.keyboard.press("]");
  await expect(page.locator(`#hl-${ids[1]}`)).toBeFocused();
  await page.keyboard.press("[");
  await expect(page.locator(`#hl-${ids[0]}`)).toBeFocused();
});

test("A moves into the panel; F6 returns to the reading", async ({ page }) => {
  await threeHighlights(page);
  await page.locator("article.article-body").first().focus();
  await page.keyboard.press("a");
  await expect(panel(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest(".hn-panel")))
    .toBe(true);
  await page.keyboard.press("F6");
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest(".hn-panel")))
    .toBe(false);
});

test("a too-narrow window hides it quietly; room brings it back", async ({ page }) => {
  await threeHighlights(page);
  await drawerTrigger(page).click();
  await expect(panel(page)).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(panel(page)).toHaveCount(0);
  // Never turned into a sheet uninvited.
  await expect(page.locator("dialog.annotations-drawer")).not.toBeVisible();
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(panel(page)).toBeVisible();
});
