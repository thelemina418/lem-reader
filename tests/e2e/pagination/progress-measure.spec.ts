// tests/e2e/pagination/progress-measure.spec.ts
// Issue #206 — the page indicator's progress measures (CONTEXT.md "Progress
// measure", "Book progress"), in a real browser over a seeded three-chapter
// book (the book-crossing.spec corpus discipline: schema-valid rows built in
// Node through the SHIPPED schemas, no ingestion in the loop).
//
//   - Pressing the indicator in a book chapter steps page → chapter → book
//     progress → pages left → page, its accessible name saying what it shows
//     and what the next press does; a press never turns the page.
//   - Book progress is text read: the finished first chapter plus the
//     position in the open one, over the book's text — and the library row
//     shows the same figure.
//   - The choice persists across a reload and is the one checked in
//     Settings; choosing in Settings changes the indicator.
//   - The polite "Page N of M." turn announcement still speaks.
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema, BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { CanonicalArticle, Book } from "../../../src/content/schema";
import { mainTextLength } from "../../../src/content/normalizeText";
import { seedStoreRows } from "../library/seedStoreRows";
import { prepareFreshPage } from "../portability/_portability";
import { readPagination, waitForPaginationSettled, waitForTurnAcknowledged } from "./_harness";
import { showSettingsGroup, openSettingsPanel } from "../settings";
import { BASE } from "../_base";

const BOOK_ID = "pm-book";

function paragraphs(n: number, seed: string): string[] {
  return Array.from(
    { length: n },
    (_, i) =>
      `${seed} Passage ${i + 1} keeps a steady count of the harbor's small weather, and entry ${i + 1} runs long enough to wrap across several composed lines at the narrow geometry, the way a patient ledger fills a page without hurrying. The tide table beneath it stays honest, and the keeper signs each entry with the same unhurried flourish.`,
  );
}

function makeChapter(id: string, title: string, chapterIndex: number, n: number): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: paragraphs(n, title).map((text) => ({
      kind: "paragraph",
      content: [{ text, marks: [] }],
    })),
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId: BOOK_ID,
      chapterIndex,
    },
  });
}

// Chapters of different lengths, so text-weighted book progress differs
// from a chapters-finished count.
const C1 = makeChapter("pm-c1", "The Ledger of Tides", 0, 4);
const C2 = makeChapter("pm-c2", "The Bell Founders", 1, 12);
const C3 = makeChapter("pm-c3", "The Lantern Room", 2, 20);
const CHAPTERS = [C1, C2, C3];
const BOOK: Book = BookSchema.parse({
  id: BOOK_ID,
  title: "The Measured Almanac",
  authors: ["Ada Author"],
  language: "en",
  chapterArticleIds: CHAPTERS.map((c) => c.id),
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"2".repeat(64)}`,
  tags: [],
  addedAt: "2026-12-01T00:00:00.000Z",
});
const LENGTH = Object.fromEntries(CHAPTERS.map((c) => [c.id, mainTextLength(c)]));
const BOOK_LENGTH = CHAPTERS.reduce((sum, c) => sum + LENGTH[c.id]!, 0);

/** The figure both surfaces show: whole percent, rounded down. */
function percentOf(read: number): string {
  return `${Math.floor((read / BOOK_LENGTH) * 100)}%`;
}

async function seedCorpus(page: Page): Promise<void> {
  await seedStoreRows(page, "books", [BOOK]);
  await seedStoreRows(
    page,
    "articles",
    CHAPTERS.map((article) => ({ ...article, bookId: BOOK_ID })),
  );
  // The first chapter is finished (its end pin), read before the second.
  await seedStoreRows(page, "location", [
    LocationRecordSchema.parse({
      schemaVersion: 1,
      articleId: C1.id,
      revision: 1,
      graphemeOffset: LENGTH[C1.id],
      savedAt: "2026-12-02T00:00:00.000Z",
    }),
  ]);
}

async function openChapter(page: Page, chapter: CanonicalArticle): Promise<void> {
  await page.goto(`${BASE}/#/article/${chapter.id}`);
  await expect(page.getByRole("heading", { level: 1, name: chapter.provenance.title })).toBeVisible(
    { timeout: 10_000 },
  );
  await waitForPaginationSettled(page);
}

const indicator = (page: Page) => page.locator("button.page-indicator");

/** The open chapter's current anchor, as the surface reports it (DEV hook). */
async function anchorOffset(page: Page): Promise<number> {
  const state = await readPagination(page);
  expect(state?.anchorOffset, "the DEV pagination hook carries the anchor").toBeDefined();
  return state!.anchorOffset!;
}

/** Read one IndexedDB store's rows (the app's own database). */
async function readStore(page: Page, store: string): Promise<Record<string, unknown>[]> {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const req = db.transaction(name, "readonly").objectStore(name).getAll();
      req.onsuccess = () => resolve(req.result as Record<string, unknown>[]);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows;
  }, store);
}

