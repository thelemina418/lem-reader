// Skipped sections (CONTEXT.md; docs/specs/study-and-review.md, batch 3):
// while adjusting, X leaves words out of the middle of a highlight. It stays
// one highlight; the words stay readable, unfilled; copies say "…".
import { test, expect, type Page } from "@playwright/test";
import {
  findFirstBlockWithText,
  highlightControls,
  openArticle,
  selectRangeInBlock,
  switchMode,
  wipeDatabase,
} from "./_fixtures";

const FIXTURE = "essay-long-form";

interface Row {
  quote: { exact: string };
  skips?: { start: number; end: number }[];
}

async function row(page: Page): Promise<Row> {
  return page.evaluate(
    () =>
      new Promise<Row>((resolve, reject) => {
        const open = indexedDB.open("lem-reader");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("highlights").objectStore("highlights").getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result[0] as Row);
          };
        };
      }),
  );
}

async function adjustNewHighlight(page: Page): Promise<void> {
  const block = await findFirstBlockWithText(page, 90);
  await selectRangeInBlock(page, block, 0, 70);
  await page.keyboard.press("h");
  await page.locator("mark.highlight").first().click();
  await highlightControls(page)
    .getByRole("button", { name: "Adjust highlight", exact: true })
    .click();
  await expect(page.getByRole("slider", { name: "End of highlight" })).toBeFocused();
}

const skipped = (page: Page) =>
  page.locator(
    ".article-body:not(.article-body-measurement) .highlight-skip, .page-fragment .highlight-skip",
  );

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

for (const mode of ["pages", "scrolling"] as const) {
  test(`${mode}: X skips words, which stay readable and survive a reload`, async ({ page }) => {
    await openArticle(page, FIXTURE);
    if (mode === "scrolling") await switchMode(page);
    await adjustNewHighlight(page);
    const bar = page.getByRole("group", { name: "Adjusting highlight" });

    await page.keyboard.press("x");
    const end = page.getByRole("slider", { name: "End of skipped words" });
    await expect(end).toBeFocused();
    await expect(bar.getByRole("button", { name: "Include again" })).toBeVisible();
    await expect(skipped(page)).toHaveCount(1);
    const oneWord = (await skipped(page).textContent())!.trim();
    await page.keyboard.press("ArrowRight");
    await expect(skipped(page)).not.toHaveText(oneWord);
    const words = (await skipped(page).textContent())!.trim();
    expect(words.startsWith(`${oneWord} `)).toBe(true);

    // The handles sit on the skipped words' own edges.
    const box = (await skipped(page).boundingBox())!;
    const grip = (await end.boundingBox())!;
    expect(grip.y).toBeGreaterThanOrEqual(box.y - 2);
    expect(grip.y).toBeLessThanOrEqual(box.y + box.height);

    await page.keyboard.press("Enter");
    await expect(bar).toBeHidden();
    await expect.poll(async () => (await row(page)).skips?.length).toBe(1);
    const saved = await row(page);
    const { start, end: to } = saved.skips![0]!;
    expect(saved.quote.exact.slice(start, to)).toBe(words);

    await page.reload();
    await expect(skipped(page)).toHaveText(new RegExp(words));
    const mark = page.locator("mark.highlight").first();
    const fill = (el: Element) => getComputedStyle(el).backgroundColor;
    expect(await skipped(page).evaluate(fill)).toBe("rgba(0, 0, 0, 0)");
    expect(await mark.evaluate(fill)).not.toBe("rgba(0, 0, 0, 0)");
    // One DOM id, whatever number of pieces.
    expect(await page.locator('[id^="hl-"]').count()).toBe(1);

    // The panel writes the passage out with "…" where the words were.
    await page.getByRole("button", { name: /^Highlights and notes/ }).click();
    const entry = page.locator(".hn-panel .drawer-entry").first();
    await expect(entry).toContainText(" … ");
    await expect(entry).not.toContainText(words);
  });
}

test("Delete on a skipped section's handle includes the words again; Escape undoes everything", async ({
  page,
}) => {
  await openArticle(page, FIXTURE);
  await adjustNewHighlight(page);
  await page.keyboard.press("x");
  await expect(skipped(page)).toHaveCount(1);
  await page.keyboard.press("x");
  await expect(skipped(page)).toHaveCount(2);
  await page.keyboard.press("Delete");
  await expect(skipped(page)).toHaveCount(1);
  await expect(page.getByRole("slider", { name: "End of highlight" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(skipped(page)).toHaveCount(0);
  expect((await row(page)).skips).toBeUndefined();
});
