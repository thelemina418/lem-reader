// tests/e2e/chrome/reading-details.spec.ts
// Reading details (CONTEXT.md) from the reader's header band, end to end:
// the band's details trigger opens the one dialog; tags are a draft that
// Save commits (with the display fields) and Cancel/Esc discard; a saved
// title shows in the reader at once; focus returns to the trigger; a
// built-in article explains it cannot be changed. Plus the drawer export
// cell this file has long carried, and the open-dialog axe gate.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
// The chrome-suite seeding convention (dialog-centering.spec.ts precedent):
// tags persist ONLY on Dexie article rows (loadAllTags reads ingested rows,
// never fixtures), so the edit-persistence flow seeds a real row. Uses
// prepareFreshPage (clear-stores, NEVER deleteDatabase — a delete races the
// app's live Dexie connection and the never-closed raw seed connection can
// wedge a later versioned reopen into a blocked upgrade).
import { makeArticle, prepareFreshPage, seedRows } from "../portability/_portability";
import { BASE } from "../_base";
import {
  readingDetailsDialog,
  readingDetailsTagInput,
  saveReadingDetails,
} from "../readingDetails";
import { LIBRARY_HEADING } from "../_library";

// The seeded Dexie-row article used by the edit-persistence flow (a real
// ingested row — see the tagsStore note above). Long enough to render.
const TAGGED_ARTICLE = makeArticle({
  id: "md-tagpopdemo01",
  title: "Tag Popover Demo Article",
  sourceUrl: "https://example.org/tag-popover-demo",
  author: "Tag Author",
  paragraphs: [
    "The first paragraph of the tag popover demo article carries distinctive prose so the seeded row renders identically to an ingested article.",
    "The second paragraph supplies additional unique material so the article body comfortably fills the opening view in either reading mode.",
    "The third paragraph closes the corpus with enough length for stable reading-surface mounting.",
  ],
});
// A long-form corpus fixture (byline + source provenance so the provenance
// block renders) for the export + axe scenarios — no tag writes there.
const FIXTURE = "essay-long-form";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] as const;

type AxeViolation = { id: string; impact?: string | null | undefined };

function seriousViolations(results: { violations: AxeViolation[] }) {
  return results.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
}

test.beforeEach(async ({ page }) => {
  // prepareFreshPage: image-stub + app-boot wait + clear-stores (the
  // portability discipline — see the import note for why NOT deleteDatabase).
  await prepareFreshPage(page);
});

/** Navigate to the library and wait for the list to mount. Hash-based
 *  navigation (NOT a reload) — a page unload would abort an in-flight
 *  IndexedDB tag write committed moments earlier (the search-tag-filter
 *  openLibrary precedent). */
async function openLibrary(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = "#/";
  });
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await expect(page.locator(".library-list > li").first()).toBeVisible({
    timeout: 10_000,
  });
}

/** Open the corpus fixture article and wait for the reading surface. */
async function openArticle(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/article/${FIXTURE}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Wait for a visible reading-surface block in EITHER mode (the
  // openArticle sentinel from annotations/_fixtures.ts — inlined so this
  // spec carries zero hard waits of its own).
  await page.waitForFunction(
    () => {
      const visible =
        document.querySelector(".page-fragment [data-block-index]") ??
        document.querySelector(".article-body:not(.article-body-measurement) [data-block-index]");
      return !!visible;
    },
    undefined,
    { timeout: 10_000 },
  );
}

/** The reader bar's details trigger (the pencil beside the title). */
function detailsTrigger(page: Page) {
  return page
    .locator(".reader-bar")
    .getByRole("button", { name: "Edit reading details", exact: true });
}

/** Assert focus rests on the details trigger (the Pitfall 1 restore).
 *  WebKit exception (the documented drawer-view.spec.ts quirk): WebKit's
 *  popover/dialog close lifecycle races the ref-captured focus restore, so
 *  webkit asserts the weaker but still-meaningful "focus is not trapped in
 *  the closed surface" contract instead. */
async function expectFocusOnTrigger(page: Page): Promise<void> {
  const browserName = test.info().project.name;
  if (browserName === "webkit") {
    await expect(async () => {
      const inDialog = await page.evaluate(() => {
        const dlg = document.querySelector("dialog.edit-metadata");
        return !!(dlg && document.activeElement && dlg.contains(document.activeElement));
      });
      expect(inDialog, "focus is not trapped in the closed dialog (webkit)").toBeFalsy();
    }).toPass({ timeout: 2000 });
    return;
  }
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement === document.querySelector(".details-trigger")),
    )
    .toBe(true);
}