async function storedProgressMeasure(page: Page): Promise<unknown> {
  const rows = await readStore(page, "settings");
  const value = rows[0]?.value as { progressMeasure?: unknown } | undefined;
  return value?.progressMeasure;
}

async function storedOffset(page: Page, articleId: string): Promise<unknown> {
  const rows = await readStore(page, "location");
  return rows.find((row) => row.articleId === articleId)?.graphemeOffset;
}

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedCorpus(page);
  await page.setViewportSize({ width: 360, height: 640 });
});

test.describe("progress measures (issue #206)", () => {
  test("pressing the indicator steps through the measures without turning the page", async ({
    page,
  }) => {
    // The page footer: from 640px up the indicator shares a chapter's first
    // page with the centered chapter link (phones drop it there — below).
    await page.setViewportSize({ width: 800, height: 640 });
    await openChapter(page, C2);
    const total = (await readPagination(page))!.pagesLength;
    expect(total, "the chapter spans several pages").toBeGreaterThan(2);
    const button = indicator(page);

    await expect(button).toHaveText(`1 of ${total}`);
    await expect(button).toHaveAccessibleName(`Page 1 of ${total}. Show chapter number.`);
    // The orientation label is in the DOM (the turn announce reads it) but
    // the footer drops it beside the centered chapter link.
    await expect(page.locator(".reading-orientation")).toHaveText("Chapter 2 of 3");
    await expect(page.locator(".reading-orientation")).toBeHidden();
    // The target around the quiet 14px text fills the footer and stops there:
    // 32px with a mouse, so it never covers the page's last line; 44px on a
    // phone, whose footer is taller.
    const hitsAt = (reach: number) =>
      button.evaluate((el, reach) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        return [y - reach, y + reach].map((py) => el.contains(document.elementFromPoint(x, py)));
      }, reach);
    expect(await hitsAt(15)).toEqual([true, true]);
    expect((await hitsAt(18))[0]).toBe(false);

    await button.click();
    await expect(button).toHaveText("Chapter 2 of 3");
    await expect(button).toHaveAccessibleName("Chapter 2 of 3. Show book progress.");
    // Said once: the orientation label is not shown while the indicator
    // names the chapter (here, on a chapter's first page, the footer drops
    // it anyway for the centered chapter link).
    await expect(page.locator(".reading-orientation")).toHaveCount(0);

    await button.click();
    // Page 1 of chapter 2: the finished chapter 1, nothing more yet.
    await expect(button).toHaveText(percentOf(LENGTH[C1.id]!));
    await expect(button).toHaveAccessibleName(
      `${percentOf(LENGTH[C1.id]!)} of the book. Show pages left.`,
    );

    await button.click();
    await expect(button).toHaveText(`${total - 1} pages left`);
    await expect(button).toHaveAccessibleName(
      `${total - 1} pages left in this chapter. Show page number.`,
    );

    await button.click();
    await expect(button).toHaveText(`1 of ${total}`);
    // Four presses, still on the first page.
    expect((await readPagination(page))!.currentPageIdx).toBe(0);

    // The keyboard presses it too: Enter and Space step the measure, Space
    // never turns the page.
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toHaveText("Chapter 2 of 3");
    await page.keyboard.press(" ");
    await expect(button).toHaveText(percentOf(LENGTH[C1.id]!));
    expect((await readPagination(page))!.currentPageIdx).toBe(0);
    await expect(button).toBeFocused();
  });

  test("book progress follows the page, matches the library, persists, and shows in Settings", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 640 });
    await openChapter(page, C2);
    const button = indicator(page);
    // Choose book progress: page → chapter → book.
    await button.click();
    await button.click();
    await expect(button).toHaveText(percentOf(LENGTH[C1.id]!));

    // A turn moves book progress by the text the page held, and the polite
    // turn announcement still speaks.
    const before = (await readPagination(page))!;
    await page.keyboard.press("ArrowRight");
    await waitForTurnAcknowledged(page, before, "next");
    const anchor = await anchorOffset(page);
    const expected = percentOf(LENGTH[C1.id]! + anchor);
    await expect(button).toHaveText(expected);
    await expect(
      page.getByRole("status").filter({ hasText: `Page 2 of ${before.pagesLength}.` }),
    ).toHaveCount(1);

    // Reload once both writes have landed (the settings save and the
    // location save are debounced): the choice is remembered, and the
    // position restored.
    await expect.poll(() => storedProgressMeasure(page)).toBe("book-progress");
    await expect.poll(() => storedOffset(page, C2.id)).toBe(anchor);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: C2.provenance.title })).toBeVisible({
      timeout: 10_000,
    });
    await waitForPaginationSettled(page);
    await expect(button).toHaveText(expected);
    await expect(button).toHaveAccessibleName(`${expected} of the book. Show pages left.`);

    // Settings shows the same choice, and choosing there changes the
    // indicator.
    const panel = await openSettingsPanel(page);
    await showSettingsGroup(page, "Pages");
    const group = panel.getByRole("group", { name: "Page indicator shows" });
    await expect(group.getByRole("radio", { name: /^Book progress/ })).toBeChecked();
    await group.getByRole("radio", { name: /^Chapter in book/ }).check();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(button).toHaveText("Chapter 2 of 3");

    // The library shows the same book progress for the same book.
    await page.goto(`${BASE}/#/`);
    // Issue #207 — the book's tile on the shelf carries its progress line.
    const tile = page.locator(".shelf-tile").filter({ hasText: BOOK.title });
    await expect(tile.locator(".library-progress-label")).toHaveText(`${expected} read`);
  });

  test("full-page reading: the indicator rests hidden, reveals with the ✕ beside it, and presses", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openChapter(page, C2);
    const button = indicator(page);
    await page.keyboard.press("f");
    await expect(page.locator(".app-header")).toBeHidden();
    await waitForPaginationSettled(page);
    // At rest: transparent and out of the pointer's way.
    await expect(button).toHaveCSS("opacity", "0");
    await expect(button).toHaveCSS("pointer-events", "none");
    // Pointer movement reveals it, clear of the ✕, and a press steps it.
    await page.mouse.move(600, 400);
    await page.mouse.move(620, 410);
    await expect(button).toHaveCSS("opacity", "1");
    // The page footer: the indicator sits in the band under the page, far
    // from the ✕ and the reader bar at the top, and clear of the page.
    const box = (await button.boundingBox())!;
    const exit = (await page.getByRole("button", { name: "Exit full page" }).boundingBox())!;
    const surface = (await page.locator(".article-body.paginated-surface").boundingBox())!;
    expect(box.y, "the indicator sits clear of the ✕").toBeGreaterThanOrEqual(exit.y + exit.height);
    expect(box.y, "the indicator sits under the page").toBeGreaterThanOrEqual(
      surface.y + surface.height,
    );
    const before = (await readPagination(page))!.currentPageIdx;
    await button.click();
    await expect(button).toHaveText("Chapter 2 of 3");
    expect((await readPagination(page))!.currentPageIdx).toBe(before);
    // Keyboard focus on it keeps the controls shown.
    await button.focus();
    await page.waitForTimeout(2_500); // past the ~2s reveal
    await expect(button).toHaveCSS("opacity", "1");
  });

  test("an article that is not a book chapter offers page, its own progress, and pages left", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/essay-long-form`);
    await waitForPaginationSettled(page);
    const button = indicator(page);
    const total = (await readPagination(page))!.pagesLength;
    await expect(button).toHaveAccessibleName(`Page 1 of ${total}. Show article progress.`);
    await button.click();
    await expect(button).toHaveText("0%");
    await expect(button).toHaveAccessibleName("0% of the article. Show pages left.");
    await button.click();
    await expect(button).toHaveText(`${total - 1} pages left`);
    await button.click();
    await expect(button).toHaveText(`1 of ${total}`);
  });

  test("the indicator keeps its seat at the text column's end on every page, chapter openers included", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openChapter(page, C2);
    const seat = () =>
      page.evaluate(() => {
        const ind = document.querySelector(".page-indicator")!.getBoundingClientRect();
        const text = document
          .querySelector(".article-body.paginated-surface")!
          .getBoundingClientRect();
        return { right: Math.round(ind.right), textRight: Math.round(text.right) };
      });
    // A chapter's first page: the centered chapter link takes the middle and
    // the section name steps out; the indicator stays at the end edge.
    await expect(page.getByRole("link", { name: /^Previous chapter/ })).toBeVisible();
    const opener = await seat();
    expect(opener.right).toBe(opener.textRight);
    const before = (await readPagination(page))!;
    await page.keyboard.press("ArrowRight");
    await waitForTurnAcknowledged(page, before, "next");
    await expect(page.locator(".reading-orientation")).toBeVisible();
    expect(await seat()).toEqual(opener);
  });

  test("phones: a chapter's first page gives the footer band to the chapter link; the next page shows the indicator", async ({
    page,
  }) => {
    await openChapter(page, C2); // 360×640 (beforeEach)
    await expect(page.getByRole("link", { name: /^Previous chapter/ })).toBeVisible();
    await expect(indicator(page)).toBeHidden();
    const before = (await readPagination(page))!;
    await page.keyboard.press("ArrowRight");
    await waitForTurnAcknowledged(page, before, "next");
    await expect(indicator(page)).toBeVisible();
    await expect(indicator(page)).toHaveText(`2 of ${before.pagesLength}`);
    // Centered between the page-turn arrows, under the page.
    const box = (await indicator(page).boundingBox())!;
    const surface = (await page.locator(".article-body.paginated-surface").boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 180)).toBeLessThanOrEqual(1);
    expect(box.y).toBeGreaterThanOrEqual(surface.y + surface.height);
  });
});
