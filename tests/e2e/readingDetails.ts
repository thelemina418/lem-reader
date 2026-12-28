import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Reading details (CONTEXT.md) — the one editor for an article's tags and
 * display details. ONE home for opening it from the reader bar and for
 * committing it.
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

/** Open Reading details from the reader bar's pencil beside the title
 *  (issue #212 — never folded, at every width). */
export async function openReadingDetails(page: Page): Promise<Locator> {
  await page
    .locator(".reader-bar")
    .getByRole("button", { name: "Edit reading details", exact: true })
    .click();
  const dialog = readingDetailsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Unfold "Source and repair" and open one of its tools. */
export async function openSourceTool(
  page: Page,
  name: "Reprocess article" | "Repair PDF structure" | "Printed pages",
): Promise<void> {
  const tools = readingDetailsDialog(page).locator("details.source-tools");
  await tools.locator("summary", { hasText: "Source and repair" }).click();
  await tools.locator("summary", { hasText: name }).click();
}

/** Save the open dialog and wait for it to close (the write landed). */
export async function saveReadingDetails(page: Page): Promise<void> {
  const dialog = readingDetailsDialog(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}
