// tests/e2e/annotations/panel-keys.spec.ts
// CONTEXT.md "Annotation panel" / "Slot tap" — the panel's plain keys in a
// real engine: a slot's digit applies the slot and the panel stays open; A
// closes the panel and starts adjusting in the reading; D deletes. The key
// rules (text fields, the delete confirmation, absent buttons, repeats) are
// pinned in tests/unit/annotations/panel-keys.test.tsx.
//
// Also the slot-name label's paint order: it floats below the pill row, over
// the tags line, and must paint above the tag chips rather than under them.
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  FIXTURES,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  modeToggle,
  switchMode,
  wipeDatabase,
  highlightControls,
  countHighlightsInDexie,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

async function storedColor(page: Page): Promise<string | undefined> {
  return page.evaluate(async (aid) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const all = await new Promise<Array<{ articleId: string; color?: string }>>(
      (resolve, reject) => {
        const req = db.transaction("highlights").objectStore("highlights").getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      },
    );
    db.close();
    return all.find((r) => r.articleId === aid)?.color;
  }, FIXTURE);
}

/** Open the article in scrolling mode, make one highlight, open its panel. */
async function openPanelOnNewHighlight(page: Page): Promise<void> {
  await openArticle(page, FIXTURE);
  if ((await modeToggle(page).getAttribute("aria-pressed")) !== "false") await switchMode(page);
  const block = await findFirstBlockWithText(page, 120);
  expect(block).not.toBe(-1);
  expect(await selectRangeInBlock(page, block, 0, 24)).toBeTruthy();
  await page.keyboard.press("h");
  await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
  await page.locator("mark.highlight").first().click();
  await expect(highlightControls(page)).toBeVisible();
}

test.describe("annotation panel keys", () => {
  test("a slot's digit applies that slot and the panel stays open", async ({ page }) => {
    await openPanelOnNewHighlight(page);
    await highlightControls(page).getByRole("button", { name: "Done" }).focus();
    await page.keyboard.press("3"); // shipped slot 3: Green
    await expect.poll(() => storedColor(page)).toBe("green");
    await expect(highlightControls(page)).toBeVisible();
  });

  test("A closes the panel and starts adjusting in the reading", async ({ page }) => {
    await openPanelOnNewHighlight(page);
    const adjust = highlightControls(page).getByRole("button", { name: "Adjust highlight" });
    await expect(adjust).toHaveAttribute("aria-keyshortcuts", "A");
    await highlightControls(page).getByRole("button", { name: "Done" }).focus();
    await page.keyboard.press("a");
    await expect(highlightControls(page)).toBeHidden();
    await expect(page.getByRole("group", { name: "Adjusting highlight" })).toBeVisible();
    // The same press never reaches the page's own A (Highlights and notes).
    await expect(
      page.locator(".hn-panel[data-placement='docked'], .annotations-drawer[open]"),
    ).toHaveCount(0);
  });

  test("D deletes a highlight without a note", async ({ page }) => {
    await openPanelOnNewHighlight(page);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const before = await background();
    await highlightControls(page).getByRole("button", { name: "Done" }).focus();
    await page.keyboard.press("d");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(0);
    await expect(highlightControls(page)).toBeHidden();
    // Nor the page's own D (light or dark).
    expect(await background()).toBe(before);
  });

  test("the slot name paints above the tag chips it floats over", async ({ page }) => {
    await openPanelOnNewHighlight(page);
    const panel = highlightControls(page);
    await panel.getByRole("button", { name: "Add tag" }).click();
    await page.keyboard.type("aaaa");
    await page.keyboard.press("Enter");
    await expect(panel.locator(".annotation-panel-tag")).toHaveCount(1);

    await panel.locator(".highlight-slot-choice").nth(1).hover();
    const label = panel.locator(".annotation-panel-slot-label");
    await expect(label).toBeVisible();

    // The label is pointer-transparent on purpose; lift that for the probe so
    // elementFromPoint reports what paints topmost where the two overlap.
    const topmost = await page.evaluate(() => {
      const labelEl = document.querySelector<HTMLElement>(
        "dialog[open] .annotation-panel-slot-label",
      )!;
      const chip = document.querySelector<HTMLElement>("dialog[open] .annotation-panel-tag-text")!;
      const a = labelEl.getBoundingClientRect();
      const b = chip.getBoundingClientRect();
      const left = Math.max(a.left, b.left);
      const right = Math.min(a.right, b.right);
      const top = Math.max(a.top, b.top);
      const bottom = Math.min(a.bottom, b.bottom);
      if (right <= left || bottom <= top) return "no-overlap";
      labelEl.style.pointerEvents = "auto";
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      labelEl.style.pointerEvents = "";
      return hit === labelEl || labelEl.contains(hit) ? "label" : (hit?.className ?? "nothing");
    });
    expect(topmost).toBe("label");
  });
});
