// tests/e2e/library/continue-reading.spec.ts
// Issue #242 (CONTEXT.md "Continue reading") — every in-progress reading
// gets a card (no cap of three), and the cards' layout answers to the
// window: from 640px they keep their fixed width and run sideways in a row
// that scrolls inside itself (never the page), with each card reachable by
// Tab and scrolled into view on focus; on a phone they stack, full width.
//
// Seeding: schema-built rows written straight into IndexedDB after the app
// has created its database, then a reload (the progress-recent discipline).
// Each Playwright test runs in a fresh browser context, so no clearing.
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle } from "../../../src/content/schema";
import { BASE } from "../_base";
import { seedStoreRows } from "./seedStoreRows";

const HASH = `sha256:${"4".repeat(64)}`;
const PARAGRAPHS = [
  "The morning inventory listed rope, lantern oil, and one borrowed chronometer whose owner everyone had politely forgotten.",
  "Midday brought the ferry, two letters, and a dispute about whether the west pier counts as part of the harbor at all.",
  "By evening the log was closed with a short note that the tide had been reasonable, which is the highest praise the harbor allows.",
];

function article(
  id: string,
  title: string,
  extra: { author?: string; sourceUrl?: string; meta?: Record<string, unknown> } = {},
): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      author: extra.author,
      sourceUrl: extra.sourceUrl,
      retrievedAt: "2026-08-13T00:00:00.000Z",
      originalHtmlHash: HASH,
    },
    blocks: PARAGRAPHS.map((text) => ({ kind: "paragraph", content: [{ text, marks: [] }] })),
    ...(extra.meta
      ? { ingestionMeta: { originalHtmlHash: HASH, extractionConfidence: "high", ...extra.meta } }
      : {}),
  });
}

const ARTICLES: CanonicalArticle[] = [
  article(
    "cr-1",
    "The Quiet Harbor Logbook: a year of tides, ferries, and borrowed chronometers on the west pier",
    { author: "Mara Quill", sourceUrl: "https://www.harbor-letters.example/logbook" },
  ),
  article("cr-2", "Lantern Field Guide", {
    author: "Ines Ferro",
    sourceUrl: "https://lanterns.example/guide",
  }),
  article("cr-3", "Notes on Patient Light", { meta: { source: "pdf" } }),
  article("cr-4", "A Short History of Ropes", {
    author: "Tomas Vey",
    sourceUrl: "https://ropes.example/history",
  }),
  article("cr-5", "Reading the West Pier", {
    author: "Ada Lind",
    meta: { source: "markdown" },
  }),
];

const BOOK_ID = "cr-book";
const CHAPTERS = [0, 1, 2].map((index) =>
  article(`${BOOK_ID}-c0${index}`, `Chapter ${index + 1}`, {
    meta: { source: "epub-chapter", bookId: BOOK_ID, chapterIndex: index },
  }),
);
const BOOK: Book = BookSchema.parse({
  id: BOOK_ID,
  title: "The Tide Ledger",
  authors: ["Odile Marsh"],
  language: "en",
  chapterArticleIds: CHAPTERS.map((c) => c.id),
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: HASH,
  addedAt: "2026-08-13T00:00:00.000Z",
});

/** Seed five articles and a book, all in progress (a position past the
 * opening), each read a minute apart so the order is fixed: cr-1 most
 * recent, the book last. */
async function seedInProgressLibrary(page: Page, now = new Date()): Promise<void> {
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
  await seedStoreRows(page, "articles", [...ARTICLES, ...CHAPTERS]);
  await seedStoreRows(page, "books", [BOOK]);
  const base = now.getTime();
  const at = (minutesAgo: number) => new Date(base - minutesAgo * 60_000).toISOString();
  await seedStoreRows(page, "location", [
    ...ARTICLES.map((a, i) => ({
      schemaVersion: 1,
      articleId: a.id,
      revision: 1,
      graphemeOffset: 40,
      savedAt: at(i + 1),
    })),
    {
      schemaVersion: 1,
      articleId: CHAPTERS[1]!.id,
      revision: 1,
      graphemeOffset: 40,
      savedAt: at(ARTICLES.length + 1),
    },
  ]);
  await page.reload();
}

const section = (page: Page) => page.locator(".library-section-continue-reading");
const cards = (page: Page) => section(page).locator(".continue-reading-row");

