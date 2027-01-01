// tests/e2e/library/upload-queue.spec.ts
// Plan 13-08 Task 2 — the G2 e2e contract (13-UAT.md § Gaps): the intake
// upload control behaves like a finished queue. Three user-bar behaviors:
//   1. a queued pick can be REMOVED before upload (Remove file control),
//   2. a completed book upload resets the picker WITHOUT a page refresh
//      (the exact user-reported path — the EPUB success stays on #/ with
//      a stale queued file until reload),
//   3. every refusal clears the pick so re-picking the SAME file re-fires
//      the picker (the import-input reset discipline applied to intake).
//
// Plan 16-03 migration: every drive opens the Add dialog on the file
// source first (openAddDialog/pickSource — the forms live behind the
// header button, ADD-01). Issue #163: a book success CLOSES the dialog
// onto the library (the quiet landing — the checkbox is unchecked before
// the submission), so the G2 assertions move to the REOPENED dialog: the
// reset already ran (resetFilePick fires at every terminal outcome of the
// file arm), the library reflects the book (onSaved → snapshot
// invalidation), and a fresh dialog opens with the submit disabled (the
// G2 resting gate). Refusals keep the dialog OPEN (consecutive drives skip
// the trigger click — the helper is idempotent).
//
// Harness (cloned from tests/e2e/epub-intake.spec.ts + the library-suite
// markdown-upload.spec.ts conventions):
//   - BASE URL:    http://localhost:5173 (Vite dev server; /api/ingest
//                  middleware serves the full /server pipeline)
//   - beforeEach:  IndexedDB wipe via the shared annotations/_fixtures.ts
//                  wipeDatabase (deterministic first-run state)
//   - fixtures:    validBookEpub3 + corruptNotEpub imported from
//                  tests/unit/server/epub-fixtures (REUSE-DO-NOT-FORK —
//                  the generator IS the fixture source; no new generators)
//   - matrix:      plain test() — the 3-engine chromium/firefox/webkit
//                  project matrix is inherited from playwright.config.ts
//
// Assertion discipline (suite-wide Pitfall 8):
//   - ZERO fixed sleeps — every end condition is an auto-retrying
//     expect() on a locator or a locator.evaluate DOM read that is
//     race-free by construction (resetFilePick clears input.value
//     imperatively in the same handler tick that sets the status copy,
//     so once the copy is visible the value is already the empty string).
//   - The picker's value is read through locator.evaluate returning the
//     raw string: a set picker reads as a fake-path-prefixed filename, a
//     cleared picker reads as "".
import { test, expect, type Page } from "@playwright/test";
import { BASE, wipeDatabase } from "../annotations/_fixtures";
import { validBookEpub3, corruptNotEpub } from "../../unit/server/epub-fixtures";
import { openAddDialog, pickSource, setOpenAfterAdding, awaitQuietClosed } from "./add-dialog";
import { showBooksAsRows } from "./booksAsRows";
import { LIBRARY_HEADING } from "../_library";

/** A small .md pick for the remove-before-upload case. Never submitted —
 * the content only needs to be a valid picker selection. */
const SMALL_MARKDOWN = `# A Queued Pick

This small markdown buffer exercises the Remove file control before any
upload. The control must return to its empty, disabled resting state.
`;

/** The calm status line inside the Add dialog's live region. */
function ingestStatus(page: Page, text: string): import("@playwright/test").Locator {
  return page.locator("dialog.add-dialog .status").filter({ hasText: text });
}

/** Open the Add dialog on the file source, attach an EPUB to the picker,
 * and submit via the Add file button (the epub-intake.spec.ts helper
 * shape — every upload drives the REAL input#ingest-file + Add file
 * button, never a direct API POST). Idempotent open: a refusal leaves the
 * dialog open, so consecutive drives skip the trigger click. Issue #163:
 * the quiet landing is selected BEFORE the submission — the book must be
 * saved Unread on the library, never auto-opened. */
async function uploadEpub(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  await openAddDialog(page);
  await pickSource(page, "file");
  await setOpenAfterAdding(page, false);
  await page.locator("input#ingest-file").setInputFiles({
    name,
    mimeType: "application/epub+zip",
    buffer: Buffer.from(bytes),
  });
  await page.getByRole("button", { name: /add file/i }).click();
}

/** Open the library surface (the saved-articles list on #/). */
async function openLibrary(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
  // Issue #207 — these landings are asserted on the book ROW.
  await showBooksAsRows(page);
});

