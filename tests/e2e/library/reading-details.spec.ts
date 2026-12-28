// tests/e2e/library/reading-details.spec.ts
// Reading details (CONTEXT.md) from a library row, end to end:
//   1. A standalone row carries ONE details action (no separate tags
//      trigger); it opens the shared dialog, a typed tag joins the draft,
//      and Save lands it on the row chips + the tag-filter strip.
//   2. Cancel and Escape discard the draft — nothing is written.
//   3. Q7A case-insensitive routing: a differently-cased entry lands on the
//      library's STORED casing (no twin chips); re-picking toggles it off.
//   4. The Add dialog's optional "Tags (optional)" fieldset: a tag picked at
//      import rides the SAVED record (the service's atomic save).
//
// Harness: the chrome-suite seeding convention (prepareFreshPage + seedRows —
// details persist only on Dexie rows).
import { test, expect, type Page } from "@playwright/test";
import { makeArticle, prepareFreshPage, seedRows } from "../portability/_portability";
import { openAddDialog, pickSource, setOpenAfterAdding, awaitQuietClosed } from "./add-dialog";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";
import {
  readingDetailsDialog,
  readingDetailsTagInput,
  saveReadingDetails,
} from "../readingDetails";
import { LIBRARY_HEADING } from "../_library";

const ROW_ARTICLE = {
  ...makeArticle({
    id: "md-rowtagsdemo01",
    title: "Row Tags Demo Article",
    sourceUrl: "https://example.org/row-tags-demo",
    author: "Row Author",
    paragraphs: [
      "The first paragraph of the row tags demo article carries distinctive prose so the seeded row renders identically to an ingested article.",
      "The second paragraph supplies additional unique material so the article body comfortably fills the opening view in either reading mode.",
      "The third paragraph closes the corpus with enough length for stable reading-surface mounting.",
    ],
  }),
  // The details action rides the D17-05 persistence gate (a detail needs
  // a Dexie row to land on), so the seeded demo row carries ingested
  // provenance like every real intake.
  ingestionMeta: {
    source: "url" as const,
    origin: "url" as const,
    sourceUrl: "https://example.org/row-tags-demo",
    originalHtmlHash: `sha256:${"0".repeat(64)}`,
    fetchedAt: "2026-08-15T00:00:00.000Z",
    extractionConfidence: "high" as const,
    extractionWarnings: [],
  },
};

/** Long-enough paste-HTML payload (clears the ING-06 confidence gate). */
function pasteHtml(title: string): string {
  return `<!DOCTYPE html>
<html><head><title>${title}</title></head>
<body>
<article>
<h1>${title}</h1>
<p>The first paragraph of ${title}. Long enough to clear the ING-06
confidence threshold (textLength >= 500) and varied enough that the round-
trip anchor gate samples five grapheme offsets that all resolve to confident
via the shipped TextQuoteSelector machinery. The library surfaces this
ingested article under the same Saved articles heading and the same per-row
structure as every other row.</p>
<p>The second paragraph continues the long-form prose so the ingestion
pipeline accepts the payload without warnings and the reading engine renders
it identically to a bundled fixture.</p>
</article>
</body></html>`;
}

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
});

async function openLibrary(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = "#/";
  });
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await expect(page.locator(".library-list > li").first()).toBeVisible({
    timeout: 10_000,
  });
}

/** Cold-load the library AFTER a seed: the LibraryView load effect runs
 *  once per mount and a hash-assignment onto the already-mounted view does
 *  not remount it (the 08-05 lesson) — goto + reload re-runs the load. */
async function reloadLibrary(page: Page): Promise<void> {
  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".library-list > li").first()).toBeVisible({
    timeout: 10_000,
  });
}

function detailsTrigger(page: Page) {
  return page.getByRole("button", { name: "Edit reading details for Row Tags Demo Article" });
}

/** A second stored row already carrying "stoic" — the persisted casing the
 *  picker routes a differently-cased entry to. */
const STOIC_ARTICLE = {
  ...makeArticle({
    id: "md-rowtagsstoic01",
    title: "Stoic Companion",
    sourceUrl: "https://example.org/row-tags-stoic",
    paragraphs: ["A companion article that already carries the stoic tag."],
  }),
  tags: ["stoic"],
  ingestionMeta: { ...ROW_ARTICLE.ingestionMeta, sourceUrl: "https://example.org/row-tags-stoic" },
};

