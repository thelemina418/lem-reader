// tests/e2e/library/book-display-overrides.spec.ts
// Issue #220 — one name everywhere: a book row seeded with reader-owned
// overrides (readerTitle / readerAuthor) shows the overridden name on the
// shelf tile and its typeset cover, in library search, on the book page
// (h1, author, tab title) and in the reader's book line — never the
// ingested name. The derivation's truth table lives in the unit suite
// (tests/unit/library/effective-book-metadata.test.ts); this spec proves
// the real surfaces read through it.
import { test, expect } from "@playwright/test";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import { BASE } from "../_base";
import { prepareFreshPage, seedRows } from "../portability/_portability";
import { openLibrary, shelf } from "./_shelfSeed";

const HASH0 = `sha256:${"0".repeat(64)}`;
const BOOK_ID = "epub-renamedbook1";
const INGESTED = "Ingested Tidewater Almanac";
const RENAMED = "Reader Named Saltmarsh";

const CHAPTER = ArticleSchema.parse({
  id: `${BOOK_ID}-c00`,
  revision: 1,
  lang: "en",
  provenance: {
    title: "Chapter 1. High Water",
    retrievedAt: "2026-08-20T00:00:00.000Z",
    originalHtmlHash: HASH0,
  },
  blocks: [
    {
      kind: "paragraph",
      content: [{ text: "The tide came over the sea wall twice that autumn.", marks: [] }],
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
  authors: ["Ingrid Ingested", "Otto Original"],
  language: "en",
  chapterArticleIds: [CHAPTER.id],
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"2".repeat(64)}`,
  tags: [],
  addedAt: "2026-08-23T00:00:00.000Z",
  readerTitle: RENAMED,
  readerAuthor: "R. Reader",
});

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedRows(page, {
    books: [BOOK] as unknown as Record<string, unknown>[],
    articles: [{ ...CHAPTER, bookId: BOOK_ID }] as unknown as Record<string, unknown>[],
  });
});

test("a book's overrides name it on the shelf, cover, search, book page and reader", async ({
  page,
}) => {
  // Shelf tile + typeset cover.
  await openLibrary(page, "#/all");
  const tile = shelf(page).locator(".shelf-tile").filter({ hasText: RENAMED });
  await expect(tile.locator(".shelf-title")).toHaveText(RENAMED);
  await expect(tile.locator(".shelf-author")).toHaveText("R. Reader");
  await expect(tile.locator(".book-cover-typeset")).toContainText(RENAMED);
  await expect(page.getByText(INGESTED)).toHaveCount(0);

  // Search matches the name the reader sees, not the ingested one.
  const search = page.locator("input#library-search");
  await search.fill("saltmarsh");
  await expect(shelf(page).locator(".shelf-title")).toHaveText([RENAMED]);
  await search.fill("tidewater");
  await expect(page.locator(".shelf-title")).toHaveCount(0);
  await search.fill("");

  // The book page.
  await page.goto(`${BASE}/#/book/${BOOK_ID}`);
  await expect(page.getByRole("heading", { level: 1, name: RENAMED })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".book-page-author")).toHaveText("R. Reader");
  await expect(page).toHaveTitle(`${RENAMED} — Keepbook`);
  await expect(page.getByText(INGESTED)).toHaveCount(0);

  // The reader's book line for a chapter.
  await page.goto(`${BASE}/#/article/${CHAPTER.id}`);
  await expect(page.locator(".book-context")).toContainText(RENAMED, { timeout: 10_000 });
  await expect(page.locator(".book-context")).not.toContainText(INGESTED);
});
