import { seedStoreRows } from "./seedStoreRows";
// tests/e2e/library/sort-control.spec.ts
// Issue #115 — the library sort control; issue #241 — one per library
// section (CONTEXT.md "Library section"), in real browsers:
//   - Books (Recently read / Recently added / Title / Author) and Articles
//     (the same plus Source) each sort from their own section header,
//     defaulting to Recently added, independently of each other;
//   - Recently read orders by latest activity (article location / book's
//     latest chapter location); an offset-ZERO location counts; never-read
//     items follow in Recently-added order;
//   - Author and Source group the section under h3 headings with counts;
//   - the choices compose with search and the tag filter (filters narrow,
//     never reorder), hold on every view, and persist across a reload;
//   - sections collapse from their heading, and stay collapsed across a
//     reload; a section whose readings the filters hide keeps its heading
//     with a filtered miss;
//   - high zoom: at the 320 CSS px reflow target the headers wrap with no
//     horizontal overflow and stay operable; 400% CSS zoom survives.
//
// Harness (cloned from reading-views.spec.ts — REUSE-DO-NOT-FORK): the seed
// corpus is built in Node through the shipped Zod schemas, raw-put into
// IndexedDB BEFORE the view opens, and the expected orderings are computed
// in Node through the SAME policy modules the app renders (orderArticles /
// orderBooks / the groups + the reading-state membership + the filters) —
// structural agreement, never a hand-written expectation.
import { test, expect, type Page } from "@playwright/test";
import { libraryFixtures } from "../../../src/fixtures";
import { normalizeText, graphemeClusters } from "../../../src/content/normalizeText";
import { ArticleSchema, BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle, LocationRecord } from "../../../src/content/schema";
import { effectiveTitle } from "../../../src/ingestion/library/effectiveMetadata";
import {
  articleGroups,
  orderArticles,
  orderBooks,
} from "../../../src/ingestion/library/libraryOrder";
import type { ArticleSort, BookSort } from "../../../src/content/schema";
import { filterLibrary } from "../../../src/ingestion/library/libraryFilter";
import { articleReadingState, bookReadingState } from "../../../src/ingestion/library/readingState";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { LIBRARY_HEADING } from "../_library";

// ── Node-side corpus builders (shipped schemas only — never hand-built rows) ──

/** The grapheme total of an article — the SAME substrate the app's
 * totalsById fold uses (textLengthOf parity). */
function totalOf(article: CanonicalArticle): number {
  return graphemeClusters(normalizeText(article), article.lang).length;
}

/** Build an ArticleSchema-valid standalone article with an addedAt stamp. */
function makeStandalone(
  id: string,
  title: string,
  addedAt: string,
  tags: string[],
  paragraphs: string[],
): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-08-20T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: paragraphs.map((text) => ({
      kind: "paragraph",
      content: [{ text, marks: [] }],
    })),
    tags,
    addedAt,
  });
}

/** Build an ArticleSchema-valid epub-chapter article bound to a book. */
function makeChapter(
  id: string,
  title: string,
  bookId: string,
  chapterIndex: number,
  paragraphs: string[],
): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-08-20T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: paragraphs.map((text) => ({
      kind: "paragraph",
      content: [{ text, marks: [] }],
    })),
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId,
      chapterIndex,
    },
  });
}

/** Build a BookSchema-valid book row. */
function makeBook(id: string, title: string, addedAt: string, chapterArticleIds: string[]): Book {
  return BookSchema.parse({
    id,
    title,
    authors: ["Ada Author"],
    language: "en",
    chapterArticleIds,
    publishedDate: "2026-01-01",
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: `sha256:${"1".repeat(64)}`,
    tags: [],
    addedAt,
  });
}

/** Build a minimal valid LocationRecord. */
function loc(articleId: string, graphemeOffset: number, savedAt: string): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId,
    revision: 1,
    graphemeOffset,
    savedAt,
  });
}

