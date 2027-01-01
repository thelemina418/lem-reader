// tests/e2e/toc/toc-book-chapters.spec.ts
// A book's Contents (CONTEXT.md **Contents entry**): the panel lists the
// book's chapters in order with the open chapter's headings nested beneath
// its row, and choosing another chapter opens it at its START — never at the
// reader's saved place in it — after the departing chapter flushes its real
// position (not the end-pin: a jump is not a finish). Back returns.
//
// Seeded as raw Dexie rows through the shipped schemas (the book-crossing
// corpus discipline), at the 360×640 geometry where each chapter paginates
// across several pages.
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { CanonicalArticle, Book } from "../../../src/content/schema";
import { normalizeText, graphemeClusters } from "../../../src/content/normalizeText";
import { seedStoreRows } from "../library/seedStoreRows";
import { prepareFreshPage } from "../portability/_portability";
import {
  markPaginationEpoch,
  readPagination,
  waitForPaginationSettled,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "../pagination/_harness";
import { BASE } from "../_base";

const BOOK_ID = "tbc-book";

function chapter(id: string, title: string, chapterIndex: number, seed: string): CanonicalArticle {
  const para = (i: number) => ({
    kind: "paragraph",
    content: [
      {
        text: `${seed} Passage ${i} keeps a steady count of the harbor's small weather, long enough to wrap across several composed lines at the narrow geometry, the way a patient ledger fills a page without hurrying. The tide table beneath it stays honest from beginning to end.`,
        marks: [],
      },
    ],
  });
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: [
      { kind: "heading", level: 2, content: [{ text: `${seed} Moorings`, marks: [] }] },
      ...[1, 2, 3, 4].map(para),
      { kind: "heading", level: 2, content: [{ text: `${seed} Open water`, marks: [] }] },
      ...[5, 6, 7, 8].map(para),
    ],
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

const C1 = chapter("tbc-c1", "Chapter 1. The Ledger", 0, "First.");
const C2 = chapter("tbc-c2", "Chapter 2. The Bell", 1, "Second.");
const C3 = chapter("tbc-c3", "Chapter 3. The Almanac", 2, "Third.");
const CHAPTERS = [C1, C2, C3];
const BOOK: Book = BookSchema.parse({
  id: BOOK_ID,
  title: "The Contents Almanac",
  authors: [],
  language: "en",
  chapterArticleIds: CHAPTERS.map((c) => c.id),
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"1".repeat(64)}`,
  tags: [],
  addedAt: "2026-12-01T00:00:00.000Z",
});

function nav(page: Page) {
  return page.getByRole("navigation", { name: "Table of contents" });
}

async function openChapter(page: Page, c: CanonicalArticle): Promise<void> {
  // A hash route swap keeps the page alive: wait for a FRESH publication,
  // never the previous chapter's settled state.
  await markPaginationEpoch(page);
  await page.goto(`${BASE}/#/article/${c.id}`);
  await expect(page.getByRole("heading", { level: 1, name: c.provenance.title })).toBeVisible({
    timeout: 10_000,
  });
  await waitForRepagination(page);
  await waitForPaginationSettled(page);
}

async function turnForward(page: Page): Promise<void> {
  const before = await readPagination(page);
  await page.keyboard.press("ArrowRight");
  await waitForTurnAcknowledged(page, before!, "next");
}

async function openToc(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Table of contents" }).click();
  await expect(page.locator(".toc-panel")).toBeVisible();
}

async function savedOffset(page: Page, articleId: string): Promise<number | null> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise<{ articleId?: string; graphemeOffset?: number }[]>(
      (resolve, reject) => {
        const req = db.transaction("location", "readonly").objectStore("location").getAll();
        req.onsuccess = () => resolve(req.result as never);
        req.onerror = () => reject(req.error);
      },
    );
    db.close();
    return rows.filter((r) => r.articleId === id).at(-1)?.graphemeOffset ?? null;
  }, articleId);
}

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedStoreRows(page, "books", [BOOK]);
  await seedStoreRows(
    page,
    "articles",
    CHAPTERS.map((c) => ({ ...c, bookId: BOOK_ID })),
  );
  await page.setViewportSize({ width: 360, height: 640 });
});

test("lists the book's chapters with the open chapter's headings beneath it", async ({ page }) => {
  await openChapter(page, C2);
  await openToc(page);
  const rows = nav(page).locator(":scope > ul > li");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByRole("link")).toHaveText([C1.provenance.title]);
  await expect(rows.nth(1).getByRole("link")).toHaveText([
    C2.provenance.title,
    "Second. Moorings",
    "Second. Open water",
  ]);
  await expect(rows.nth(2).getByRole("link")).toHaveText([C3.provenance.title]);
  await expect(nav(page).getByText("Top of chapter")).toHaveCount(0);
});

test("choosing a chapter opens it at its start, flushes the departing place, and Back returns", async ({
  page,
}) => {
  // A saved place mid-way through chapter 3 — Contents must not resume it.
  await openChapter(page, C3);
  await turnForward(page);
  await expect.poll(() => savedOffset(page, C3.id)).toBeGreaterThan(0);

  // Read into chapter 1, then jump from its Contents.
  await openChapter(page, C1);
  await turnForward(page);
  const departing = (await readPagination(page))!.anchorOffset;
  expect(departing).toBeGreaterThan(0);

  await openToc(page);
  await markPaginationEpoch(page);
  await nav(page).getByRole("link", { name: C3.provenance.title }).click();
  await page.waitForURL(new RegExp(`#/article/${C3.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: C3.provenance.title })).toBeVisible();
  await waitForRepagination(page);

  await expect
    .poll(async () => {
      const dev = await readPagination(page);
      return { page: dev?.currentPageIdx, anchor: dev?.anchorOffset };
    })
    .toEqual({ page: 0, anchor: 0 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el instanceof HTMLHeadingElement && el.tagName === "H1" ? el.textContent : null;
      }),
    )
    .toBe(C3.provenance.title);

  // The departing chapter kept its real place — a jump is not a finish.
  const c1Total = graphemeClusters(normalizeText(C1), C1.lang).length;
  const flushed = await savedOffset(page, C1.id);
  expect(flushed).toBe(departing);
  expect(flushed).toBeLessThan(c1Total);

  await markPaginationEpoch(page);
  await page.goBack();
  await page.waitForURL(new RegExp(`#/article/${C1.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: C1.provenance.title })).toBeVisible();
});