test("Remove file clears a queued pick before upload", async ({ page }) => {
  await openLibrary(page);
  await openAddDialog(page);
  await pickSource(page, "file");

  const fileInput = page.locator("input#ingest-file");
  const addFile = page.getByRole("button", { name: /add file/i });

  // Pick a small .md — Add file becomes enabled (the hasFile mirror
  // re-evaluated after the OS picker resolved).
  await fileInput.setInputFiles({
    name: "queued-pick.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(SMALL_MARKDOWN, "utf-8"),
  });
  await expect(addFile).toBeEnabled();

  // Remove file (located via the add-remove-file hook class) clears
  // the queued pick: the raw input value reads as the empty string and
  // Add file is disabled again.
  await page.locator("button.add-remove-file").click();
  expect(await fileInput.evaluate((el) => (el as HTMLInputElement).value)).toBe("");
  await expect(addFile).toBeDisabled();
  // The Remove control unmounts with the pick (rendered only when
  // hasFile).
  await expect(page.locator("button.add-remove-file")).toHaveCount(0);

  // Re-picking the SAME name+buffer re-fires onChange — Add file is
  // enabled again (the reset cleared the picker, not just the visual).
  await fileInput.setInputFiles({
    name: "queued-pick.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(SMALL_MARKDOWN, "utf-8"),
  });
  await expect(addFile).toBeEnabled();
  await expect(page.locator("button.add-remove-file")).toBeVisible();
});

test("a completed book upload resets the picker without a page refresh", async ({ page }) => {
  await openLibrary(page);

  // The canonical 4-chapter book through the REAL pipeline (epub-intake
  // uploadEpub shape). Issue #163: the book success CLOSES the dialog onto
  // the library (the quiet landing) — the G2 reset already happened
  // (resetFilePick runs at every terminal outcome of the file arm), and
  // the row is already in the library.
  await uploadEpub(page, "the-synthetic-book.epub", validBookEpub3());
  await awaitQuietClosed(page);
  await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });

  // The exact user-reported G2 path: the reset landed with NO reload. A
  // REOPENED dialog starts the fresh session (D16-08) with the picker
  // EMPTY (the raw input value reads ""), the Remove control gone (it
  // renders only when hasFile), and the submit disabled (the G2 resting
  // gate).
  await openAddDialog(page);
  const fileInput = page.locator("input#ingest-file");
  expect(await fileInput.evaluate((el) => (el as HTMLInputElement).value)).toBe("");
  await expect(page.locator("button.add-remove-file")).toHaveCount(0);
  await expect(page.locator(".add-dialog-submit")).toBeDisabled();
});

test("a refusal clears the pick so re-picking the same file re-fires the picker", async ({
  page,
}) => {
  await openLibrary(page);
  await openAddDialog(page);
  await pickSource(page, "file");

  const fileInput = page.locator("input#ingest-file");
  const addFile = page.getByRole("button", { name: /add file/i });
  const bytes = corruptNotEpub();

  // A corrupt not-a-zip buffer named .epub → the calm unreadable copy
  // (the refusal keeps the dialog open — the copy is visible inside it).
  await fileInput.setInputFiles({
    name: "broken.epub",
    mimeType: "application/epub+zip",
    buffer: Buffer.from(bytes),
  });
  await addFile.click();
  await expect(ingestStatus(page, "This file could not be read as an EPUB book.")).toBeVisible({
    timeout: 15_000,
  });

  // The refusal cleared the pick: the raw input value reads empty and
  // Add file is disabled again.
  expect(await fileInput.evaluate((el) => (el as HTMLInputElement).value)).toBe("");
  await expect(addFile).toBeDisabled();

  // Re-pick the SAME name+buffer — the reset made the second pick count
  // (onChange re-fired; Add file becomes enabled).
  await fileInput.setInputFiles({
    name: "broken.epub",
    mimeType: "application/epub+zip",
    buffer: Buffer.from(bytes),
  });
  await expect(addFile).toBeEnabled();

  // Observe the second real request, rather than the transient loading copy:
  // a fast refusal can finish before Playwright samples "Reading file…".
  // Register before clicking so the first refusal cannot satisfy this wait.
  const secondRefusal = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/ingest" && response.request().method() === "POST",
  );
  await addFile.click();
  await secondRefusal;
  await expect(ingestStatus(page, "This file could not be read as an EPUB book.")).toBeVisible({
    timeout: 15_000,
  });
  // Wait for the second terminal reset too: the previous refusal's identical
  // message alone could match before the new response has updated the UI.
  await expect(fileInput).toHaveValue("");
  await expect(addFile).toBeDisabled();
});