// ── The seed corpus (on top of the six bundled fixtures, always present) ──────
// Titles use clean "Word …" prefixes so every engine's collation agrees, and
// the three orders deliberately DISAGREE with each other and with addedAt:
//
//   entry        title             addedAt   activity (savedAt)
//   ETA_ESSAY    "Eta Essay"       09-01     09-08 (offset = FULL total — finished)
//   GAMMA_ESSAY  "Gamma Essay"     09-02     09-07 (offset 0 — opened, still unread)
//   BETA_ESSAY   "Beta Essay"      09-03     09-05 (offset 0 — opened, still unread)
//   ALPHA_ESSAY  "Alpha Essay"     09-04     never (unread)
//   DELTA_BOOK   "Delta Anthology" 09-05     09-06 (chapter c00 at 50% — in-progress)
//   ZETA_BOOK    "Zeta Anthology"  09-06     never (unread)
//
// Recently added: Zeta, Delta, Alpha, Beta, Gamma, Eta, fixtures…
// Recently opened: Eta, Gamma, Delta, Beta, | Zeta, Alpha, fixtures…
// Title: Alpha, Beta, Delta, Eta, Gamma, Zeta, fixtures…

const ETA_ESSAY = makeStandalone(
  "sc-eta-essay",
  "Eta Essay",
  "2026-09-01T00:00:00.000Z",
  [],
  [
    "The eta essay closes the Greek-letter set with a meditation on the stubborn vowel, its long open sound, and the readers who whisper it to themselves as a small private calibration before any difficult page.",
    "Its second paragraph exists so the article carries more than five hundred graphemes of normalized text, which every ingestion gate treats as the floor of a real long-form reading experience.",
  ],
);
const GAMMA_ESSAY = makeStandalone(
  "sc-gamma-essay",
  "Gamma Essay",
  "2026-09-02T00:00:00.000Z",
  ["essay"],
  [
    "The gamma essay argues that third places matter most in reading: not the first page and not the last, but the middle third where a reader decides whether the book is a companion or a chore.",
    "Its second paragraph exists to clear the same honest length floor as its siblings, so every seeded row is a full citizen of the library's reading surfaces.",
  ],
);
const BETA_ESSAY = makeStandalone(
  "sc-beta-essay",
  "Beta Essay",
  "2026-09-03T00:00:00.000Z",
  [],
  [
    "The beta essay celebrates the second draft, the quiet revision in which a writer stops performing and starts listening to the sentence they actually meant to set down the first time.",
    "A second paragraph of honest prose keeps the article comfortably past the ingestion floor and gives the opened-at-offset-zero seed a real body to sit inside.",
  ],
);
const ALPHA_ESSAY = makeStandalone(
  "sc-alpha-essay",
  "Alpha Essay",
  "2026-09-04T00:00:00.000Z",
  ["essay"],
  [
    "The alpha essay opens the set with a defense of beginnings: the first sentence as a handshake, the opening paragraph as a promise that the rest of the text intends to keep.",
    "Its second paragraph, like every sibling's, exists so the normalized text clears the five-hundred-grapheme floor the reading engine treats as a real article.",
  ],
);

const DELTA_C0 = makeChapter("sc-delta-c00", "Chapter 1. The Delta Marsh", "sc-delta-book", 0, [
  "The delta marsh keeps its channels in permanent negotiation, and the ferryman who reads them daily says the map is a rumor the water has already voted against.",
]);
const DELTA_C1 = makeChapter("sc-delta-c01", "Chapter 2. The Delta Ferry", "sc-delta-book", 1, [
  "The ferry crosses at dawn because the morning water tells the truth; by afternoon the wind edits it and every crossing becomes a negotiation with a moving manuscript.",
]);
const DELTA_BOOK = makeBook("sc-delta-book", "Delta Anthology", "2026-09-05T00:00:00.000Z", [
  DELTA_C0.id,
  DELTA_C1.id,
]);
const ZETA_BOOK = makeBook("sc-zeta-book", "Zeta Anthology", "2026-09-06T00:00:00.000Z", [
  "sc-zeta-c00",
  "sc-zeta-c01",
]);

const CORPUS_STANDALONE = [ETA_ESSAY, GAMMA_ESSAY, BETA_ESSAY, ALPHA_ESSAY];
const CORPUS_ARTICLES: CanonicalArticle[] = [...CORPUS_STANDALONE, DELTA_C0, DELTA_C1];
const CORPUS_BOOKS: Book[] = [DELTA_BOOK, ZETA_BOOK];

