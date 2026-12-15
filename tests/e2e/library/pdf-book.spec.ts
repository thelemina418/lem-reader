// tests/e2e/library/pdf-book.spec.ts
// Issue #208 — adding a PDF as a book, with Contents review before saving,
// through the real Add dialog and ingest pipeline:
//   - an outlined PDF suggests "Add as: Book" and saves its default chapters
//     with no review (headings certain): shelf tile with the first page as
//     its cover, the book page's chapters, the chapter's Contents;
//   - Contents review: rename a heading, change a level, merge a chapter;
//     the result in the book page and the chapter's Contents; the heading
//     edit is a correction in the correction view, and Restore original
//     undoes it;
//   - a PDF with no outline opens review by itself; "Add now" saves the
//     article exactly as an add without review;
//   - axe-clean review step.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { BASE } from "../_base";
import { prepareFreshPage, readAllRows } from "../portability/_portability";
import { openAddDialog, pickSource, setOpenAfterAdding, awaitQuietClosed } from "./add-dialog";
import { outlinedBookPdf, unoutlinedPdf } from "./_pdfBook";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] as const;

const dialog = (page: Page) => page.locator("dialog.add-dialog");

async function pickPdf(page: Page, bytes: Buffer, name = "calm-book.pdf"): Promise<void> {
  await openAddDialog(page);
  await pickSource(page, "file");
  await setOpenAfterAdding(page, false);
  await page.locator("input#ingest-file").setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: bytes,
  });
}

