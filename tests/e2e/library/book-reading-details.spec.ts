// tests/e2e/library/book-reading-details.spec.ts
// Issue #221 (#180) — Reading details for books. Opened from the book page
// (one of the book's actions), the dialog renames the book; the new name
// shows on the shelf, and resetting the title brings back the ingested
// one. Driven by the keyboard only, with the dialog grammar checked on the
// way: initial focus on Cancel, Esc cancels, focus returns to the opener.
// The ingested title is never overwritten (the stored row is read back).
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import { BASE } from "../_base";
import { prepareFreshPage, readRow, seedRows } from "../portability/_portability";
import { openLibrary, shelf } from "./_shelfSeed";
import { readingDetailsDialog } from "../readingDetails";

const HASH0 = `sha256:${"0".repeat(64)}`;
const BOOK_ID = "epub-detailsbook1";
const INGESTED = "Ingested Lighthouse Logbook";
const RENAMED = "Keeper's Own Logbook";

const CHAPTER = ArticleSchema.parse({
  id: `${BOOK_ID}-c00`,
  revision: 1,
  lang: "en",
  provenance: {
    title: "Chapter 1. First Watch",
    retrievedAt: "2026-08-20T00:00:00.000Z",
    originalHtmlHash: HASH0,
  },
  blocks: [
    {
      kind: "paragraph",
      content: [{ text: "The lamp was lit at dusk and trimmed at midnight.", marks: [] }],
    },
  ],
  ingestionMeta: {
    source: "epub-chapter",
    origin: "upload",
    originalHtmlHash: HASH0,
    extractionConfidence: "high",
    extractionWarnings: [],
    bookId: BOOK_ID,
    chapterIndex: 0,
  },
});

const BOOK = BookSchema.parse({
  id: BOOK_ID,
  title: INGESTED,
  authors: ["Ida Keeper"],
  language: "en",
  chapterArticleIds: [CHAPTER.id],
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"3".repeat(64)}`,
  tags: [],
  addedAt: "2026-08-23T00:00:00.000Z",
});

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedRows(page, {
    books: [BOOK] as unknown as Record<string, unknown>[],
    articles: [{ ...CHAPTER, bookId: BOOK_ID }] as unknown as Record<string, unknown>[],
  });
});

async function openBookPage(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/book/${BOOK_ID}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
}

/** Open the book's Reading details from the book page by keyboard; the
 *  dialog's initial focus is Cancel. */
async function openDetailsByKeyboard(page: Page) {
  const opener = page.locator(".book-page-actions").getByRole("button", {
    name: "Reading details",
  });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = readingDetailsDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  return { opener, dialog };
}

test("rename a book from its book page, see it on the shelf, then reset to the ingested title", async ({
  page,
}) => {
  await openBookPage(page);
  await expect(page.getByRole("heading", { level: 1, name: INGESTED })).toBeVisible();

  // Esc cancels: nothing changes and focus returns to the opener.
  {
    const { opener, dialog } = await openDetailsByKeyboard(page);
    await dialog.getByLabel("Title").focus();
    await page.keyboard.type("Never Saved");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.getByRole("heading", { level: 1, name: INGESTED })).toBeVisible();
  }

  // Rename: type the title and commit with Enter (the form's submit).
  {
    const { opener, dialog } = await openDetailsByKeyboard(page);
    // The book form: no source link; the author line starts filled.
    await expect(dialog.getByLabel("Source URL")).toHaveCount(0);
    await expect(dialog.getByLabel("Author")).toHaveValue("Ida Keeper");
    await expect(dialog.getByLabel("Title")).toHaveValue("");
    await dialog.getByLabel("Title").focus();
    await page.keyboard.type(RENAMED);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.getByRole("heading", { level: 1, name: RENAMED })).toBeVisible();
  }

  // The stored row: the override layered over the untouched ingested
  // values; the unchanged author line stored no override.
  await expect.poll(async () => (await readRow(page, "books", BOOK_ID))?.readerTitle).toBe(RENAMED);
  const stored = await readRow(page, "books", BOOK_ID);
  expect(stored?.title).toBe(INGESTED);
  expect(stored && "readerAuthor" in stored).toBe(false);

  // The shelf names the book by its new title.
  await openLibrary(page, "#/all");
  await expect(shelf(page).locator(".shelf-title")).toHaveText([RENAMED]);

  // Reset the title from the book page; the ingested one returns.
  await openBookPage(page);
  {
    const { opener, dialog } = await openDetailsByKeyboard(page);
    await expect(dialog.getByLabel("Title")).toHaveValue(RENAMED);
    await dialog.getByRole("button", { name: "Reset title" }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog.getByLabel("Title")).toHaveValue("");
    await dialog.getByRole("button", { name: "Save" }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.getByRole("heading", { level: 1, name: INGESTED })).toBeVisible();
  }
  await openLibrary(page, "#/all");
  await expect(shelf(page).locator(".shelf-title")).toHaveText([INGESTED]);
  const reset = await readRow(page, "books", BOOK_ID);
  expect(reset && "readerTitle" in reset).toBe(false);
});