const CORPUS_LOCATIONS: LocationRecord[] = [
  // finished — offset equals the article's FULL grapheme total (never a
  // floored threshold multiple; the integer-truncation trap).
  loc(ETA_ESSAY.id, totalOf(ETA_ESSAY), "2026-09-08T10:00:00.000Z"),
  // opened at offset ZERO — counts as opened (the D14-18 Unread parity).
  loc(GAMMA_ESSAY.id, 0, "2026-09-07T10:00:00.000Z"),
  loc(BETA_ESSAY.id, 0, "2026-09-05T10:00:00.000Z"),
  // the book's activity = its latest chapter location (max savedAt).
  loc(DELTA_C0.id, Math.floor(totalOf(DELTA_C0) * 0.5), "2026-09-06T10:00:00.000Z"),
];

const LATEST_BY_ARTICLE = latestLocationByArticle(CORPUS_LOCATIONS);

// ── Expected values — the SAME policy modules the app renders ─────────────────

/** Every standalone row the All view shows (seeded + the bundled fixtures). */
const ALL_STANDALONE = [...CORPUS_STANDALONE, ...libraryFixtures];

const TOTALS_BY_ID = new Map<string, number>();
for (const f of libraryFixtures) TOTALS_BY_ID.set(f.id, totalOf(f));
for (const a of CORPUS_ARTICLES) TOTALS_BY_ID.set(a.id, totalOf(a));
const textLengthOf = (articleId: string): number | undefined => TOTALS_BY_ID.get(articleId);

/** The Unfinished view's membership — the same two derivations the render
 * body uses (state → filters → order). */
const UNFINISHED_ARTICLES = ALL_STANDALONE.filter(
  (a) => articleReadingState(LATEST_BY_ARTICLE.get(a.id), textLengthOf(a.id) ?? 0) !== "finished",
);
const UNFINISHED_BOOKS = CORPUS_BOOKS.filter(
  (b) => bookReadingState(b, LATEST_BY_ARTICLE, textLengthOf) !== "finished",
);

const OPENED = { latestLocationByArticleId: LATEST_BY_ARTICLE };

function expectedArticles(sort: ArticleSort, articles: readonly CanonicalArticle[]): string[] {
  return orderArticles(articles, sort, OPENED).map(effectiveTitle);
}

function expectedBooks(sort: BookSort, books: readonly Book[]): string[] {
  return orderBooks(books, sort, OPENED).map((book) => book.title);
}

const SEARCH_QUERY = "essay";
const visibleEssays = filterLibrary(ALL_STANDALONE, { query: SEARCH_QUERY, activeTag: null });
const TAG = "essay";
const taggedEssays = filterLibrary(ALL_STANDALONE, { query: "", activeTag: TAG });

async function seedCorpus(page: Page): Promise<void> {
  // Issue #207 — this spec orders books as library ROWS among the articles;
  // the shelf keeps the same order (library/shelf.spec.ts).
  await seedStoreRows(page, "settings", [
    { key: "reader-prefs", value: { ...DEFAULT_SETTINGS, booksShownAs: "rows" } },
  ]);
  await seedStoreRows(page, "books", CORPUS_BOOKS);
  // Chapter rows carry the denormalized bookId used by the articles index.
  await seedStoreRows(
    page,
    "articles",
    CORPUS_ARTICLES.map((article) => ({
      ...article,
      ...(article.ingestionMeta?.bookId ? { bookId: article.ingestionMeta.bookId } : {}),
    })),
  );
  await seedStoreRows(page, "location", CORPUS_LOCATIONS);
}

/**
 * Cold-load a library view and wait for it to settle. goto + reload forces
 * the full remount so the load effect re-runs against the seeded rows; the
 * readiness signal is the parenthetical All count (status-ready only).
 */
async function openView(page: Page, hash: string): Promise<void> {
  await gotoThenReload(page, `${BASE}/${hash}`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("link", { name: /^All \(\d+\)/ })).toBeVisible({
    timeout: 10_000,
  });
}

/** A section's row titles in DOM order — the first heading of each row
 * (h3 under the section's h2, h4 under a group h3; chapter sub-rows sit
 * deeper, inside their book's li). */
async function sectionTitles(page: Page, section: "books" | "articles"): Promise<string[]> {
  return page.evaluate((id) => {
    return Array.from(document.querySelectorAll(`.library-section-${id} .library-list > li`)).map(
      (li) => li.querySelector("h3, h4")?.textContent?.trim() ?? "",
    );
  }, section);
}