async function openBookPage(page: Page): Promise<void> {
  const books = (await readAllRows(page, "books")) as { id: string }[];
  expect(books).toHaveLength(1);
  await page.goto(`${BASE}/#/book/${books[0]!.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "calm-book" })).toBeVisible({
    timeout: 10_000,
  });
}

test.beforeEach(async ({ page, browserName }) => {
  test.skip(
    browserName === "webkit",
    "WebKit engine boundary: Playwright's WebKit cannot put Blob values into IndexedDB — a PDF book's cover is an image save; chromium/firefox carry the proof",
  );
  await prepareFreshPage(page);
});

test("an outlined PDF is suggested as a book and saved with its default chapters", async ({
  page,
}) => {
  await pickPdf(page, outlinedBookPdf());
  const addAs = dialog(page).getByRole("group", { name: "Add as" });
  await expect(addAs.getByRole("radio", { name: "Book" })).toBeChecked({ timeout: 15_000 });
  await expect(addAs).toContainText("Its outline lists 3 chapters, so Book is suggested.");
  await dialog(page).getByRole("button", { name: "Add file" }).click();
  await awaitQuietClosed(page);

  const books = (await readAllRows(page, "books")) as {
    id: string;
    source: string;
    coverAssetId?: string;
    chapterChoice?: { kind: string };
  }[];
  expect(books).toHaveLength(1);
  expect(books[0]!.source).toBe("pdf-upload");
  expect(books[0]!.chapterChoice?.kind).toBe("pdf");
  // The first page, drawn in the browser, is the cover.
  expect(books[0]!.coverAssetId).toMatch(/^img-[a-z0-9]{12}$/);
  const tile = page.locator(".shelf-tile").filter({ hasText: "calm-book" });
  await expect(tile.locator(".book-cover-box")).toHaveAttribute("data-cover", "image", {
    timeout: 15_000,
  });

  await openBookPage(page);
  await expect(page.locator(".book-chapter-list > li")).toHaveText([
    /Opening pages/,
    /The River/,
    /The Sea/,
    /Notes on Sources/,
  ]);

  // A chapter reads like an EPUB chapter: its Contents lists the book's
  // chapters with this chapter's own headings beneath it.
  await page.locator(".book-chapter-list > li").nth(1).getByRole("link").first().click();
  await expect(page.getByRole("heading", { level: 1, name: "The River" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Table of contents" }).click();
  const toc = page.locator(".toc-panel");
  await expect(toc).toBeVisible();
  await expect(toc).toContainText("At the Ford");
  await expect(toc).toContainText("The Sea");
});

test("Contents review: rename a heading, change its level, merge a chapter; the rename is a correction Restore original undoes", async ({
  page,
}) => {
  await pickPdf(page, outlinedBookPdf());
  await expect(dialog(page).getByRole("radio", { name: "Book" })).toBeChecked({ timeout: 15_000 });
  await dialog(page).getByRole("button", { name: "Review contents" }).click();
  const review = dialog(page).getByRole("heading", { name: "Review contents" });
  await expect(review).toBeFocused({ timeout: 15_000 });

  const chapters = dialog(page).getByRole("list", { name: "Chapters" });
  await expect(chapters.getByRole("button", { name: /^Edit / })).toHaveCount(5);

  // Rename the section heading "At the Ford", keyboard only.
  await dialog(page).getByRole("button", { name: "Edit At the Ford" }).focus();
  await page.keyboard.press("Enter");
  const field = dialog(page).getByRole("textbox", { name: "Heading text" });
  await field.fill("Crossing at the Ford");
  // Raise its level (a section, Level 2 → Level 1).
  await expect(
    dialog(page).getByRole("group", { name: "Edit Crossing at the Ford" }),
  ).toBeVisible();
  await dialog(page).getByRole("button", { name: "Raise level" }).click();
  await expect(
    dialog(page).getByRole("status").filter({ hasText: "Crossing at the Ford is now Level 1." }),
  ).toHaveCount(1);
  await expect(dialog(page).getByRole("button", { name: "Raise level" })).toBeDisabled();

  // Merge "Notes on Sources" into "The Sea".
  await dialog(page).getByRole("button", { name: "Edit Notes on Sources" }).click();
  await dialog(page).getByRole("button", { name: "Merge into previous chapter" }).click();
  await expect(
    dialog(page)
      .getByRole("status")
      .filter({ hasText: "Notes on Sources is now part of The Sea." }),
  ).toHaveCount(1);
  await expect(dialog(page).getByRole("button", { name: "Edit The Sea" })).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include("dialog.add-dialog")
    .withTags([...WCAG_TAGS])
    .analyze();
  expect(axe.violations).toEqual([]);

  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await awaitQuietClosed(page);

  await openBookPage(page);
  await expect(page.locator(".book-chapter-list > li")).toHaveText([
    /Opening pages/,
    /The River/,
    /The Sea/,
  ]);

  // The renamed heading shows in the chapter and its Contents …
  await page.locator(".book-chapter-list > li").nth(1).getByRole("link").first().click();
  await expect(page.getByRole("heading", { level: 1, name: "The River" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Table of contents" }).click();
  await expect(page.locator(".toc-panel")).toContainText("Crossing at the Ford");
  await page.keyboard.press("Escape");

  // … as a correction over the chapter as ingested.
  await page.keyboard.press("c");
  await expect(page.locator(".correction-view")).toBeVisible();
  await page.getByRole("button", { name: /Corrections \(2\)/ }).click();
  const list = page.getByRole("region", { name: "Corrections on this article" });
  await expect(list).toContainText("Renamed the heading “At the Ford” to “Crossing at the Ford”");
  await list.getByRole("button", { name: "Restore original" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Original restored\./ })).toHaveCount(1);
  await page.keyboard.press("c");
  await expect(page.locator(".correction-view")).toBeHidden();
  await page.getByRole("button", { name: "Table of contents" }).click();
  await expect(page.locator(".toc-panel")).toContainText("At the Ford");
  await expect(page.locator(".toc-panel")).not.toContainText("Crossing");
});

test("a PDF with no outline opens Contents review by itself; Add now saves the article as read", async ({
  page,
}) => {
  await pickPdf(page, unoutlinedPdf(), "no-outline.pdf");
  const addAs = dialog(page).getByRole("group", { name: "Add as" });
  await expect(addAs).toContainText("This PDF has no outline.", { timeout: 15_000 });
  await expect(addAs.getByRole("radio", { name: "Article" })).toBeChecked();
  await dialog(page).getByRole("button", { name: "Add file" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Review contents" })).toBeFocused({
    timeout: 15_000,
  });
  await expect(dialog(page)).toContainText(
    "This PDF has no outline, so its headings were found from the text.",
  );
  await expect(dialog(page).getByRole("list", { name: "Contents" })).toContainText("The River");
  await dialog(page).getByRole("button", { name: "Add now" }).click();
  await awaitQuietClosed(page);
  const articles = (await readAllRows(page, "articles")) as { id: string }[];
  expect(articles.map((a) => a.id)).toEqual([expect.stringMatching(/^pdf-/)]);
  expect(await readAllRows(page, "corrections")).toEqual([]);
  expect(await readAllRows(page, "books")).toEqual([]);
});
