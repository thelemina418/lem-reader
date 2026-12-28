// tests/e2e/library/shelf.spec.ts
// Issue #207 — the shelf (CONTEXT.md "Shelf", "Cover", "Book page") in a real
// browser:
//   - Covers mode puts the view's books on the shelf above the article rows
//     (Unfinished → unfinished books; All → every book, in library order);
//     Rows mode (chosen in Settings) puts them back among the rows;
//   - the book actions float over the library: opening them moves nothing
//     (issue #239);
//   - keyboard: one stop per tile link, then its book actions; the actions
//     disclose Chapters → the book page, whose h1 takes focus;
//   - an uploaded EPUB that declares a cover shows it (stored downscaled);
//     a book without one shows the typeset cover and the book page's hint;
//   - export → import carries the cover to a fresh library;
//   - the book page for a book that is not there is a calm not-found page;
//   - axe-clean library (Covers) and book page; no sideways scroll at 360,
//     320 and 200% zoom; 44px targets; nothing animates under reduced motion;
//   - the Cover size slider (issue #244) resizes the covers, from the
//     keyboard too, is kept across a reload, shows only with covers and an
//     open Books section, and its largest step never scrolls sideways.
//
// WebKit cannot put Blobs into IndexedDB under Playwright (the Phase 20
// boundary), so the cover cells skip it like every other image-save cell.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";
import { coverImageBook } from "../../unit/server/epub-fixtures";
import {
  READING,
  READING_C,
  UNREAD,
  UNREAD_C,
  openLibrary,
  seedShelf,
  shelf,
  tileTitles,
} from "./_shelfSeed";
import { openAddDialog, pickSource, setOpenAfterAdding, awaitQuietClosed } from "./add-dialog";
import {
  openSettings,
  prepareFreshPage,
  readAllRows,
  readRow,
  settingsStatus,
} from "../portability/_portability";
import { expandSettingsGroup, openSettingsPanel } from "../settings";
import { LIBRARY_HEADING } from "../_library";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] as const;

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `${label}: page scrolls sideways`).toBeLessThanOrEqual(clientWidth);
}

test.beforeEach(async ({ page, browserName }) => {
  test.skip(
    browserName === "webkit",
    "WebKit engine boundary: Playwright's WebKit cannot put Blob values into IndexedDB — the shelf's cover cells are image-save cells; chromium/firefox carry the proof",
  );
  await prepareFreshPage(page);
});