test.describe("Reading details from a library row", () => {
  test("the row's one details action edits tags; Save lands them on the row and the filter strip", async ({
    page,
  }) => {
    await seedRows(page, { articles: [ROW_ARTICLE] });
    await reloadLibrary(page);

    // The row carries ONE details action and no separate tags trigger.
    const row = page.locator(".library-list > li").filter({ hasText: "Row Tags Demo Article" });
    await expect(row.getByRole("button", { name: /^Tags for / })).toHaveCount(0);
    await detailsTrigger(page).click();

    const dialog = readingDetailsDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Reading details" })).toBeVisible();

    // Type a fresh tag; the create option commits it into the draft.
    const tagInput = readingDetailsTagInput(page);
    await tagInput.fill("stoic");
    await expect(dialog.getByRole("option", { name: "Add “stoic”" })).toBeVisible();
    await tagInput.press("Enter");
    await expect(
      dialog.locator(".tag-picker-chips .tag-picker-pill").filter({ hasText: "stoic" }),
    ).toBeVisible();

    await saveReadingDetails(page);
    await expect(detailsTrigger(page)).toBeFocused();
    await expect(
      row.locator(".library-row-tags .tag-chip-readonly").filter({ hasText: "stoic" }),
    ).toBeVisible();
    await expect(page.locator(".tag-filter .tag-chip").filter({ hasText: "stoic" })).toBeVisible();

    // Reopen: the picker re-seeds from the row's stored tags.
    await detailsTrigger(page).click();
    await expect(
      dialog.locator(".tag-picker-chips .tag-picker-pill").filter({ hasText: "stoic" }),
    ).toBeVisible();
  });

  test("Cancel and Escape discard tag changes", async ({ page }) => {
    await seedRows(page, { articles: [ROW_ARTICLE] });
    await reloadLibrary(page);
    const row = page.locator(".library-list > li").filter({ hasText: "Row Tags Demo Article" });
    const dialog = readingDetailsDialog(page);

    await detailsTrigger(page).click();
    await readingDetailsTagInput(page).fill("discarded");
    await readingDetailsTagInput(page).press("Enter");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await detailsTrigger(page).click();
    await expect(dialog.locator(".tag-picker-chips .tag-picker-pill")).toHaveCount(0);
    await readingDetailsTagInput(page).fill("escaped");
    await readingDetailsTagInput(page).press("Enter");
    // Escape first clears the picker's own state, then closes the dialog.
    await page.keyboard.press("Escape");
    if (await dialog.isVisible()) await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await expect(row.locator(".library-row-tags .tag-chip-readonly")).toHaveCount(0);
    await expect(page.locator(".tag-filter .tag-chip")).toHaveCount(0);
  });

  test("Q7A — another case routes to the stored casing", async ({ page }) => {
    await seedRows(page, { articles: [ROW_ARTICLE, STOIC_ARTICLE] });
    await reloadLibrary(page);
    await detailsTrigger(page).click();
    const dialog = readingDetailsDialog(page);
    const tagInput = readingDetailsTagInput(page);
    const pills = dialog.locator(".tag-picker-chips .tag-picker-pill");

    // "STOIC" resolves to the library's stored casing — no twin chip.
    await tagInput.fill("STOIC");
    await tagInput.press("Enter");
    await expect(pills.filter({ hasText: "stoic" })).toBeVisible();
    await expect(pills).toHaveCount(1);

    // Re-picking the selected tag (any case) toggles it OFF.
    await tagInput.fill("stoic");
    await tagInput.press("Enter");
    await expect(pills).toHaveCount(0);
  });

  test("Add dialog tags fieldset applies to the saved article (the atomic save)", async ({
    page,
  }) => {
    await openLibrary(page);
    await openAddDialog(page);
    await pickSource(page, "paste");
    await page.getByRole("textbox", { name: /paste html/i }).fill(pasteHtml("Tagged At Import"));
    // Pick a tag in the Tags (optional) fieldset BEFORE submitting.
    const tagInput = page.getByRole("combobox", { name: "Add or search a tag" });
    await tagInput.fill("fresh");
    await tagInput.press("Enter");
    // Issue #163 — the quiet add: uncheck "Open after adding" so the save
    // closes onto the library with the article Unread (never auto-opened).
    await setOpenAfterAdding(page, false);
    await page.getByRole("button", { name: /add pasted article/i }).click();
    await awaitQuietClosed(page);

    await openLibrary(page);
    const row = page.locator(".library-list > li").filter({ hasText: "Tagged At Import" });
    await expect(row).toBeVisible();
    await expect(
      row.locator(".library-row-tags .tag-chip-readonly").filter({ hasText: "fresh" }),
    ).toBeVisible();
    await expect(page.locator(".tag-filter .tag-chip").filter({ hasText: "fresh" })).toBeVisible();
  });

  test("Review details after adding opens Reading details on the new article, then lands", async ({
    page,
  }) => {
    await openLibrary(page);
    await openAddDialog(page);
    await pickSource(page, "paste");
    await page.getByRole("textbox", { name: /paste html/i }).fill(pasteHtml("Reviewed At Import"));
    await setOpenAfterAdding(page, false);
    await page.getByRole("checkbox", { name: "Review details after adding" }).check();
    await page.getByRole("button", { name: /add pasted article/i }).click();

    // The Add dialog closes onto Reading details for the saved article.
    await expect(page.locator("dialog.add-dialog")).not.toBeVisible();
    // App-level Reading details (the library row's own instance stays closed).
    const dialog = page.getByRole("dialog", { name: "Reading details" });
    await expect(dialog).toBeVisible();
    const title = dialog.getByLabel("Title", { exact: true });
    await title.fill("Renamed At Import");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    // Then the quiet landing: the confirmation, and the row under its new name.
    await awaitQuietClosed(page);
    await expect(
      page.locator(".library-list > li").filter({ hasText: "Renamed At Import" }),
    ).toBeVisible();
  });
});
