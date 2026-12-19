// tests/e2e/_library.ts
// Issue #243 — the library page's h1 is the reader's Library name: "My
// library" until they rename it. Specs that wait on or assert the library
// heading read it from here, so a fresh library's name has one source (the
// app's own default) instead of a literal in every spec. Issue #245 adds the
// row-menu helpers below.
import { expect, type Locator } from "@playwright/test";
import { DEFAULT_LIBRARY_NAME } from "../../src/content/schema";

export const LIBRARY_HEADING = DEFAULT_LIBRARY_NAME;

/**
 * Issue #245 — a library row's secondary actions (Highlights, Remove; a
 * book row's Chapters, Reprocess, Remove) sit behind its ⋯ button. Opens
 * the row's OWN menu (never a chapter sub-row's, nested inside a book row)
 * and returns the open panel, so a spec reaches an item as a reader does.
 * Works for article rows, chapter sub-rows and book rows alike.
 */
export async function openRowMenu(row: Locator): Promise<Locator> {
  const actions = row.locator(":scope > article > .library-row-actions");
  const toggle = actions.locator(".overflow-menu-trigger");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    // Another row's open menu floats over the rows below it (it is a
    // popover), so close it first, as a reader would, before reaching
    // this row's button.
    const page = row.page();
    if ((await page.locator('.overflow-menu-trigger[aria-expanded="true"]').count()) > 0) {
      await page.keyboard.press("Escape");
      await expect(page.locator('.overflow-menu-trigger[aria-expanded="true"]')).toHaveCount(0);
    }
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return actions.locator(".overflow-menu-list");
}

/** Issue #245 — choose Remove in a row's ⋯ menu (opens the row's remove
 *  confirmation: RemoveConfirm for an article, BookRemoveConfirm for a book). */
export async function chooseRowRemove(row: Locator): Promise<void> {
  const menu = await openRowMenu(row);
  await menu.getByRole("button", { name: /^Remove .* from library$/ }).click();
}
