// Long lists draw in "Show more" batches of 50 (src/ui/listBatch.tsx):
// counts and search still cover everything, the button reveals the next
// batch and hands focus to its first row, a new list (view, search) starts
// at one batch again, and a return visit redraws as many rows as it left.
import { test, expect } from "@playwright/test";
import { seedHeavyLibrary } from "../_heavyLibrary";

const SEED = {
  articles: 120,
  longArticles: 0,
  highlights: 0,
  articleNotes: 0,
  readingSessions: 0,
  locations: 0,
};

test.describe("Library — Show more batches", () => {
  test.setTimeout(90_000);

  test("draws 50 rows, reveals the next batch with focus on its first row, resets on a new list", async ({
    page,
  }) => {
    await seedHeavyLibrary(page, SEED);
    await page.goto(page.url().replace(/#.*$/, "") + "#/all");
    const rows = page.locator(".library-list > li");
    const allLink = page.locator(".view-switcher a[href='#/all']");
    const total = Number(/\((\d+)\)/.exec((await allLink.textContent()) ?? "")?.[1]);
    expect(total).toBeGreaterThan(100);

    await expect(rows).toHaveCount(50);
    const more = page.getByRole("button", { name: `Show 50 more (${total - 50} left)` });
    await expect(more).toBeVisible();
    // The button sits below the last drawn card, never over it.
    const lastCard = await rows.nth(49).boundingBox();
    const moreBox = await more.boundingBox();
    expect(moreBox!.y).toBeGreaterThanOrEqual(lastCard!.y + lastCard!.height);

    await more.click();
    await expect(rows).toHaveCount(100);
    // Focus lands on the first newly drawn row's title link.
    await expect(rows.nth(50).locator(".library-card-link")).toBeFocused();

    // The last batch names only what it shows.
    await page.getByRole("button", { name: `Show ${total - 100} more`, exact: true }).click();
    await expect(rows).toHaveCount(total);
    await expect(page.locator(".library-show-more")).toHaveCount(0);

    // A search is a new list: one batch again, over the WHOLE library.
    await page.locator("input#library-search").fill("Heavy article 1");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeLessThanOrEqual(50);
  });

  test("a return visit to the same view redraws the rows it left with", async ({ page }) => {
    await seedHeavyLibrary(page, SEED);
    await page.goto(page.url().replace(/#.*$/, "") + "#/all");
    const rows = page.locator(".library-list > li");
    await expect(rows).toHaveCount(50);
    await page.getByRole("button", { name: /^Show 50 more/ }).click();
    await expect(rows).toHaveCount(100);

    // Open a row from the second batch, then come back.
    const target = rows.nth(75).locator(".library-card-link");
    const href = await target.getAttribute("href");
    await target.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await page.goBack();
    await expect(rows).toHaveCount(100);
    await expect(page.locator(`.library-list a[href="${href}"]`)).toBeFocused();
  });
});

test.describe("Notebook — Show more batches", () => {
  test.setTimeout(90_000);

  test("draws 50 annotations while the count line covers them all; Show more reveals the next batch", async ({
    page,
  }) => {
    await seedHeavyLibrary(page, { ...SEED, articles: 20, highlights: 130, noteRatio: 0 });
    await page.goto(page.url().replace(/#.*$/, "") + "#/notebook");
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    const items = page.locator("li.review-item");
    await expect(items).toHaveCount(50, { timeout: 30_000 });
    await expect(page.getByText("130 annotations")).toBeVisible();

    await page.getByRole("button", { name: "Show 50 more (80 left)" }).click();
    await expect(items).toHaveCount(100);
    await page.getByRole("button", { name: "Show 30 more", exact: true }).click();
    await expect(items).toHaveCount(130);
    await expect(page.locator(".review-show-more")).toHaveCount(0);
  });
});
