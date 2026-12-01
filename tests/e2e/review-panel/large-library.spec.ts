// tests/e2e/review-panel/large-library.spec.ts
// Issue #102 — the Annotations destination on a LARGE library (the shared
// heavy-library seed, tests/e2e/_heavyLibrary.ts, at a reduced scale). The
// panel now classifies a large library in short slices, renders its rows
// from a deferred (time-sliced) render, and lets offscreen cards skip
// rendering (content-visibility). None of that may change what a keyboard
// or screen-reader user can reach:
//   - every annotation still renders as a row, in one list;
//   - Tab moves from an offscreen row straight into the next row, which
//     scrolls into view;
//   - a dialog opened from a far, offscreen row returns focus to its
//     trigger, on screen;
//   - a far row's jump reaches its passage and browser Back returns to an
//     operable panel.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";

const OPTIONS = {
  articles: 40,
  longArticles: 2,
  paragraphsPerLongArticle: 120,
  highlights: 600,
  articleNotes: 40,
  readingSessions: 0,
  locations: 0,
};

async function openAnnotations(page: Page): Promise<number> {
  test.setTimeout(240_000);
  const lib = await seedHeavyLibrary(page, OPTIONS);
  await page.goto(`${BASE}/#/annotations`);
  await expect(page.getByRole("heading", { level: 1, name: "Annotations" })).toBeVisible();
  const expected = lib.highlights.length + lib.articleNotes.length;
  await expect(page.locator("li.review-item")).toHaveCount(expected, { timeout: 60_000 });
  return expected;
}

const rows = (page: Page) => page.locator("li.review-item");

test.describe("Annotations destination — large library (issue #102)", () => {
  test("every annotation renders as a row, and the count line agrees", async ({ page }) => {
    const expected = await openAnnotations(page);
    await expect(page.locator(".review-count")).toHaveText(`${expected} annotations`);
    // Nothing honest is hidden while the list settles: no empty-state copy.
    await expect(page.getByText("No annotations match these filters.")).toHaveCount(0);
  });

  test("Tab leaves an offscreen row into the next row, which scrolls into view", async ({
    page,
  }) => {
    await openAnnotations(page);
    const from = rows(page).nth(300);
    const next = rows(page).nth(301);
    // The row's LAST control, reached by script (its position, not the
    // traversal, is what this test sets up), then a real Tab.
    const lastControl = from.locator("a, button:not([disabled])").last();
    await lastControl.focus();
    await expect(lastControl).toBeFocused();
    await expect(lastControl).toBeInViewport();
    await page.keyboard.press("Tab");
    const firstOfNext = next.locator("a, button:not([disabled])").first();
    await expect(firstOfNext).toBeFocused();
    await expect(firstOfNext).toBeInViewport();
    await page.keyboard.press("Shift+Tab");
    await expect(lastControl).toBeFocused();
  });

  test("a dialog opened from a far row returns focus to its trigger, on screen", async ({
    page,
  }) => {
    await openAnnotations(page);
    const trigger = page.getByRole("button", { name: /^Edit tags:/ }).nth(450);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeInViewport();
  });

  test("a far row's jump reaches its passage; Back returns to an operable panel", async ({
    page,
  }) => {
    const expected = await openAnnotations(page);
    const jump = page.getByRole("link", { name: /^Go to highlight:/ }).nth(400);
    const href = await jump.getAttribute("href");
    expect(href).toMatch(/^#\/article\/[^/]+\/h\/[^/]+$/);
    await jump.focus();
    await page.keyboard.press("Enter");
    const highlightId = href!.split("/h/")[1]!;
    await expect(page).toHaveURL(/#\/article\//);
    await expect(async () => {
      const focused = await page.evaluate(
        () => document.activeElement?.getAttribute?.("data-highlight-id") ?? null,
      );
      expect(focused, "the jump arrives focused on the far row's passage").toBe(highlightId);
    }).toPass({ timeout: 30_000 });
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Annotations" })).toBeVisible();
    await expect(rows(page)).toHaveCount(expected, { timeout: 60_000 });
    const search = page.getByRole("searchbox", { name: "Search annotations" });
    await search.fill("harbor");
    await expect
      .poll(async () => {
        const n = await rows(page).count();
        return n > 0 && n < expected;
      })
      .toBe(true);
  });
});