async function expectOrder(
  page: Page,
  section: "books" | "articles",
  expected: string[],
): Promise<void> {
  // expect.poll retries — the settings hydration (mirror → Dexie) can land
  // a frame after first paint, so the order must be settled, not sampled.
  await expect
    .poll(async () => sectionTitles(page, section), { timeout: 10_000 })
    .toEqual(expected);
}

const articlesSort = (page: Page) => page.getByRole("combobox", { name: "Sort articles by" });
const booksSort = (page: Page) => page.getByRole("combobox", { name: "Sort books by" });

/** Reload the current view and wait for it to settle. */
async function reloadView(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("link", { name: /^All \(\d+\)/ })).toBeVisible({
    timeout: 10_000,
  });
}

test.beforeEach(async ({ page }) => {
  // Stub remote images so figure-heavy fixtures don't couple to network.
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: "<svg/>" }),
  );

  // Mount the SPA so Dexie constructs the lem-reader DB schema, then CLEAR
  // every store's rows for deterministic first-run state (the reading-views
  // harness — clear-rows, NOT deleteDatabase, to avoid the webkit
  // deleteDatabase race). "books" rides the cloned list (the v5 store).
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        const stores = [
          "articles",
          "settings",
          "location",
          "highlights",
          "notes",
          "books",
          "readingSessions",
          "assets",
        ];
        const existing = stores.filter((s) => db.objectStoreNames.contains(s));
        if (existing.length === 0) {
          resolve();
          return;
        }
        const tx = db.transaction(existing, "readwrite");
        for (const s of existing) {
          tx.objectStore(s).clear();
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      };
      req.onerror = () => resolve();
    });
  });
  // The section settings are PERSISTED (mirror + Dexie) — a previous
  // test's localStorage mirror would leak its sorts into this test's first
  // paint. Clear it so every test starts from the defaults.
  await page.evaluate(() => window.localStorage.removeItem("lem-settings-mirror-v1"));
});

