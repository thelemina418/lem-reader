// Issue #243 (CONTEXT.md "Library name") — the reader names their library
// in place on the masthead. Real-browser truth for what jsdom can't own:
// the name survives a reload, the tab title follows it, Escape leaves it
// alone, and a blank name brings back "My library".
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { prepareFreshPage } from "../portability/_portability";
import { LIBRARY_HEADING } from "../_library";

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  // prepareFreshPage cleared storage under a running page; start clean.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
});

async function openRename(page: Page) {
  await page.getByRole("button", { name: "Rename library" }).click();
  const field = page.getByRole("textbox", { name: "Library name" });
  await expect(field).toBeFocused();
  return field;
}

test("renaming persists across reload and the tab title follows the name", async ({ page }) => {
  await expect(page).toHaveTitle(`${LIBRARY_HEADING} — Keepbook`);
  const field = await openRename(page);
  await expect(field).toHaveValue(LIBRARY_HEADING);
  // Prefilled and selected: typing replaces the whole name.
  await page.keyboard.type("  The Long Shelf  ");
  await page.keyboard.press("Enter");

  const heading = page.getByRole("heading", { level: 1, name: "The Long Shelf" });
  await expect(heading).toHaveText("The Long Shelf");
  await expect(page.getByRole("button", { name: "Rename library" })).toBeFocused();
  await expect(page).toHaveTitle("The Long Shelf — Keepbook");
  await expect(page.getByRole("status").filter({ hasText: "Library renamed" })).toHaveText(
    "Library renamed to The Long Shelf.",
  );

  await page.reload();
  await expect(heading).toBeVisible();
  await expect(page).toHaveTitle("The Long Shelf — Keepbook");
});

test("Escape cancels the rename and keeps the name", async ({ page }) => {
  const field = await openRename(page);
  await field.fill("Not this one");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rename library" })).toBeFocused();
  await expect(page).toHaveTitle(`${LIBRARY_HEADING} — Keepbook`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
});

test("a blank name resets to the default, and the cap is stated", async ({ page }) => {
  let field = await openRename(page);
  await field.fill("Ours");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ours" })).toBeVisible();

  field = await openRename(page);
  await expect(field).toHaveAttribute("maxlength", "60");
  await expect(field).toHaveAccessibleDescription(/Up to 60 characters/);
  await field.fill("   ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await expect(page).toHaveTitle(`${LIBRARY_HEADING} — Keepbook`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
});
