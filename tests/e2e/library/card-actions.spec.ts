import { test, expect } from "@playwright/test";
import { BASE } from "../_base";
import { openRowMenu } from "../_library";

test("card navigation and read status stay independent and persist", async ({ page }) => {
  // All keeps finished rows in view (the Unfinished landing at #/ drops them).
  await page.goto(`${BASE}/#/all`);
  const card = page.locator(".library-row").filter({ hasText: "Getting started with Keepbook" });
  await card.getByRole("button", { name: /^Mark finished:/ }).click();
  await expect(card.getByText("Finished", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(BASE + "/#/all");
  await page.reload();
  await card.getByRole("button", { name: /^Mark unfinished:/ }).click();
  await expect(card.getByRole("button", { name: /^Mark finished:/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Unfinished (1)", exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByRole("button", { name: /^Mark finished:/ })).toBeVisible();
  // The bare corner is covered by the title's native link.
  await card.click({ position: { x: 10, y: 10 } });
  await expect(page).toHaveURL(/#\/article\//);
});

// Issue #245 — the row shows its direct actions; the secondary ones (the
// highlights review, Remove) sit in the row's ⋯ menu, the shelf's book
// actions primitive. Every target keeps the 44px hit area, the open menu
// never pushes the page sideways, and Escape hands focus back to ⋯.
for (const width of [1280, 375]) {
  test(`row actions at ${width}px: ⋯ discloses Highlights and Remove; 44px targets; Escape returns focus`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${BASE}/#/all`);
    const title = "Getting started with Keepbook";
    const card = page.locator(".library-row").filter({ hasText: title });
    const more = card.getByRole("button", { name: `More actions for ${title}` });
    await expect(more).toBeVisible({ timeout: 10_000 });
    // Not on the row until the menu opens.
    await expect(card.getByRole("button", { name: `Remove ${title} from library` })).toHaveCount(0);

    const menu = await openRowMenu(card);
    const remove = menu.getByRole("button", { name: `Remove ${title} from library` });
    const highlights = menu.getByRole("button", { name: `No highlights for ${title}` });
    await expect(highlights).toBeDisabled();
    await expect(remove).toBeVisible();

    for (const target of [card.getByRole("button", { name: /^Mark finished:/ }), more, remove]) {
      const box = (await target.boundingBox())!;
      expect(box.width, `width @${width}`).toBeGreaterThanOrEqual(44);
      expect(box.height, `height @${width}`).toBeGreaterThanOrEqual(44);
    }
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways, `no sideways scroll @${width}`).toBeLessThanOrEqual(0);

    await remove.focus();
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toBeFocused();
  });
}
