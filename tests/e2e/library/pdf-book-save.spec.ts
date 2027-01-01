// tests/e2e/library/pdf-book-save.spec.ts
// Issue #250 — adding an outlined PDF as a Book, on all three engines: it
// saves and opens, or, where the browser's storage refuses the save, the
// dialog says so honestly and nothing is half-saved.
import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { STORAGE_SAVE_FAILED_COPY } from "../../../src/ingestion/ingestCopy";
import { prepareFreshPage, readAllRows } from "../portability/_portability";
import { awaitAutoOpened, openAddDialog, pickSource, setOpenAfterAdding } from "./add-dialog";

const OUTLINE_PDF = readFileSync(
  new URL("../../fixtures/pdf/synthetic-outline.pdf", import.meta.url),
);

test("an outlined PDF added as a Book opens, or names the storage failure", async ({
  page,
  browserName,
}) => {
  await prepareFreshPage(page);
  await openAddDialog(page);
  await pickSource(page, "file");
  await setOpenAfterAdding(page, true);
  await page.locator("input#ingest-file").setInputFiles({
    name: "outlined.pdf",
    mimeType: "application/pdf",
    buffer: OUTLINE_PDF,
  });
  const dialog = page.locator("dialog.add-dialog");
  // Chosen before Add file, so the outline's own suggestion can't race it.
  await dialog.getByRole("radio", { name: "Book" }).check();
  await dialog.getByRole("button", { name: "Add file" }).click();

  if (browserName === "webkit") {
    // Engine limit: Playwright's WebKit cannot put Blob values into IndexedDB
    // (see ../imagery/_helpers.ts), and a PDF book's cover is one. The save
    // really fails there, so this is the Error a reader would see.
    await expect(
      dialog.getByRole("status").filter({ hasText: STORAGE_SAVE_FAILED_COPY }),
    ).toHaveCount(1, { timeout: 30_000 });
    await expect(dialog).toBeVisible();
    expect(await readAllRows(page, "books")).toEqual([]);
    const articles = (await readAllRows(page, "articles")) as { id: string }[];
    expect(articles.filter(({ id }) => id.startsWith("pdfbook-"))).toEqual([]);
    return;
  }

  await awaitAutoOpened(page, /#\/article\/pdfbook-/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 10_000 });
  expect(await readAllRows(page, "books")).toHaveLength(1);
});