test.describe("the shelf (issue #207)", () => {
  test("Covers: the view's books on the shelf above the articles, in library order; Rows puts them back", async ({
    page,
  }) => {
    await seedShelf(page);

    // Unfinished (the landing): the unfinished books, newest first.
    await openLibrary(page, "#/");
    await expect(tileTitles(page)).toHaveText(["Harbour Charts", "The Lighthouse Keeper"]);
    // The shelf sits above the article rows; no book appears as a row.
    const shelfBox = (await shelf(page).boundingBox())!;
    const listBox = (await page.locator(".library-list").boundingBox())!;
    expect(shelfBox.y + shelfBox.height).toBeLessThanOrEqual(listBox.y + 1);
    await expect(page.locator(".library-list > li.book-row")).toHaveCount(0);
    await expect(page.locator(".library-list > li").first()).toBeVisible();

    // The tile: a real cover for the book that declared one, typeset for
    // the others; progress as text for the book in progress.
    const harbour = shelf(page).locator(".shelf-tile").filter({ hasText: "Harbour Charts" });
    await expect(harbour.locator(".book-cover-box")).toHaveAttribute("data-cover", "image");
    await expect(harbour.locator("img")).toHaveJSProperty("complete", true);
    expect(await harbour.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(
      240,
    );
    const keeper = shelf(page).locator(".shelf-tile").filter({ hasText: "The Lighthouse Keeper" });
    await expect(keeper.locator(".book-cover-box")).toHaveAttribute("data-cover", "typeset");
    await expect(keeper.locator(".library-progress-label")).toHaveText(/^\d+% read$/);
    await expect(
      keeper.getByRole("link", { name: "The Lighthouse Keeper", exact: true }),
    ).toHaveAttribute("href", `#/article/${READING_C[0]!.id}`);

    // All: every book, the finished one with its Finished mark.
    await page
      .getByRole("navigation", { name: "Library views" })
      .getByRole("link", { name: /^All/ })
      .click();
    await expect(tileTitles(page)).toHaveText([
      "Harbour Charts",
      "The Lighthouse Keeper",
      "A Finished Voyage",
    ]);
    await expect(
      shelf(page)
        .locator(".shelf-tile")
        .filter({ hasText: "A Finished Voyage" })
        .locator(".finished-mark"),
    ).toBeVisible();

    // Rows: chosen in Settings, the shelf goes and the books are rows again.
    const panel = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Appearance");
    await panel
      .getByRole("group", { name: "Books shown as" })
      .getByRole("radio", { name: "Rows" })
      .check();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(shelf(page)).toHaveCount(0);
    // The choice is stored with this device's settings (the debounced write).
    await expect
      .poll(
        async () =>
          ((await readRow(page, "settings", "reader-prefs"))?.value as { booksShownAs?: string })
            ?.booksShownAs,
      )
      .toBe("rows");
    await expect(page.locator(".library-list > li.book-row")).toHaveCount(3);
    await page.reload();
    await expect(page.locator(".library-list > li.book-row")).toHaveCount(3, { timeout: 10_000 });
    await expect(shelf(page)).toHaveCount(0);
  });

  test("book actions float over the library: opening them moves nothing (issue #239)", async ({
    page,
  }) => {
    await seedShelf(page);
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await openLibrary(page, "#/all");
      await expect(tileTitles(page)).toHaveCount(3);
      const list = page.locator(".library-list");
      const toggle = page.getByRole("button", { name: "Book actions for The Lighthouse Keeper" });
      // Scroll first: boxes are viewport-relative, and the click must not
      // be what moves them.
      await toggle.scrollIntoViewIfNeeded();
      const shelfBefore = (await shelf(page).boundingBox())!;
      const listBefore = (await list.boundingBox())!;

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const menu = page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
      await expect(menu).toBeVisible();

      // Nothing after the shelf moved, and the shelf kept its height.
      expect(await list.boundingBox(), `library list @${width}`).toEqual(listBefore);
      expect(await shelf(page).boundingBox(), `shelf @${width}`).toEqual(shelfBefore);

      // The panel drops under the button, inside the viewport, and paints
      // over whatever is below it (hit-testing lands on the panel).
      const toggleBox = (await toggle.boundingBox())!;
      const menuBox = (await menu.boundingBox())!;
      expect(menuBox.y).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height);
      expect(menuBox.x).toBeGreaterThanOrEqual(0);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
      const onTop = await menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 6);
        return hit !== null && el.contains(hit);
      });
      expect(onTop, `panel paints on top @${width}`).toBe(true);
      await expectNoSidewaysScroll(page, `open book actions @${width}`);

      // A press outside closes it.
      // Below the panel, kept inside the viewport: a begun book's panel also
      // carries Mark unread (issue #259) and can reach near the bottom.
      await page.mouse.click(5, Math.min(menuBox.y + menuBox.height + 40, 800 - 5));
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeHidden();
    }
  });

  test("keyboard: tile link, then its book actions, then the next tile; Chapters opens the book page", async ({
    page,
  }) => {
    await seedShelf(page);
    await openLibrary(page, "#/all");

    const first = shelf(page).getByRole("link", { name: "Harbour Charts", exact: true });
    await first.focus();
    await page.keyboard.press("Tab");
    const actions = page.getByRole("button", { name: "Book actions for Harbour Charts" });
    await expect(actions).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      shelf(page).getByRole("link", { name: "The Lighthouse Keeper", exact: true }),
    ).toBeFocused();

    // Open the second book's actions from the keyboard; Escape closes them
    // and returns focus to the button.
    await page.keyboard.press("Tab");
    const keeperActions = page.getByRole("button", {
      name: "Book actions for The Lighthouse Keeper",
    });
    await expect(keeperActions).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(keeperActions).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    const chapters = page.getByRole("link", { name: "Chapters of The Lighthouse Keeper" });
    await expect(chapters).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(keeperActions).toBeFocused();
    await expect(keeperActions).toHaveAttribute("aria-expanded", "false");
    await expect(chapters).toBeHidden();

    // Chapters → the book page; its h1 takes focus and names the tab.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`#/book/${READING.id}$`));
    const h1 = page.getByRole("heading", { level: 1, name: "The Lighthouse Keeper" });
    await expect(h1).toBeFocused({ timeout: 10_000 });
    await expect(page).toHaveTitle("The Lighthouse Keeper — Keepbook");

    // The book page: progress, the typeset hint, and every chapter with its
    // own progress, reachable in order from the keyboard.
    await expect(page.locator(".book-page .library-progress-label")).toHaveText(/^\d+% read$/);
    await expect(
      page.getByText("Reprocess with the original file to show its cover."),
    ).toBeVisible();
    const chapterList = page.locator(".book-chapter-list > li");
    await expect(chapterList).toHaveCount(2);
    await expect(chapterList.first().locator(".library-progress-label")).toHaveText(/^\d+% read$/);
    const continueReading = page
      .locator(".book-page")
      .getByRole("link", { name: "Continue reading" });
    await expect(continueReading).toHaveAttribute("href", `#/article/${READING_C[0]!.id}`);
    await page.keyboard.press("Tab");
    await expect(continueReading).toBeFocused();
    await page.keyboard.press("Tab");
    // Issue #221 — the book's Reading details sit among its actions.
    await expect(page.getByRole("button", { name: "Reading details" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Reprocess" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Remove book" })).toBeFocused();

    // Back to the library returns to the shelf.
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(tileTitles(page)).toHaveCount(2);
  });

  test("a book with a stored cover shows it on its page, without the reprocess hint", async ({
    page,
  }) => {
    await seedShelf(page);
    await gotoThenReload(page, `${BASE}/#/book/${UNREAD.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "Harbour Charts" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator(".book-page .book-cover-box")).toHaveAttribute("data-cover", "image");
    await expect(page.getByText("Reprocess with the original file to show its cover.")).toHaveCount(
      0,
    );
    await expect(page.getByRole("link", { name: "Start reading" })).toHaveAttribute(
      "href",
      `#/article/${UNREAD_C[0]!.id}`,
    );
  });

  test("the book page for a book that is not in the library is a calm not-found page", async ({
    page,
  }) => {
    await gotoThenReload(page, `${BASE}/#/book/epub-nosuchbook1`);
    await expect(page.getByRole("heading", { level: 1, name: "Book not found" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("This book isn't in your library.")).toBeVisible();
    await expect(page).toHaveTitle("Book — Keepbook");
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  });

  test("an uploaded EPUB's declared cover is stored downscaled and shown; export → import carries it", async ({
    page,
    browser,
  }) => {
    await openAddDialog(page);
    await pickSource(page, "file");
    await setOpenAfterAdding(page, false);
    await page.locator("input#ingest-file").setInputFiles({
      name: "lighthouse.epub",
      mimeType: "application/epub+zip",
      buffer: Buffer.from(coverImageBook()),
    });
    await page.getByRole("button", { name: /add file/i }).click();
    await awaitQuietClosed(page);

    const tile = shelf(page).locator(".shelf-tile").filter({ hasText: "The Lighthouse Keeper" });
    await expect(tile.locator(".book-cover-box")).toHaveAttribute("data-cover", "image", {
      timeout: 15_000,
    });
    // The 420×660 cover is stored at most 600px tall.
    const natural = await tile.locator("img").evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight };
    });
    expect(natural.h).toBe(600);
    expect(natural.w).toBe(Math.round((420 * 600) / 660));
    const books = await readAllRows(page, "books");
    expect(books).toHaveLength(1);
    const book = books[0] as { id: string; coverAssetId?: string };
    expect(book.coverAssetId).toMatch(/^img-[a-z0-9]{12}$/);
    const coverRow = await readRow(page, "assets", [book.id, book.coverAssetId!]);
    expect(coverRow).not.toBeNull();

    // Export the library, import it into a fresh one: the cover travels.
    const panel = await openSettings(page);
    const downloadPromise = page.waitForEvent("download", { timeout: 20_000 });
    await panel.getByRole("button", { name: "Export library bundle" }).click();
    const bundlePath = await (await downloadPromise).path();
    expect(bundlePath).toBeTruthy();

    const machineB = await browser.newContext();
    try {
      const pageB = await machineB.newPage();
      await prepareFreshPage(pageB);
      const panelB = await openSettings(pageB);
      await panelB.locator('input[type="file"][accept=".zip"]').setInputFiles(bundlePath!);
      const preview = pageB.locator("dialog.import-preview");
      await expect(preview).toBeVisible({ timeout: 15_000 });
      await preview.getByRole("button", { name: "Import", exact: true }).click();
      await expect(settingsStatus(pageB)).toContainText("Imported", { timeout: 15_000 });
      const importedBook = (await readRow(pageB, "books", book.id)) as { coverAssetId?: string };
      expect(importedBook.coverAssetId).toBe(book.coverAssetId);
      const importedCover = await readRow(pageB, "assets", [book.id, book.coverAssetId!]);
      expect(importedCover?.byteLength).toBe(coverRow!.byteLength);

      await pageB.keyboard.press("Escape");
      await pageB.reload();
      const tileB = shelf(pageB)
        .locator(".shelf-tile")
        .filter({ hasText: "The Lighthouse Keeper" });
      await expect(tileB.locator(".book-cover-box")).toHaveAttribute("data-cover", "image", {
        timeout: 15_000,
      });
    } finally {
      await machineB.close();
    }
  });

  test("axe-clean library shelf and book page", async ({ page }) => {
    await seedShelf(page);
    await openLibrary(page, "#/all");
    await expect(tileTitles(page)).toHaveCount(3);
    await page.getByRole("button", { name: "Book actions for Harbour Charts" }).click();
    // Opening the menu scrolls the page just enough to show it, which can
    // park the Books section's toggle under the sticky band — a scroll
    // position, not a target size. Audit from the top with the menu open.
    await page.evaluate(() => window.scrollTo(0, 0));
    let results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    let serious = results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

    await page.getByRole("link", { name: "Chapters of Harbour Charts" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Harbour Charts" })).toBeVisible();
    results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    serious = results.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

    await page.goto(`${BASE}/#/book/epub-nosuchbook1`);
    await expect(page.getByRole("heading", { level: 1, name: "Book not found" })).toBeVisible();
    results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    serious = results.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  });

  test("no sideways scroll at 360, 320 and 200% zoom; 44px targets; still under reduced motion", async ({
    page,
  }) => {
    await seedShelf(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // 640 CSS px is a 1280px window at 200% zoom.
    for (const width of [640, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await openLibrary(page, "#/all");
      await expect(tileTitles(page)).toHaveCount(3);
      await page.getByRole("button", { name: "Book actions for The Lighthouse Keeper" }).click();
      await expectNoSidewaysScroll(page, `library @${width}`);
      const columns = await shelf(page)
        .locator(".shelf-grid")
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
      expect(columns, `shelf columns @${width}`).toBeGreaterThanOrEqual(width >= 360 ? 2 : 1);

      for (const target of [
        shelf(page).getByRole("link", { name: "The Lighthouse Keeper", exact: true }),
        page.getByRole("button", { name: "Book actions for The Lighthouse Keeper" }),
        page.getByRole("link", { name: "Chapters of The Lighthouse Keeper" }),
        page.getByRole("button", { name: "Reprocess The Lighthouse Keeper" }),
        page.getByRole("button", { name: "Remove The Lighthouse Keeper from library" }),
      ]) {
        const box = (await target.boundingBox())!;
        expect(box.width, `width @${width}`).toBeGreaterThanOrEqual(44);
        expect(box.height, `height @${width}`).toBeGreaterThanOrEqual(44);
      }
      // Nothing on the shelf animates under reduced motion.
      const moving = await shelf(page).evaluate(
        (root) =>
          [root, ...root.querySelectorAll("*")].filter((el) => {
            const cs = getComputedStyle(el);
            const transition = cs.transitionDuration.split(",").some((d) => parseFloat(d) > 0.01);
            return transition || cs.animationName !== "none";
          }).length,
      );
      expect(moving, `animated shelf elements @${width}`).toBe(0);

      await page.goto(`${BASE}/#/book/${READING.id}`);
      await expect(
        page.getByRole("heading", { level: 1, name: "The Lighthouse Keeper" }),
      ).toBeVisible();
      await expect(page.locator(".book-chapter-list > li")).toHaveCount(2);
      await expectNoSidewaysScroll(page, `book page @${width}`);
    }
  });

  test("Cover size (issue #244): resizes the covers, keyboard-operable, kept across reload, only with covers", async ({
    page,
  }) => {
    await seedShelf(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openLibrary(page, "#/all");
    await expect(tileTitles(page)).toHaveCount(3);
    const slider = page.getByRole("slider", { name: "Cover size" });
    const coverWidth = () =>
      shelf(page)
        .locator(".book-cover-box")
        .first()
        .evaluate((el) => el.getBoundingClientRect().width);

    // The default is the middle step: the shelf's original 168px covers.
    await expect(slider).toHaveValue("3");
    await expect(slider).toHaveAttribute("aria-valuetext", "Medium");
    expect(await coverWidth()).toBeCloseTo(168, 0);

    // Arrow keys step it; each step resizes the covers, which keep 2:3.
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveValue("4");
    await expect(slider).toHaveAttribute("aria-valuetext", "Large");
    await expect.poll(coverWidth).toBeCloseTo(208, 0);
    await page.keyboard.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", "Largest");
    await expect.poll(coverWidth).toBeCloseTo(256, 0);
    const box = (await shelf(page).locator(".book-cover-box").first().boundingBox())!;
    expect(box.height / box.width).toBeCloseTo(1.5, 1);
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", "Smallest");
    await expect.poll(coverWidth).toBeCloseTo(88, 0);
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveValue("2");
    await expect.poll(coverWidth).toBeCloseTo(128, 0);

    // Kept on this device: stored, and restored after a reload.
    await expect
      .poll(
        async () =>
          ((await readRow(page, "settings", "reader-prefs"))?.value as { shelfCoverSize?: number })
            ?.shelfCoverSize,
      )
      .toBe(2);
    await openLibrary(page, "#/all");
    await expect(tileTitles(page)).toHaveCount(3);
    await expect(slider).toHaveValue("2");
    expect(await coverWidth()).toBeCloseTo(128, 0);

    // Hidden while the Books section is collapsed, like its sort.
    const toggle = page.getByRole("button", { name: /^Books/ });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(slider).toHaveCount(0);
    await toggle.click();
    await expect(slider).toBeVisible();

    // Rows has no covers to size: no slider.
    const panel = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Appearance");
    await panel
      .getByRole("group", { name: "Books shown as" })
      .getByRole("radio", { name: "Rows" })
      .check();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page.locator(".library-list > li.book-row")).toHaveCount(3);
    await expect(slider).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Sort books by" })).toBeVisible();
  });

  test("Cover size (issue #244): several small covers per row on a phone; the largest never scrolls sideways", async ({
    page,
  }) => {
    await seedShelf(page);
    const columns = () =>
      shelf(page)
        .locator(".shelf-grid")
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    await page.setViewportSize({ width: 375, height: 800 });
    await openLibrary(page, "#/all");
    await expect(tileTitles(page)).toHaveCount(3);
    const slider = page.getByRole("slider", { name: "Cover size" });
    await slider.focus();
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", "Smallest");
    await expect.poll(columns, "smallest @375").toBeGreaterThanOrEqual(3);
    await expectNoSidewaysScroll(page, "smallest @375");

    await page.keyboard.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", "Largest");
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(columns, `largest @${width}`).toBe(1);
      await expectNoSidewaysScroll(page, `largest @${width}`);
      const shelfBox = (await shelf(page).boundingBox())!;
      const coverBox = (await shelf(page).locator(".book-cover-box").first().boundingBox())!;
      expect(coverBox.x + coverBox.width, `cover inside the shelf @${width}`).toBeLessThanOrEqual(
        shelfBox.x + shelfBox.width + 0.5,
      );
    }
  });
});