test.describe("Reading details from the reader", () => {
  test("opens from the band, saves tags and a title together, and restores focus", async ({
    page,
  }) => {
    // Seed a Dexie article row (details persist on rows, never on
    // built-in articles), then open it DIRECTLY.
    await seedRows(page, { articles: [TAGGED_ARTICLE] });
    await page.goto(`${BASE}/#/article/${TAGGED_ARTICLE.id}`);
    await page.waitForURL(/#\/article\//, { timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 10_000 });

    // No tag editor in the page while reading.
    await expect(page.locator(".tag-entry")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Article tags" })).toHaveCount(0);

    const dialog = readingDetailsDialog(page);
    await expect(detailsTrigger(page)).toHaveAttribute("aria-expanded", "false");
    await detailsTrigger(page).click();
    await expect(dialog).toBeVisible();
    await expect(detailsTrigger(page)).toHaveAttribute("aria-expanded", "true");
    // No source tools under the reader's own page.
    await expect(dialog.getByText(/Reprocess/)).toHaveCount(0);

    const tagInput = readingDetailsTagInput(page);
    await tagInput.fill("stoic");
    await tagInput.press("Enter");
    await expect(
      dialog.locator(".tag-picker-chips .tag-picker-pill").filter({ hasText: "stoic" }),
    ).toBeVisible();
    await dialog.getByLabel("Title").fill("A Better Title");
    await saveReadingDetails(page);

    // The reader shows the saved title at once; focus is back on the trigger.
    await expect(page.getByRole("heading", { level: 1, name: "A Better Title" })).toBeVisible();
    await expect(detailsTrigger(page)).toHaveAttribute("aria-expanded", "false");
    await expectFocusOnTrigger(page);

    // Persistence: the library's tag strip surfaces the tag.
    await openLibrary(page);
    await expect(page.locator(".tag-filter .tag-chip").filter({ hasText: "stoic" })).toBeVisible();
  });

  test("Esc discards a tag draft and returns focus to the trigger", async ({ page }) => {
    await seedRows(page, { articles: [TAGGED_ARTICLE] });
    await page.goto(`${BASE}/#/article/${TAGGED_ARTICLE.id}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 10_000 });

    const dialog = readingDetailsDialog(page);
    await detailsTrigger(page).click();
    await readingDetailsTagInput(page).fill("discarded");
    await readingDetailsTagInput(page).press("Enter");
    // Escape first clears the picker's own state, then closes the dialog.
    await page.keyboard.press("Escape");
    if (await dialog.isVisible()) await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expectFocusOnTrigger(page);

    await detailsTrigger(page).click();
    await expect(dialog.locator(".tag-picker-chips .tag-picker-pill")).toHaveCount(0);
  });

  test("a built-in article explains its details can't be changed", async ({ page }) => {
    await openArticle(page);
    await detailsTrigger(page).click();
    const dialog = readingDetailsDialog(page);
    await expect(dialog.getByText(/comes with Keepbook/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });

  test("drawer export announces", async ({ page }) => {
    await openArticle(page);

    // Open the annotations drawer via the header trigger (count-suffix-
    // tolerant — the aria-label carries ", N" when highlights exist).
    await page.getByRole("button", { name: /^Highlights and notes/ }).click();
    await expect(page.locator("dialog.annotations-drawer")).toBeVisible();

    // The relocated Export button lives in the drawer header row.
    const exportButton = page
      .locator("dialog.annotations-drawer")
      .getByRole("button", { name: "Export highlights" });
    await expect(exportButton).toBeVisible();

    // Download fires (the 09-01 acceptDownloads pattern).
    const downloadPromise = page.waitForEvent("download", { timeout: 20_000 });
    await exportButton.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("highlights-");

    // A visually-hidden announcement region (the 09-05 export announce in
    // ArticleView, found by its text: #205 added another hidden status
    // region) carries the "Exported" phrase.
    await expect(
      page.locator("main [role='status'].visually-hidden").filter({ hasText: /Exported/ }),
    ).toHaveCount(1);
  });

  test("a11y: the open Reading details dialog has zero serious/critical WCAG violations", async ({
    page,
  }) => {
    await seedRows(page, { articles: [TAGGED_ARTICLE] });
    await page.goto(`${BASE}/#/article/${TAGGED_ARTICLE.id}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 10_000 });
    await detailsTrigger(page).click();
    await expect(readingDetailsDialog(page)).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    const serious = seriousViolations(results);
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  });
});