test.describe("Continue reading — every in-progress reading, rich cards (issue #242)", () => {
  test("more than three in-progress readings all appear, most recent first, and the count says so", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // At noon, so that a minute ago is still "Today" when the suite runs just
    // after midnight.
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    await page.clock.setFixedTime(noon);
    await seedInProgressLibrary(page, noon);
    await expect(cards(page)).toHaveCount(6);
    await expect(
      section(page).getByRole("heading", { level: 2, name: /^Continue reading 6$/ }),
    ).toBeVisible();
    await expect(cards(page).first()).toContainText(ARTICLES[0]!.provenance.title);
    // The first card's anatomy: author, site without www., % read, last read.
    await expect(cards(page).first()).toContainText("Mara Quill");
    await expect(cards(page).first()).toContainText("harbor-letters.example");
    await expect(cards(page).first()).toContainText(/\d+% read · Today/);
    // A file article names its kind; the book shows its chapter and cover.
    await expect(cards(page).nth(2)).toContainText("PDF file");
    const book = cards(page).last();
    await expect(book).toContainText("The Tide Ledger");
    await expect(book).toContainText("Chapter 2 of 3");
    await expect(book.locator(".continue-reading-cover .book-cover-box")).toBeVisible();
    // One link per card, named by the whole title.
    await expect(section(page).getByRole("link")).toHaveCount(6);
    await expect(
      section(page).getByRole("link", { name: ARTICLES[0]!.provenance.title, exact: true }),
    ).toHaveAttribute("href", "#/article/cr-1");
  });

  test("at 1280px the cards keep their width and the row scrolls sideways inside itself, never the page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedInProgressLibrary(page);
    await expect(cards(page)).toHaveCount(6);
    const row = section(page).locator(".continue-reading");
    const g = await row.evaluate((el) => {
      const items = [...el.querySelectorAll<HTMLElement>(".continue-reading-row")];
      const boxes = items.map((li) => li.getBoundingClientRect());
      return {
        overflowX: getComputedStyle(el).overflowX,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        tops: boxes.map((b) => Math.round(b.top)),
        widths: boxes.map((b) => Math.round(b.width)),
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        bodyOverflow: document.body.scrollWidth - document.body.clientWidth,
      };
    });
    expect(g.overflowX).toBe("auto");
    expect(g.scrollWidth, "the row overflows its own box").toBeGreaterThan(g.clientWidth);
    expect(new Set(g.tops).size, "one row of cards").toBe(1);
    // Every card the same fixed width: 18rem.
    expect(new Set(g.widths).size).toBe(1);
    expect(Math.abs(g.widths[0]! - 18 * g.rem)).toBeLessThanOrEqual(1);
    expect(g.docOverflow, "no page-level horizontal overflow").toBeLessThanOrEqual(0);
    expect(g.bodyOverflow).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => window.scrollX)).toBe(0);

    // Keyboard: focusing the last card's link scrolls it into the row's view.
    const lastLink = cards(page).last().getByRole("link");
    await lastLink.focus();
    await expect(lastLink).toBeFocused();
    await expect
      .poll(() => row.evaluate((el) => el.scrollLeft), { message: "the row scrolled" })
      .toBeGreaterThan(0);
    const inView = await row.evaluate((el) => {
      const rowBox = el.getBoundingClientRect();
      const last = el.querySelector<HTMLElement>(".continue-reading-row:last-child")!;
      const box = last.getBoundingClientRect();
      return box.left >= rowBox.left - 1 && box.right <= rowBox.right + 1;
    });
    expect(inView).toBe(true);
  });

  test("at 375px the cards stack downward, full width", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await seedInProgressLibrary(page);
    await expect(cards(page)).toHaveCount(6);
    const g = await section(page)
      .locator(".continue-reading")
      .evaluate((el) => {
        const rowBox = el.getBoundingClientRect();
        const boxes = [...el.querySelectorAll<HTMLElement>(".continue-reading-row")].map((li) =>
          li.getBoundingClientRect(),
        );
        return {
          rowWidth: rowBox.width,
          lefts: boxes.map((b) => Math.round(b.left - rowBox.left)),
          widths: boxes.map((b) => b.width),
          tops: boxes.map((b) => b.top),
          rowOverflow: el.scrollWidth - el.clientWidth,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    expect(new Set(g.lefts)).toEqual(new Set([0]));
    for (const width of g.widths) expect(Math.abs(width - g.rowWidth)).toBeLessThanOrEqual(1);
    for (let i = 1; i < g.tops.length; i += 1) expect(g.tops[i]!).toBeGreaterThan(g.tops[i - 1]!);
    expect(g.rowOverflow).toBeLessThanOrEqual(0);
    expect(g.docOverflow).toBeLessThanOrEqual(0);
  });
});

