import { test, expect } from "@playwright/test";
import { BASE } from "../_base";

test("card navigation and read status stay independent and persist", async ({ page }) => {
  // All keeps finished rows in view (the Unfinished landing at #/ drops them).
  await page.goto(`${BASE}/#/all`);
  const card = page.locator(".library-row").filter({ hasText: "Getting started with Keepbook" });
  await card.getByRole("button", { name: /^Mark as read:/ }).click();
  await expect(card.getByText("Finished", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(BASE + "/#/all");
  await page.reload();
  await card.getByRole("button", { name: /^Mark as unread:/ }).click();
  await expect(card.getByRole("button", { name: /^Mark as read:/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Unfinished (1)", exact: true })).toBeVisible();
  await page.reload();
  await expect(card.getByRole("button", { name: /^Mark as read:/ })).toBeVisible();
  // The bare corner is covered by the title's native link.
  await card.click({ position: { x: 10, y: 10 } });
  await expect(page).toHaveURL(/#\/article\//);
});