test.describe("library section sorts (issues #115, #241)", () => {
  test("each section defaults to Recently added and sorts on its own", async ({ page }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    await expect(articlesSort(page)).toHaveValue("recently-added");
    await expect(booksSort(page)).toHaveValue("recently-added");
    await expectOrder(page, "articles", expectedArticles("recently-added", ALL_STANDALONE));
    await expectOrder(page, "books", expectedBooks("recently-added", CORPUS_BOOKS));

    // Articles by Title: the books keep their own order.
    await articlesSort(page).selectOption({ label: "Title" });
    await expectOrder(page, "articles", expectedArticles("title", ALL_STANDALONE));
    await expectOrder(page, "books", expectedBooks("recently-added", CORPUS_BOOKS));

    // Books by Title: the articles keep theirs.
    await booksSort(page).selectOption({ label: "Title" });
    await expectOrder(page, "books", expectedBooks("title", CORPUS_BOOKS));
    await expectOrder(page, "articles", expectedArticles("title", ALL_STANDALONE));

    // The corpus genuinely disagrees across the orders (no vacuous fixture).
    const orders = (["recently-added", "title", "recently-opened"] as const).map((sort) =>
      expectedArticles(sort, ALL_STANDALONE).join("|"),
    );
    expect(new Set(orders).size).toBe(3);
    expect(expectedBooks("title", CORPUS_BOOKS)).not.toEqual(
      expectedBooks("recently-added", CORPUS_BOOKS),
    );
  });

  test("Recently read: latest activity first, offset-zero counts, never-read follow in Recently-added order", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    await articlesSort(page).selectOption({ label: "Recently read" });
    await expectOrder(page, "articles", expectedArticles("recently-opened", ALL_STANDALONE));
    const titles = await sectionTitles(page, "articles");
    // Eta (finished, 09-08) leads; the offset-zero Gamma and Beta follow
    // before the never-read Alpha (09-04) and the undated fixtures.
    expect(titles.slice(0, 3)).toEqual(["Eta Essay", "Gamma Essay", "Beta Essay"]);
    expect(titles[3]).toBe("Alpha Essay");

    // A book's activity is its latest chapter location: Delta (read 09-06)
    // leads the never-read Zeta, though Zeta was added later.
    await booksSort(page).selectOption({ label: "Recently read" });
    await expectOrder(page, "books", ["Delta Anthology", "Zeta Anthology"]);
  });

  test("Author and Source group the Articles section under counted h3 headings", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");
    const section = page.locator(".library-section-articles");

    for (const sort of ["author", "source"] as const) {
      await articlesSort(page).selectOption(sort);
      const ordered = orderArticles(ALL_STANDALONE, sort, OPENED);
      await expectOrder(page, "articles", ordered.map(effectiveTitle));
      const groups = articleGroups(ordered, sort)!;
      // Each group is an h3 shown "<label> · <count>" (named "<label> <count>").
      await expect(section.getByRole("heading", { level: 3 })).toHaveText(
        groups.map((g) => `${g.label} · ${g.items.length}`),
      );
      await expect(
        section.getByRole("heading", {
          level: 3,
          name: `${groups[0]!.label} ${groups[0]!.items.length}`,
          exact: true,
        }),
      ).toBeVisible();
      // One list per group keeps the list semantics valid; rows sit at h4.
      await expect(section.locator(".library-list")).toHaveCount(groups.length);
      await expect(section.locator(".library-list > li h4").first()).toBeVisible();
    }
    // Other orders show no group headings (the rows' own titles are the h3s).
    await articlesSort(page).selectOption("title");
    await expect(section.locator(".library-group-heading")).toHaveCount(0);
    await expect(section.locator(".library-list > li h3").first()).toBeVisible();
    await expect(section.locator(".library-list")).toHaveCount(1);
  });

  test("composes with search and the tag filter; the choice holds on every view", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    await articlesSort(page).selectOption({ label: "Title" });
    // The settings write is debounced (~400ms); let it land before the
    // later reload (an instant reload inside the debounce window loses ANY
    // pending preference write — the SettingsContext race every field
    // shares; not this issue's scope).
    await page.waitForTimeout(700);

    // Search narrows to the essays; the title order among them holds.
    await page.locator("input#library-search").fill(SEARCH_QUERY);
    await expectOrder(page, "articles", expectedArticles("title", visibleEssays));

    // The tag filter composes on top (Alpha + Gamma carry "essay").
    await page.locator("input#library-search").fill("");
    const essayChip = page.locator(".tag-filter .tag-chip").filter({ hasText: TAG });
    await essayChip.click();
    await expect(essayChip).toHaveAttribute("aria-pressed", "true");
    await expectOrder(page, "articles", expectedArticles("title", taggedEssays));

    // A view switch keeps the persisted sort (per section, not per view).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await reloadView(page);
    await expect(articlesSort(page)).toHaveValue("title");
    await expectOrder(page, "articles", expectedArticles("title", UNFINISHED_ARTICLES));
    await expectOrder(page, "books", expectedBooks("recently-added", UNFINISHED_BOOKS));

    // Finished holds the finished essay alone; no book is finished, so the
    // Books section is not drawn at all (spare-chrome silence).
    const FINISHED_ARTICLES = ALL_STANDALONE.filter(
      (a) =>
        articleReadingState(LATEST_BY_ARTICLE.get(a.id), textLengthOf(a.id) ?? 0) === "finished",
    );
    expect(
      CORPUS_BOOKS.filter(
        (b) => bookReadingState(b, LATEST_BY_ARTICLE, textLengthOf) === "finished",
      ),
    ).toEqual([]);
    await page.evaluate(() => {
      window.location.hash = "#/finished";
    });
    await reloadView(page);
    await expect(articlesSort(page)).toHaveValue("title");
    await expectOrder(page, "articles", expectedArticles("title", FINISHED_ARTICLES));
    await expect(page.locator(".library-section-books")).toHaveCount(0);
  });

  test("both choices persist across a reload (visits)", async ({ page }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    await articlesSort(page).selectOption({ label: "Source" });
    await booksSort(page).selectOption({ label: "Title" });
    await page.waitForTimeout(700);
    await reloadView(page);

    await expect(articlesSort(page)).toHaveValue("source");
    await expect(booksSort(page)).toHaveValue("title");
    await expectOrder(page, "articles", expectedArticles("source", ALL_STANDALONE));
    await expectOrder(page, "books", expectedBooks("title", CORPUS_BOOKS));
  });

  test("keyboard: a section's sort follows its heading in Tab order and commits the choice", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    // Native select = one keyboard stop, right after the section's
    // disclosure button. (Playwright's WebKit keeps Safari's form-controls-
    // only Tab default, which still lands on the select.)
    await page.getByRole("button", { name: /^Books \d+$/ }).focus();
    await page.keyboard.press("Tab");
    await expect(booksSort(page)).toBeFocused();
    await booksSort(page).selectOption({ label: "Title" });
    await expectOrder(page, "books", expectedBooks("title", CORPUS_BOOKS));
  });

  test("high zoom: the section headers wrap at the 320px reflow target; operable; 400% zoom survival", async ({
    page,
  }) => {
    // LOAD-BEARING (the high-zoom.spec.ts discipline): the 320 CSS px
    // reflow condition via setViewportSize.
    await page.setViewportSize({ width: 320, height: 800 });
    await seedCorpus(page);
    await openView(page, "#/all");

    await expect(articlesSort(page)).toBeVisible();
    await expect(booksSort(page)).toBeVisible();
    const overflow = await page.evaluate(() => ({
      scrollW: document.body.scrollWidth,
      clientW: document.body.clientWidth,
    }));
    expect(
      overflow.scrollW,
      `body scrolls horizontally at 320px (scrollW ${overflow.scrollW} > clientW ${overflow.clientW})`,
    ).toBeLessThanOrEqual(overflow.clientW + 1);

    await articlesSort(page).selectOption({ label: "Title" });
    await expectOrder(page, "articles", expectedArticles("title", ALL_STANDALONE));

    // SECONDARY: 400% CSS zoom — survival only (engine-variable).
    await page.evaluate(() => {
      (document.body.style as unknown as { zoom: string }).zoom = "4";
    });
    await page.waitForTimeout(500);
    await expect(articlesSort(page), "the sort control is lost after 400% zoom").toBeVisible();
    await expect(articlesSort(page)).toHaveValue("title");
  });
});