// Issue #259 (CONTEXT.md "Continue reading", "Mark unread") — each card's ⋯
// menu offers Mark finished and Mark unread; either takes the card out of
// Continue reading, and focus moves on to the neighboring card's ⋯. Mark
// unread is confirmed in place and returns the reading to unread: no
// progress on its row, Time read already spent no longer counting.
test.describe("Continue reading — the card ⋯ menu (issue #259)", () => {
  const more = (page: Page, title: string) =>
    section(page).getByRole("button", { name: `More actions for ${title}`, exact: true });
  const articleRow = (page: Page, title: string) =>
    page.locator(".library-section-articles .library-row").filter({
      has: page.getByRole("link", { name: title, exact: true }),
    });

  test("Mark finished takes the card out and the row reads finished", async ({ page }) => {
    await seedInProgressLibrary(page);
    await expect(cards(page)).toHaveCount(6);
    const title = ARTICLES[1]!.provenance.title;
    await more(page, title).click();
    await page.getByRole("button", { name: `Mark finished ${title}` }).click();
    await expect(cards(page)).toHaveCount(5);
    await expect(section(page).getByRole("link", { name: title, exact: true })).toHaveCount(0);
    // Focus moved on to the following card's ⋯, never dropped to the page.
    await expect(more(page, ARTICLES[2]!.provenance.title)).toBeFocused();
    await page.getByRole("link", { name: /^Finished/ }).click();
    await expect(
      articleRow(page, title).getByRole("button", { name: `Mark unfinished: ${title}` }),
    ).toBeVisible();
  });

  test("Mark unread is confirmed in place, takes the card out, and the reading stays unread", async ({
    page,
  }) => {
    await seedInProgressLibrary(page);
    const target = ARTICLES[0]!;
    const title = target.provenance.title;
    // Ten minutes of Time read already spent on it.
    await seedStoreRows(page, "readingSessions", [
      {
        schemaVersion: 1,
        id: "visit-before-unread",
        articleId: target.id,
        startedAt: new Date(Date.now() - 3_600_000).toISOString(),
        endedAt: new Date(Date.now() - 3_000_000).toISOString(),
        startOffset: 0,
        endOffset: 40,
        activeSeconds: 600,
      },
    ]);
    await page.reload();
    await expect(cards(page)).toHaveCount(6);

    await more(page, title).click();
    await page.getByRole("button", { name: `Mark unread ${title}` }).click();
    const question = page.getByRole("group", { name: /^Mark unread\? Your place goes back/ });
    await expect(question).toBeVisible();
    // Keep my place backs out without writing.
    await question.getByRole("button", { name: "Keep my place" }).click();
    await expect(question).toBeHidden();
    await expect(cards(page)).toHaveCount(6);

    await page.getByRole("button", { name: `Mark unread ${title}` }).click();
    await page
      .getByRole("group", { name: /^Mark unread\?/ })
      .getByRole("button", { name: `Mark unread ${title}` })
      .click();
    await expect(cards(page)).toHaveCount(5);
    await expect(more(page, ARTICLES[1]!.provenance.title)).toBeFocused();

    // Unread survives a reload: no progress on the row, and its ⋯ menu no
    // longer offers Mark unread. Reading stats keep the ten minutes.
    await page.reload();
    await expect(cards(page)).toHaveCount(5);
    const row = articleRow(page, title);
    await expect(row.locator(".progress-hairline")).toHaveCount(0);
    await expect(row).toContainText("10 min read here");
    await row.getByRole("button", { name: `More actions for ${title}` }).click();
    await expect(page.getByRole("button", { name: `Mark unread ${title}` })).toHaveCount(0);
  });

  test("a book card's Mark unread resets every chapter: the book opens at its first chapter", async ({
    page,
  }) => {
    await seedInProgressLibrary(page);
    await more(page, "The Tide Ledger").click();
    await page.getByRole("button", { name: "Mark unread The Tide Ledger" }).click();
    const question = page.getByRole("group", { name: /^Mark unread\? Every chapter/ });
    await question.getByRole("button", { name: "Mark unread The Tide Ledger" }).click();
    await expect(cards(page)).toHaveCount(5);
    await expect(section(page).getByRole("link", { name: "The Tide Ledger" })).toHaveCount(0);
    const bookLink = page
      .locator(".library-section-books")
      .getByRole("link", { name: "The Tide Ledger", exact: true });
    await expect(bookLink).toHaveAttribute("href", `#/article/${CHAPTERS[0]!.id}`);
  });
});
