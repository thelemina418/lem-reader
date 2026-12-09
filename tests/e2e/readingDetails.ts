import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Reading details (CONTEXT.md) — the one editor for an article's tags and
 * display details. ONE home for opening it from the reader's band and for
 * committing it, so specs never re-derive the overflow-disclosure dance.
 * Tags typed into it are a draft until Save.
 */

/** The Reading details dialog (the dialog.edit-metadata anatomy). */
export function readingDetailsDialog(page: Page): Locator {
  return page.locator("dialog.edit-metadata");
}

/** The dialog's tag picker input. */
export function readingDetailsTagInput(page: Page): Locator {
  return page.locator("input#reading-details-tags-input");
}

/** Open Reading details from the reader's header band (opening the phone
 *  band's "More reading tools" disclosure first when it is folded). */
export async function openReadingDetails(page: Page): Promise<Locator> {
  const more = page.locator(".app-header .header-overflow-toggle");
  if (await more.isVisible()) await more.click();
  await page
    .locator(".app-header")
    .getByRole("button", { name: "Reading details", exact: true })
    .click();
  const dialog = readingDetailsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Save the open dialog and wait for it to close (the write landed). */
export async function saveReadingDetails(page: Page): Promise<void> {
  const dialog = readingDetailsDialog(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}