test.describe("library sections (issue #241)", () => {
  test("headed sections in order, each counting what it shows", async ({ page }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    const headings = page.locator("main .library-section-heading");
    // (Each heading's text starts with its disclosure chevron.)
    await expect(headings).toHaveText([
      // Continue reading: the in-progress readings (Delta's book; the
      // offset-zero essays are opened, not begun — issue #240).
      /^▸Continue reading · \d+$/,
      `▸Books · ${CORPUS_BOOKS.length}`,
      `▸Articles · ${ALL_STANDALONE.length}`,
    ]);
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: `Articles ${ALL_STANDALONE.length}`,
        exact: true,
      }),
    ).toBeVisible();
  });

  test("a section collapses from its heading and stays collapsed across a reload", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    const toggle = page.getByRole("button", { name: /^Articles \d+$/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const bodyId = await toggle.getAttribute("aria-controls");
    expect(bodyId).toBeTruthy();
    await expect(page.locator(`[id="${bodyId}"]`)).toBeVisible();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`[id="${bodyId}"]`)).toBeHidden();
    // The count stays in view while collapsed; the sort control steps away.
    await expect(toggle).toHaveText(`▸Articles · ${ALL_STANDALONE.length}`);
    await expect(articlesSort(page)).toHaveCount(0);
    // The other sections are untouched.
    await expect(page.getByRole("button", { name: /^Books \d+$/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await page.waitForTimeout(700); // the debounced settings write
    await reloadView(page);
    await expect(page.getByRole("button", { name: /^Articles \d+$/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.locator(".library-section-articles .library-list")).toHaveCount(0);

    // And opens again.
    await page.getByRole("button", { name: /^Articles \d+$/ }).click();
    await expectOrder(page, "articles", expectedArticles("recently-added", ALL_STANDALONE));
  });

  test("a section the filters empty keeps its heading with a filtered miss and a way back", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/all");

    // "Anthology" names only the books: Articles keeps its heading at 0.
    await page.locator("input#library-search").fill("Anthology");
    const articles = page.locator(".library-section-articles");
    await expect(
      page.getByRole("heading", { level: 2, name: "Articles 0", exact: true }),
    ).toBeVisible();
    await expect(articles.locator(".library-no-matches")).toHaveText(
      /Nothing in this section matches your filters\./,
    );
    await expect(articles.locator(".library-list")).toHaveCount(0);
    await expectOrder(page, "books", expectedBooks("recently-added", CORPUS_BOOKS));

    await articles.getByRole("button", { name: "Clear search and filters" }).click();
    await expect(page.locator("input#library-search")).toHaveValue("");
    await expectOrder(page, "articles", expectedArticles("recently-added", ALL_STANDALONE));
  });
});
