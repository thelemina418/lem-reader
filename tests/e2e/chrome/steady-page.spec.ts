// tests/e2e/chrome/steady-page.spec.ts
// The page stays put around the reader:
//   - a dialog that covers the page holds the reading still behind it
//     (CONTEXT.md "Reading details"), beside the dialog and over it;
//   - the reading mode switch moves neither the way back nor the title's size.
import { test, expect, type Page } from "@playwright/test";
import { FIXTURES, openArticle, modeToggle, switchMode } from "../annotations/_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

async function toScrolling(page: Page): Promise<void> {
  if ((await modeToggle(page).getAttribute("aria-pressed")) !== "false") await switchMode(page);
}

test("the reading does not scroll behind Reading details", async ({ page }) => {
  await openArticle(page, FIXTURE);
  await toScrolling(page);
  await page.getByRole("button", { name: "Edit reading details" }).click();
  await expect(page.locator("dialog.edit-metadata")).toBeVisible();
  const before = await page.evaluate(() => window.scrollY);
  const width = page.viewportSize()!.width;
  for (const x of [20, width / 2]) {
    await page.mouse.move(x, 400);
    await page.mouse.wheel(0, 600);
  }
  // A wheel scroll lands asynchronously: give one the time to show up.
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);

  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.edit-metadata")).toBeHidden();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
});

test("the mode switch moves neither the way back nor the title's size", async ({ page }) => {
  await openArticle(page, FIXTURE);
  const chrome = (title: string) =>
    page.evaluate((selector) => {
      const back = document.querySelector(".reader-bar .back-to-library")!.getBoundingClientRect();
      const style = getComputedStyle(document.querySelector(selector)!);
      return { x: back.x, y: back.y, size: style.fontSize, weight: style.fontWeight };
    }, title);
  if ((await modeToggle(page).getAttribute("aria-pressed")) === "false") await switchMode(page);
  const pages = await chrome(".article-title-page");
  await switchMode(page);
  expect(await chrome(".article-body > header h1")).toEqual(pages);
});

test("switching to pages never blanks the text", async ({ page }) => {
  await openArticle(page, FIXTURE);
  await toScrolling(page);
  const result = await page.evaluate(
    () =>
      new Promise<{ blankFrames: number; heldFrames: number; paged: boolean; left: boolean }>(
        (resolve) => {
          let blankFrames = 0;
          let heldFrames = 0;
          let settled = 0;
          const frame = () => {
            const held = document.querySelector(".mode-switch-hold p") !== null;
            const paged = document.querySelector(".page-fragment [data-block-index]") !== null;
            const covered = document.querySelector(".reader-cover") !== null;
            const scrolling = Array.from(
              document.querySelectorAll(".article-body [data-block-index]"),
            ).some((el) => !el.closest(".article-body-measurement, .page-fragment"));
            if (held) heldFrames += 1;
            if (!held && !scrolling && (!paged || covered)) blankFrames += 1;
            if (paged && !covered) settled += 1;
            if (settled < 5) requestAnimationFrame(frame);
            else resolve({ blankFrames, heldFrames, paged, left: held });
          };
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
          requestAnimationFrame(frame);
        },
      ),
  );
  expect(result.blankFrames).toBe(0);
  expect(result.heldFrames).toBeGreaterThan(0); // the case really occurred
  expect(result.paged).toBe(true);
  expect(result.left).toBe(false); // the copy never outstays the switch
});
