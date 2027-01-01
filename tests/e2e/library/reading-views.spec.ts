import { seedStoreRows } from "./seedStoreRows";
// tests/e2e/library/reading-views.spec.ts
// Plan 14-04 Task 1 — the 3-engine views/counts/empty/membership agreement
// matrix (LIB-07 + LIB-08 browser truth; plain test() blocks inherit the
// chromium/firefox/webkit matrix by default).
//
// Agreement is STRUCTURAL (D14-20/D14-23/D14-24): expected membership and
// counts are computed in Node from the SAME policy module the app renders —
// articleReadingState/bookReadingState/countByState imported from
// src/ingestion/library/readingState (never a forked ratio) — over the seed
// corpus PLUS the six bundled fixture articles, with per-article totals
// computed through normalizeText + graphemeClusters (textLengthOf parity
// with the app's totalsById fold).
//
// Harness (cloned from progress-recent.spec.ts — REUSE-DO-NOT-FORK):
//   - BASE URL:       http://localhost:5173
//   - beforeEach:     image stub + goto BASE + library h1 wait +
//                     raw IndexedDB clear-rows — NOW INCLUDING the v5
//                     "books" store (the cloned list predates it). Clear-
//                     rows, never deleteDatabase (the webkit race).
//   - seedStoreRows:  shared raw IndexedDB puts for locations, books, articles.
//                     Schema-valid fixtures are built in Node; chapter rows
//                     carry the denormalized top-level bookId used by the index.
//
// Seeding discipline: seed BEFORE openView (the progress-recent openLibrary
// comment — the LibraryView load effect runs once per mount; openView's
// goto+reload remounts it against the freshly seeded rows).
//
// The 0.98 integer-truncation trap (14-RESEARCH Pitfall 6, documented at
// progress-recent.spec.ts L238-241): every FINISHED seed uses graphemeOffset
// = the article's FULL grapheme total — Math.floor(total * 0.98) yields
// ratio ≈ 0.9798 < 0.98 and would silently read in-progress. Floor-ratios
// appear ONLY for in-progress states. No 0.98 literal exists in this file.
//
// Threat register (14-04 PLAN): T-14-09 (Tampering, seed rows) → every seed
// row is built through the shipped Zod schemas in Node (test-local raw
// IndexedDB writes, cleared per-test; no production code path touched).
import { test, expect, type Page } from "@playwright/test";
import { libraryFixtures } from "../../../src/fixtures";
import { normalizeText, graphemeClusters } from "../../../src/content/normalizeText";
import {
  ArticleSchema,
  BookSchema,
  LocationRecordSchema,
  ReadingSessionRecordSchema,
} from "../../../src/content/schema";
import type {
  Book,
  CanonicalArticle,
  LocationRecord,
  ReadingSessionRecord,
} from "../../../src/content/schema";
import {
  articleReadingState,
  bookReadingState,
  countByState,
} from "../../../src/ingestion/library/readingState";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";
// Plan 14-04 Task 2 — the DEEP LINK case reuses the jump-bidirectional
// seeding machinery (REUSE-DO-NOT-FORK): makeArticle/confidentHighlightOn/
// highlightRow/seedRows build the article + confident anchor through the
// SHIPPED schemas + selector resolver, so the seeded row re-resolves
// confident in the app.
import {
  confidentHighlightOn,
  highlightRow,
  makeArticle,
  seedRows,
} from "../portability/_portability";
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

/** Build an ArticleSchema-valid standalone article from plain paragraphs. */
function makeStandalone(id: string, title: string, paragraphs: string[]): CanonicalArticle {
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
  });
}

/** Build an ArticleSchema-valid epub-chapter article bound to a book
 * (ingestionMeta.bookId is the CANONICAL FK the library partitions on;
 * seedCorpus additionally denormalizes the top-level bookId below). */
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

/** Build a BookSchema-valid book row (the tests/unit/library/book-progress
 * makeBook discipline). */
function makeBook(id: string, title: string, chapterArticleIds: string[]): Book {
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
    addedAt: "2026-08-20T00:00:00.000Z",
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

// ── The seed corpus (on top of the six bundled fixture articles, which are
//    always present and unread on a cleared location store) ──────────────────
//    standalone — one unread (no location), one in-progress (a mid fraction),
//    one finished (graphemeOffset = the article's FULL total, never a floored
//    threshold multiple — the documented trap). Issue #240: one merely
//    opened (offset 0, no Time read — still unread) and one opened that
//    accrued 31 s of Time read on its opening (in progress).
//    books — every chapter finished; N-1 of N chapters finished (D14-19); no
//    locations (unread); a TOC id with NO seeded article row while all
//    present chapters are finished (D14-21).

const STANDALONE_UNREAD = makeStandalone("rv-standalone-unread", "The Unread Almanac", [
  "The almanac was printed in a winter when the harbor froze so hard that the pilots walked to their boats across the ice, and its tables still record the tide heights they measured through the cracks.",
  "Nobody has opened this copy since it was shelved, which the librarian considers a kind of purity: an almanac of a season that arrived, passed, and was never once consulted.",
]);
const STANDALONE_PROGRESS = makeStandalone("rv-standalone-progress", "The Halfway Harbor Log", [
  "The harbor log opens on a Monday of small weather, four fishing boats out, one ferry delayed by fog, and a customs officer who signed the page with an enthusiasm the day did not otherwise justify.",
  "The middle of the log is where the ink changes hands, and the reader who stops here stops exactly where the season itself seemed to hesitate before deciding what kind of year to become.",
]);
const STANDALONE_OPENED = makeStandalone("rv-standalone-opened", "The Glanced-At Gazetteer", [
  "The gazetteer lists every village along the estuary in the order a pilot would pass them on a rising tide, with a note on which of them still keep a lamp in the church tower after dark.",
  "This copy was opened once, on the day it arrived, and closed again before the first entry was read — the reader meant to come back to it and has not yet.",
]);
const STANDALONE_LINGERED = makeStandalone(
  "rv-standalone-lingered",
  "The Lingering Lighthouse Notes",
  [
    "The lighthouse notes begin with a long first page about the keeper's lamp oil, the wick trimmings, and the exact minute the beam was lit on each night of the first winter.",
    "The reader stayed on that first page a good while, which is reading all the same, even though the position never moved past the opening lines of the notes.",
  ],
);
const STANDALONE_FINISHED = makeStandalone(
  "rv-standalone-finished",
  "The Completed Comet Register",
  [
    "The comet register ends on the last night of visibility, when the tail had thinned to a chalk line and the observers wrote their final coordinates with the reluctance of people closing a good conversation.",
    "Every observation is accounted for, every plate numbered, and the closing page carries a single sentence of summary that three astronomers independently describe as the finest paragraph they ever wrote.",
  ],
);

const DONE_C0 = makeChapter(
  "rv-done-c00",
  "Chapter 1. The Ledger of Tides",
  "rv-book-all-done",
  0,
  [
    "The tide ledger records, in a column of patient numerals, the exact height of every high water for a year, and the keeper who wrote it claimed he could hear the pattern in the numbers before he could see it.",
  ],
);
const DONE_C1 = makeChapter("rv-done-c01", "Chapter 2. The Bell Founders", "rv-book-all-done", 1, [
  "The bell founders poured their bronze on a cold morning so the mold would not crack, and the bell that came out rang a note they had not planned but recognized at once, the way one recognizes a face in a crowd.",
]);
const BOOK_ALL_DONE = makeBook("rv-book-all-done", "Every Chapter Completed", [
  DONE_C0.id,
  DONE_C1.id,
]);

const PARTIAL_C0 = makeChapter(
  "rv-partial-c00",
  "Chapter 1. The Anchor Watch",
  "rv-book-three-of-four",
  0,
  [
    "The anchor watch kept their eyes on the riding light and their hands in their pockets, and the log they kept that night is almost entirely a record of weather that never arrived.",
  ],
);
const PARTIAL_C1 = makeChapter(
  "rv-partial-c01",
  "Chapter 2. The Chart Corrections",
  "rv-book-three-of-four",
  1,
  [
    "Chart corrections arrived in batches, and the younger officers learned to ink them in with the deliberate calm of people who knew the sea rarely reads its own maps.",
  ],
);
const PARTIAL_C2 = makeChapter(
  "rv-partial-c02",
  "Chapter 3. The Winter Quarantine",
  "rv-book-three-of-four",
  2,
  [
    "The winter quarantine turned the ship into a village, complete with a bakery, a school, and a long-running argument about the correct way to coil rope.",
  ],
);
const PARTIAL_C3 = makeChapter(
  "rv-partial-c03",
  "Chapter 4. The Unread Finish",
  "rv-book-three-of-four",
  3,
  [
    "The final chapter was printed after the rest of the edition had already sailed, and copies that contain it are rarer than the errors it was written to correct.",
  ],
);
const BOOK_PARTIAL = makeBook("rv-book-three-of-four", "Three of Four Chapters Done", [
  PARTIAL_C0.id,
  PARTIAL_C1.id,
  PARTIAL_C2.id,
  PARTIAL_C3.id,
]);

const ATLAS_C0 = makeChapter(
  "rv-atlas-c00",
  "Chapter 1. The Mercator Preface",
  "rv-book-never-opened",
  0,
  [
    "The preface promises a complete survey of the coast, and the engraver signed it with a flourish that suggests he believed every word.",
  ],
);
const ATLAS_C1 = makeChapter(
  "rv-atlas-c01",
  "Chapter 2. The Blank Western Sheet",
  "rv-book-never-opened",
  1,
  [
    "The western sheet is blank except for a single compass rose and a note that the survey continues, which it has now been doing for two centuries.",
  ],
);
const BOOK_UNREAD = makeBook("rv-book-never-opened", "The Unopened Atlas", [
  ATLAS_C0.id,
  ATLAS_C1.id,
]);

const MISS_C0 = makeChapter(
  "rv-miss-c00",
  "Chapter 1. The Surviving Preface",
  "rv-book-missing-row",
  0,
  [
    "The surviving preface explains that the volume was bound from whatever the fire left, and that the ordering of its pages is an act of hope rather than scholarship.",
  ],
);
const MISS_C1 = makeChapter(
  "rv-miss-c01",
  "Chapter 2. The Surviving Survey",
  "rv-book-missing-row",
  1,
  [
    "The survey that survived describes a coastline that has since moved twice, and its author appends an apology to future readers who will check his work against a shore he could not have known.",
  ],
);
/** Declared in the TOC but NEVER seeded as an article row — the D14-21
 * missing-chapter-row honesty edge (a partial import). */
const MISSING_ROW_ID = "rv-miss-c02-gone";
const BOOK_MISSING_ROW = makeBook("rv-book-missing-row", "The Partial Import Volume", [
  MISS_C0.id,
  MISS_C1.id,
  MISSING_ROW_ID,
]);

const SEEDED_STANDALONE = [
  STANDALONE_UNREAD,
  STANDALONE_OPENED,
  STANDALONE_LINGERED,
  STANDALONE_PROGRESS,
  STANDALONE_FINISHED,
];
const CORPUS_ARTICLES: CanonicalArticle[] = [
  ...SEEDED_STANDALONE,
  DONE_C0,
  DONE_C1,
  PARTIAL_C0,
  PARTIAL_C1,
  PARTIAL_C2,
  PARTIAL_C3,
  ATLAS_C0,
  ATLAS_C1,
  MISS_C0,
  MISS_C1,
];
const CORPUS_BOOKS: Book[] = [BOOK_ALL_DONE, BOOK_PARTIAL, BOOK_UNREAD, BOOK_MISSING_ROW];

const CORPUS_LOCATIONS: LocationRecord[] = [
  // Issue #240 — opened at the opening (offset 0). The most recent
  // activity in the corpus, so a wrongly in-progress reading would lead the
  // Continue reading strip.
  loc(STANDALONE_OPENED.id, 0, "2026-08-21T13:00:00.000Z"),
  // Issue #240 — also at offset 0, but with 31 s of Time read (below).
  loc(STANDALONE_LINGERED.id, 0, "2026-08-21T12:00:00.000Z"),
  // in-progress: a MID fraction (floor-ratio — the only legal floor use).
  loc(
    STANDALONE_PROGRESS.id,
    Math.floor(totalOf(STANDALONE_PROGRESS) * 0.5),
    "2026-08-21T10:00:00.000Z",
  ),
  // finished: graphemeOffset = the article's FULL total (ratio exactly 1 —
  // never a floored threshold multiple; the integer-truncation trap).
  loc(STANDALONE_FINISHED.id, totalOf(STANDALONE_FINISHED), "2026-08-21T11:00:00.000Z"),
  // every chapter of the all-done book, each at its OWN full total.
  loc(DONE_C0.id, totalOf(DONE_C0), "2026-08-21T09:00:00.000Z"),
  loc(DONE_C1.id, totalOf(DONE_C1), "2026-08-21T09:30:00.000Z"),
  // 3 of 4 chapters finished; PARTIAL_C3 has NO location (D14-19).
  loc(PARTIAL_C0.id, totalOf(PARTIAL_C0), "2026-08-21T08:00:00.000Z"),
  loc(PARTIAL_C1.id, totalOf(PARTIAL_C1), "2026-08-21T08:30:00.000Z"),
  loc(PARTIAL_C2.id, totalOf(PARTIAL_C2), "2026-08-21T08:45:00.000Z"),
  // every PRESENT chapter of the missing-row book finished (D14-21) — the
  // absent row keeps the book honestly in-progress regardless.
  loc(MISS_C0.id, totalOf(MISS_C0), "2026-08-21T07:00:00.000Z"),
  loc(MISS_C1.id, totalOf(MISS_C1), "2026-08-21T07:30:00.000Z"),
];

/** Issue #240 — recorded Time read: 31 s on the lingered standalone's
 * opening, 10 s (under the threshold) on the merely opened one. */
function session(id: string, articleId: string, activeSeconds: number): ReadingSessionRecord {
  return ReadingSessionRecordSchema.parse({
    schemaVersion: 1,
    id,
    articleId,
    startedAt: "2026-08-21T11:59:00.000Z",
    endedAt: "2026-08-21T12:00:00.000Z",
    startOffset: 0,
    endOffset: 0,
    activeSeconds,
  });
}
const CORPUS_SESSIONS: ReadingSessionRecord[] = [
  session("rv-visit-lingered", STANDALONE_LINGERED.id, 31),
  session("rv-visit-opened", STANDALONE_OPENED.id, 10),
];
const SECONDS_READ_BY_ID = new Map<string, number>(
  CORPUS_SESSIONS.map((row) => [row.articleId, row.activeSeconds]),
);

// ── Expected values — the SAME policy module the app renders (structural) ────

const TOTALS_BY_ID = new Map<string, number>();
for (const f of libraryFixtures) TOTALS_BY_ID.set(f.id, totalOf(f));
for (const a of CORPUS_ARTICLES) TOTALS_BY_ID.set(a.id, totalOf(a));
const textLengthOf = (articleId: string): number | undefined => TOTALS_BY_ID.get(articleId);

/** The latest-savedAt fold (the app's locationsByArticle discipline — D8-10).
 * Issue #8 — folded through readingPosition's ONE latestLocationByArticle
 * (the same fold snapshot.latestLocationByArticleId carries), not a private
 * hand-rolled copy. */
const LATEST_BY_ARTICLE = latestLocationByArticle(CORPUS_LOCATIONS);

const STANDALONE_ENTRIES = [
  ...SEEDED_STANDALONE.map((a) => ({
    id: a.id,
    location: LATEST_BY_ARTICLE.get(a.id),
    total: TOTALS_BY_ID.get(a.id)!,
    secondsRead: SECONDS_READ_BY_ID.get(a.id) ?? 0,
  })),
  ...libraryFixtures.map((f) => ({
    id: f.id,
    location: LATEST_BY_ARTICLE.get(f.id),
    total: TOTALS_BY_ID.get(f.id)!,
    secondsRead: 0,
  })),
];

const EXPECTED_COUNTS = countByState(
  STANDALONE_ENTRIES,
  CORPUS_BOOKS,
  LATEST_BY_ARTICLE,
  textLengthOf,
  new Map(),
  SECONDS_READ_BY_ID,
);
const EXPECTED_ALL_COUNT = STANDALONE_ENTRIES.length + CORPUS_BOOKS.length;

/** The zero-seed expectation (bundled fixtures only — all unread). */
const FIXTURE_ENTRIES = libraryFixtures.map((f) => ({
  id: f.id,
  location: undefined,
  total: TOTALS_BY_ID.get(f.id)!,
}));
const EMPTY_COUNTS = countByState(FIXTURE_ENTRIES, [], new Map(), textLengthOf);

// Unfinished (CONTEXT.md) is the landing view at #/; All moved to #/all.
// Issue #240 — the views are Unfinished · Finished · All; the retired
// #/unread and #/in-progress redirect to Unfinished.
type ViewName = "unfinished" | "all" | "finished";
const VIEW_HREFS: Record<ViewName, string> = {
  unfinished: "#/",
  all: "#/all",
  finished: "#/finished",
};
const VIEW_LABELS: Record<ViewName, string> = {
  unfinished: "Unfinished",
  all: "All",
  finished: "Finished",
};
const EMPTY_HEADINGS: Record<ViewName, string> = {
  unfinished: "Nothing unfinished",
  all: "Your library is empty",
  finished: "Nothing finished yet",
};

/** Expected count for a view — standalone+books (all), unread + in
 * progress (unfinished), or countByState (finished). */
function expectedCountFor(view: ViewName): number {
  if (view === "all") return EXPECTED_ALL_COUNT;
  if (view === "unfinished") return EXPECTED_COUNTS.unread + EXPECTED_COUNTS["in-progress"];
  return EXPECTED_COUNTS.finished;
}

/** Expected ROWS for a view — membership via the same two derivations the
 * render body uses; cross-checked against expectedCountFor (the structural
 * lock: counts CANNOT disagree with membership — D14-23/D14-24). */
function expectedRowsFor(view: ViewName): number {
  if (view === "all") return EXPECTED_ALL_COUNT;
  const member = (state: string) => (view === "finished") === (state === "finished");
  const standaloneRows = STANDALONE_ENTRIES.filter((e) =>
    member(articleReadingState(e.location, e.total, undefined, e.secondsRead)),
  ).length;
  const bookRows = CORPUS_BOOKS.filter((b) =>
    member(bookReadingState(b, LATEST_BY_ARTICLE, textLengthOf, new Map(), SECONDS_READ_BY_ID)),
  ).length;
  if (standaloneRows + bookRows !== expectedCountFor(view)) {
    throw new Error(
      `corpus drift: rows (${standaloneRows}+${bookRows}) != counts (${expectedCountFor(view)}) for ${view}`,
    );
  }
  return standaloneRows + bookRows;
}

async function seedCorpus(page: Page): Promise<void> {
  // Issue #207 — this spec counts books as library ROWS (one li per book);
  // the shelf's own membership is proven in library/shelf.spec.ts.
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
  await seedStoreRows(page, "readingSessions", CORPUS_SESSIONS);
}

/**
 * Navigate to a view URL and wait for the library to settle. goto + reload
 * forces a full remount so the LibraryView load effect re-runs against the
 * seeded rows (the openLibrary discipline). The readiness signal is the
 * parenthetical All count — counts render ONLY at status ready, and unlike
 * `.library-list > li` it is present even on empty views.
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

/** Assert all three switcher accessible names carry the policy-expected
 * counts exactly (D14-23 — structural agreement, every view renders all
 * three labels), and that the retired Unread / In progress views are gone
 * (issue #240). */
async function expectSwitcherCounts(page: Page): Promise<void> {
  const views = page.getByRole("navigation", { name: "Library views" });
  await expect(views.getByRole("link")).toHaveCount(3);
  await expect(
    views.getByRole("link", { name: `Unfinished (${expectedCountFor("unfinished")})` }),
  ).toBeVisible();
  await expect(
    views.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }),
  ).toBeVisible();
  await expect(views.getByRole("link", { name: `All (${EXPECTED_ALL_COUNT})` })).toBeVisible();
  await expect(views.getByRole("link", { name: /^(Unread|In progress)/ })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  // Stub remote images so figure-heavy fixtures don't couple to network.
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: "<svg/>" }),
  );

  // Mount the SPA so Dexie constructs the lem-reader DB schema, then CLEAR
  // every store's rows for deterministic first-run state (mirrors
  // dexie-migration.spec.ts beforeEach — clear-rows, NOT deleteDatabase, to
  // avoid the webkit deleteDatabase race). 14-04: "books" is ADDED to the
  // cloned list — the v5 store the progress-recent list predates.
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        const stores = ["articles", "settings", "location", "highlights", "notes", "books"];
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
});

test.describe("LIB-07/LIB-08 — views/counts/rows/empty agreement (D14-20/23/24)", () => {
  // 15-04 honest-gate run: under full-suite parallel load a webkit context's
  // beforeEach page.goto exceeded the default 30s test budget (first module
  // fetch from the single Vite dev server, starved by sibling workers) —
  // the 09-07 section-announce precedent. Assertions unchanged; the budget
  // doubles so load contention cannot flake the spec.
  test.setTimeout(60_000);

  test("corpus sanity: the imported policy derives the designed corpus (the honesty rows are in-progress)", () => {
    // Pure-Node pin over the module-scope expectations — loud, named drift
    // detection for the corpus constants above (never a page test).
    // Realignment history (the 13-06 stale-expectation precedent — never a
    // weakened assertion): Phase 19 gained the 7th regression fixture; the
    // starter-library rollout then shrank the starter list (`libraryFixtures`) to the ONE
    // getting-started article, so unread and the All count each lost six.
    // Issue #240 added the merely-opened (unread) and lingered (in
    // progress by Time read) standalones.
    expect(EXPECTED_COUNTS.unread).toBe(4); // starter + unread + merely-opened standalone + unread book
    expect(EXPECTED_COUNTS["in-progress"]).toBe(4); // mid + lingered standalone + 3-of-4 + missing-row book
    expect(EXPECTED_COUNTS.finished).toBe(2); // full-total standalone + all-done book
    expect(EXPECTED_ALL_COUNT).toBe(10); // 6 standalone + 4 books (one item per book — D14-24)
    expect(EMPTY_COUNTS["in-progress"]).toBe(0);
    expect(EMPTY_COUNTS.finished).toBe(0);
    // The honesty rows themselves, held out against the seeded raw rows:
    expect(bookReadingState(BOOK_PARTIAL, LATEST_BY_ARTICLE, textLengthOf)).toBe("in-progress");
    expect(bookReadingState(BOOK_MISSING_ROW, LATEST_BY_ARTICLE, textLengthOf)).toBe("in-progress");
    // Issue #240 — opening is not reading; Time read is.
    const opened = STANDALONE_ENTRIES.find((e) => e.id === STANDALONE_OPENED.id)!;
    const lingered = STANDALONE_ENTRIES.find((e) => e.id === STANDALONE_LINGERED.id)!;
    expect(articleReadingState(opened.location, opened.total, undefined, opened.secondsRead)).toBe(
      "unread",
    );
    expect(
      articleReadingState(lingered.location, lingered.total, undefined, lingered.secondsRead),
    ).toBe("in-progress");
  });

  for (const view of ["unfinished", "all", "finished"] as const) {
    test(`agreement on ${VIEW_HREFS[view]}: count labels, rendered rows, empty state, and aria-current all agree with the imported policy`, async ({
      page,
    }) => {
      await seedCorpus(page);
      await openView(page, VIEW_HREFS[view]);

      // (1) The switcher link's accessible name matches the expected count
      // EXACTLY (all three labels — each is visible on every view).
      await expectSwitcherCounts(page);

      // (2) The active link carries exactly one aria-current="page"
      // (URL↔DOM agreement — D14-22).
      await expect(
        page.getByRole("link", {
          name: `${VIEW_LABELS[view]} (${expectedCountFor(view)})`,
        }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".view-switcher a[aria-current='page']")).toHaveCount(1);

      // (3) Rendered rows equal the expected membership for this view
      // (.library-list > li DIRECT children — a book row is ONE li, its
      // nested chapter lis never count top-level — D14-24).
      await expect(page.locator(".library-list > li")).toHaveCount(expectedRowsFor(view));

      // (4) The per-view empty-state heading appears EXACTLY when the
      // expected count is zero (D14-26 — membership-driven).
      if (expectedCountFor(view) === 0) {
        await expect(page.getByRole("heading", { name: EMPTY_HEADINGS[view] })).toBeVisible();
      } else {
        await expect(page.getByRole("heading", { name: EMPTY_HEADINGS[view] })).toHaveCount(0);
      }
    });
  }

  for (const legacy of ["#/unread", "#/in-progress"] as const) {
    test(`the retired ${legacy} view redirects (replace) to Unfinished (#240)`, async ({
      page,
    }) => {
      await seedCorpus(page);

      // Cold load: the URL is rewritten to #/ and Unfinished is current.
      await openView(page, legacy);
      await expect(page).toHaveURL(`${BASE}/#/`);
      await expect(
        page.getByRole("link", { name: `Unfinished (${expectedCountFor("unfinished")})` }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".library-list > li")).toHaveCount(expectedRowsFor("unfinished"));

      // In-app: following an old link from All lands on Unfinished, and the
      // redirect replaces the old entry — Back returns to All, never to the
      // retired URL.
      await openView(page, "#/all");
      await page.evaluate((hash) => {
        window.location.hash = hash;
      }, legacy);
      await expect(page).toHaveURL(`${BASE}/#/`);
      await expect(page.getByRole("link", { name: /^Unfinished \(\d+\)/ })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.goBack();
      await expect(page).toHaveURL(`${BASE}/#/all`);
    });
  }

  test("per-view empty states appear exactly when the view's expected count is zero (D14-26)", async ({
    page,
  }) => {
    // NO seeds — the bundled fixtures are all unread: Finished is empty
    // (its calm copy renders INSTEAD of the ul); Unfinished and All are not.
    await openView(page, "#/finished");
    await expect(page.getByRole("link", { name: "Finished (0)" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Nothing finished yet" })).toBeVisible();
    await expect(page.locator("ul.library-list")).toHaveCount(0);

    await openView(page, "#/");
    await expect(page.getByRole("heading", { name: "Nothing unfinished" })).toHaveCount(0);
    await expect(page.locator(".library-list > li")).toHaveCount(libraryFixtures.length);

    await openView(page, "#/all");
    await expect(page.getByRole("heading", { name: "Your library is empty" })).toHaveCount(0);
    await expect(page.locator(".library-list > li")).toHaveCount(libraryFixtures.length);
  });

  test("per-view empty state joins the shared library measure (2026-09-08 gutter fix)", async ({
    page,
  }) => {
    // NO seedCorpus — the bundled fixtures are all unread, so Finished is
    // membership-empty (the same corpus state the D14-26 test above relies
    // on). Mirrors the chrome/library-tidy.spec.ts G1 geometry pattern: at
    // a wide viewport the empty copy sits inside the SAME capped, centered
    // 1100px measure as the header row (always present); at a narrow
    // viewport the measure introduces no change.
    await page.setViewportSize({ width: 1400, height: 900 });
    await openView(page, "#/finished");
    await expect(page.getByRole("heading", { name: "Nothing finished yet" })).toBeVisible();

    const wideEmpty = await page.locator(".library-empty").boundingBox();
    const wideHeader = await page.locator(".library-header").boundingBox();
    if (!wideEmpty || !wideHeader) {
      throw new Error("reading-views spec: measure boxes unresolved at 1400×900");
    }
    expect(wideEmpty.width, "empty-state copy is capped at the shared measure").toBeLessThanOrEqual(
      1100,
    );
    expect(wideHeader.width, "header row is capped at the shared measure").toBeLessThanOrEqual(
      1100,
    );
    const emptyCenter = wideEmpty.x + wideEmpty.width / 2;
    const headerCenter = wideHeader.x + wideHeader.width / 2;
    expect(
      Math.abs(emptyCenter - headerCenter),
      "empty state and header row share one horizontal center",
    ).toBeLessThanOrEqual(1);

    // Narrow viewport: both boxes fill the main content box exactly — the
    // measure rule introduces no narrow-viewport regression.
    await page.setViewportSize({ width: 360, height: 640 });
    const narrowEmpty = await page.locator(".library-empty").boundingBox();
    const narrowHeader = await page.locator(".library-header").boundingBox();
    if (!narrowEmpty || !narrowHeader) {
      throw new Error("reading-views spec: measure boxes unresolved at 360×640");
    }
    expect(narrowEmpty.width, "empty state fills the content box like its siblings").toBe(
      narrowHeader.width,
    );
  });

  test("unknown #/ segment falls back to the Unfinished landing (D14-16)", async ({ page }) => {
    await seedCorpus(page);
    await openView(page, "#/bogus-view");
    await expect(
      page.getByRole("link", { name: `Unfinished (${expectedCountFor("unfinished")})` }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".library-list > li")).toHaveCount(expectedRowsFor("unfinished"));
  });

  test("reload on #/finished stays Finished with aria-current on the Finished link (D14-17)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/finished");
    // openView already cold-loaded; the explicit second reload is the
    // D14-17 statement — reload is a cold load: the URL restores the view.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole("link", { name: /^Finished \(\d+\)/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      page.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }),
    ).toBeVisible();
    await expect(page.locator(".library-list > li")).toHaveCount(EXPECTED_COUNTS.finished);
  });

  test("honesty rows: the 3-of-4 book and the missing-chapter-row book stay Unfinished, never Finished (D14-19/D14-21)", async ({
    page,
  }) => {
    await seedCorpus(page);

    // Visible under Unfinished (#/)…
    await openView(page, "#/");
    await expect(
      page.locator(".library-list > li").filter({ hasText: BOOK_PARTIAL.title }),
    ).toBeVisible();
    await expect(
      page.locator(".library-list > li").filter({ hasText: BOOK_MISSING_ROW.title }),
    ).toBeVisible();

    // …and absent from #/finished — a 39-of-40-chapter book and a book with
    // a missing chapter row NEVER read Finished (no-silent-garbage; held-out
    // checks against the seeded raw IndexedDB rows, not inferred from unit
    // tests).
    await openView(page, "#/finished");
    await expect(
      page.locator(".library-list > li").filter({ hasText: BOOK_PARTIAL.title }),
    ).toHaveCount(0);
    await expect(
      page.locator(".library-list > li").filter({ hasText: BOOK_MISSING_ROW.title }),
    ).toHaveCount(0);
  });
});

// ── Plan 14-04 Task 2 — the NAV-04 focus/title/history matrix ────────────────
// Each case pins one locked decision from 14-CONTEXT (D14-01..D14-17) in a
// real browser; plain test() blocks inherit the 3-engine matrix. toBeFocused
// auto-retries (absorbing engine focus-settle timing); toHaveTitle/toHaveURL
// are the verified Playwright assertions (14-RESEARCH §Code Examples).
const LIBRARY_TITLE = `${LIBRARY_HEADING} — Keepbook`;

test.describe("NAV-04 — focus/title/history matrix", () => {
  test("cold load on #/finished: view restored, title set, h1 NOT focused (D14-03/D14-17)", async ({
    page,
  }) => {
    await seedCorpus(page);
    // A TRUE cold boot: full document navigation (about:blank → the deep
    // URL) — the app loads with the hash already #/finished, so no
    // hashchange ever fires and hasAppHistory stays false. (openView's
    // same-document goto + reload would warm-switch the already-mounted
    // library first, and Chromium then restores the focused h1 across the
    // reload — browser-native, not an app focus move.)
    await page.goto("about:blank");
    await page.goto(`${BASE}/#/finished`);
    const h1 = page.getByRole("heading", { level: 1, name: LIBRARY_HEADING });
    await expect(h1).toBeVisible({ timeout: 10_000 });
    // Readiness: counts render only at status ready.
    await expect(page.getByRole("link", { name: /^All \(\d+\)/ })).toBeVisible({
      timeout: 10_000,
    });
    // D14-03 — cold loads keep natural browser focus (never yank).
    await expect(h1).not.toBeFocused();
    // D14-02/D14-17 — the title + the URL-restored view.
    await expect(page).toHaveTitle(LIBRARY_TITLE);
    await expect(
      page.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }),
    ).toHaveAttribute("aria-current", "page");
  });

  // Plan 15-03 (Pitfall 7 — deliberate supersession, D14-25 precedent):
  // the "Back refocuses the library h1" block now holds ONLY when no
  // captured+matched row exists. Back with a captured + view-matched row
  // focuses the ROW's Open article link (D15-11 — most-specific target
  // beats h1, extending the D14-05/D14-10 layering that D14-08 deferred
  // to Phase 15). The h1 default survives the no-capture edge (below) and
  // the view-mismatch edge (library-restore.spec (c), D15-14).
  test("in-app swap: open article focuses its h1 + sets the article title; Back refocuses the LAUNCHED ROW link (D14-01/D14-08; D15-11 row focus beats h1)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // libraryFixtures[0] has NO location in this corpus → the fresh-article path:
    // the h1 default is the most specific focus target (D14-05 layering).
    const fixtureTitle = libraryFixtures[0]!.provenance.title;
    const rowLink = page.locator(`.library-list a[href="#/article/${libraryFixtures[0]!.id}"]`);
    await rowLink.click();
    const articleH1 = page.getByRole("heading", { level: 1, name: fixtureTitle });
    await expect(articleH1).toBeVisible({ timeout: 10_000 });
    await expect(articleH1).toBeFocused();
    await expect(page).toHaveTitle(`${fixtureTitle} — Keepbook`);

    // Back → the library remounts warm → D15-11..14: the departure capture
    // (view all, the departure scroll, the launched row id) restores — the
    // row's Open article link is document.activeElement (scroll FIRST,
    // then focus — Pitfall 5). The h1 is visible but NOT focused.
    await page.goBack();
    const libraryH1 = page.getByRole("heading", {
      level: 1,
      name: LIBRARY_HEADING,
    });
    await expect(libraryH1).toBeVisible({ timeout: 10_000 });
    await expect(rowLink).toBeFocused();
    await expect(libraryH1).not.toBeFocused();
    await expect(page).toHaveTitle(LIBRARY_TITLE);
  });

  test("Back with NO capture (cold boot into the article → Back to library): the uniform h1 rule still owns focus (D14-08/D14-03; D15-12 session-only)", async ({
    page,
  }) => {
    await seedCorpus(page);
    // A TRUE cold boot straight into the article: the library never mounted
    // this session, so no departure capture exists (D15-12 — session state
    // only). The library list still sees the seeded corpus on arrival.
    await page.goto("about:blank");
    await page.goto(`${BASE}/#/article/${libraryFixtures[0]!.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: libraryFixtures[0]!.provenance.title }),
    ).toBeVisible({ timeout: 10_000 });

    // hasAppHistory is false (no in-app hashchange yet) → the literal "#/"
    // fallback; the warm hashchange mount finds NO snapshot → the mount
    // effect's warmMount h1 focus fires, byte-unchanged (D14-08/D14-03 —
    // the D15-11 deferral only applies when a snapshot exists).
    await page.getByRole("button", { name: "Back to library" }).click();
    const libraryH1 = page.getByRole("heading", {
      level: 1,
      name: LIBRARY_HEADING,
    });
    await expect(libraryH1).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("link", { name: /^All \(\d+\)/ })).toBeVisible({ timeout: 10_000 });
    await expect(libraryH1).toBeFocused();
    await expect(page).toHaveTitle(LIBRARY_TITLE);
  });

  test("view switch: replaceState URL + aria-current move + library h1 focus + title unchanged (D14-13/D14-15/D14-25)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");
    await expect(page).toHaveTitle(LIBRARY_TITLE);

    // A real reader click on the Finished switcher link.
    await page.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }).click();
    // replaceState semantics: the URL changed in place…
    await expect(page).toHaveURL(/#\/finished$/);
    // …aria-current moved to Finished (exactly one)…
    await expect(
      page.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".view-switcher a[aria-current='page']")).toHaveCount(1);
    // …the uniform h1 rule fired on the swap (D14-15)…
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeFocused();
    // …and the library title is CONSTANT across views (D14-25).
    await expect(page).toHaveTitle(LIBRARY_TITLE);
  });

  test("history: Back from an article returns to the ORIGINATING view, never an intermediate switch (D14-13/D14-14)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // Two switches — each replaces the library's single history entry, so
    // the entry now reads #/finished (the #/all switch was never pushed).
    await page.getByRole("link", { name: `All (${EXPECTED_ALL_COUNT})` }).click();
    await expect(page).toHaveURL(/#\/all$/);
    await page.getByRole("link", { name: `Finished (${EXPECTED_COUNTS.finished})` }).click();
    await expect(page).toHaveURL(/#\/finished$/);

    // Open an article (a destination PUSH), then go Back.
    await page.locator(".library-list a[href^='#/article/']").first().click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeHidden({
      timeout: 10_000,
    });
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
      timeout: 10_000,
    });
    // Back landed on the FINAL (#/finished) view — the intermediate #/all
    // entry never existed (replaceState — D14-13/D14-14).
    await expect(page).toHaveURL(/#\/finished$/);
    await expect(page.getByRole("link", { name: /^Finished \(\d+\)/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("deep link: the hl mark is focused and the article h1 is NOT (D14-05)", async ({ page }) => {
    // The jump-bidirectional seeding, minimized: a standalone article with a
    // derived-and-verified CONFIDENT anchor (re-resolves confident in the
    // app through the shipped resolver — never a forked offset).
    const ARTICLE_ID = "rv-deep-link-corpus";
    const HIGHLIGHT_ID = "hl-rv-deep-link-1";
    const TITLE = "The Lantern Slack Survey";
    const article = makeArticle({
      id: ARTICLE_ID,
      title: TITLE,
      paragraphs: [
        "The lantern survey began as a joke about the harbor's appetite for spare parts and ended as the only complete census of slack wire, spare glass, and unlit wicks ever taken on this coast.",
        "Each keeper recorded the state of the lantern room in a margin notebook, and the margins slowly filled with weather, small repairs, and the occasional confession about a night the light burned fainter than the ledger admitted.",
        "When the survey was finally collated, the inspectors found that the joke had become a mirror: the harbor, it turned out, had been keeping careful track of itself all along, and simply wanted someone to ask.",
      ],
    });
    const anchor = confidentHighlightOn(article);
    await seedRows(page, {
      articles: [article],
      highlights: [highlightRow(ARTICLE_ID, anchor, HIGHLIGHT_ID)],
    });

    // The deep link (in-app hash arrival): the jump pipeline owns focus.
    await page.goto(`${BASE}/#/article/${ARTICLE_ID}/h/${HIGHLIGHT_ID}`);
    await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible({
      timeout: 10_000,
    });
    const mark = page.locator(`mark.highlight[data-highlight-id="${HIGHLIGHT_ID}"]`);
    await expect(mark.first()).toBeVisible({ timeout: 10_000 });
    await expect(mark.first()).toBeFocused();
    // Most-specific target wins — the h1 default never fired (D14-05).
    await expect(page.getByRole("heading", { level: 1, name: TITLE })).not.toBeFocused();
  });

  test("restore beats h1: opening the mid-article standalone shows the restoration marker and never focuses the h1 (D14-10)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // STANDALONE_PROGRESS is seeded at a mid fraction — the saved-location
    // restore (scroll/turn + marker) owns the arrival; the h1 default never
    // runs. Plan 18-03 (D18-06 — deliberate retirement): the passive
    // restoration marker + polite announce replace the retired resume
    // banner and its "You left off here" copy; the restore-beats-h1
    // invariant below is preserved unchanged.
    await page.locator(`.library-list a[href="#/article/${STANDALONE_PROGRESS.id}"]`).click();
    const articleH1 = page.getByRole("heading", {
      level: 1,
      name: STANDALONE_PROGRESS.provenance.title,
    });
    await expect(articleH1).toBeVisible({ timeout: 10_000 });
    const marker = page.locator(".restoration-marker");
    await expect(marker).toHaveCount(1, { timeout: 10_000 });
    await expect(
      page.getByRole("status").filter({ hasText: "Returned to where you left off." }),
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(articleH1).not.toBeFocused();
  });

  test("overlay stability: opening + closing the settings panel never touches the title (D14-11)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");
    await expect(page).toHaveTitle(LIBRARY_TITLE);

    // The header trigger (accessible name "Reading settings" — Header.tsx).
    await page.getByRole("button", { name: "Reading settings" }).click();
    await expect(page.locator("dialog.settings-panel")).toBeVisible();
    await expect(page).toHaveTitle(LIBRARY_TITLE);

    // Native <dialog> Esc close — the title is unchanged after, too.
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.settings-panel")).toBeHidden();
    await expect(page).toHaveTitle(LIBRARY_TITLE);
  });

  test("error parity: a nonexistent article id focuses the error h1 + sets the truthful title (D14-06)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // From an in-app surface: a plain hash assignment (push + hashchange →
    // warm arrival) to an id no row will ever satisfy.
    await page.evaluate(() => {
      window.location.hash = "#/article/rv-article-that-does-not-exist";
    });
    const errorH1 = page.getByRole("heading", {
      level: 1,
      name: "Couldn't open this article.",
    });
    await expect(errorH1).toBeVisible({ timeout: 10_000 });
    await expect(errorH1).toBeFocused();
    await expect(page).toHaveTitle("Couldn't open this article — Keepbook");
  });

  test("EPUB chapter title: opening a seeded chapter titles the tab Chapter — Book — Keepbook (D14-07)", async ({
    page,
  }) => {
    await seedCorpus(page);
    // The all-done book is finished: it lives in All, not the Unfinished landing.
    await openView(page, "#/all");

    // Expand the all-done book row and open its first chapter through the
    // real chapter link (a reader click — push + warm arrival).
    const bookRow = page.locator(".library-list > li").filter({ hasText: BOOK_ALL_DONE.title });
    await bookRow.locator(".book-toggle").click();
    await bookRow.locator(`.book-chapter-list a[href="#/article/${DONE_C0.id}"]`).click();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: DONE_C0.provenance.title,
      }),
    ).toBeVisible({ timeout: 10_000 });
    // D14-07 — the combined content portion (chapter — book) + the suffix;
    // both titles are short, so no 64-char truncation applies.
    await expect(page).toHaveTitle(
      `${DONE_C0.provenance.title} — ${BOOK_ALL_DONE.title} — Keepbook`,
    );
  });

  test("review destination: the shell Highlights link sets the destination title + focuses the h1 (D14-01/D14-02; D15-06/D15-02)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // The shell's Highlights link (Plan 15-02 / OQ1 — nav Primary; the
    // in-page D10-02 button is gone, this is the sole entry). A plain
    // <a href> activation pushes + fires hashchange, so the ReviewView
    // mount is WARM.
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Notebook" })
      .click();
    const reviewH1 = page.getByRole("heading", {
      level: 1,
      name: "Notebook",
    });
    await expect(reviewH1).toBeVisible({ timeout: 10_000 });
    await expect(reviewH1).toBeFocused();
    await expect(page).toHaveTitle("Notebook — Keepbook");
  });
});

// ── Plan 16-01 Task 2 — LIB-09/LIB-10: strip view-stability and
// membership-pure switcher counts mid-search (D16-16). D16-14 (strip
// gated to the All view) is SUPERSEDED by 2026-09-08 user feedback — the
// strip is pinned chrome above the view switcher, so the section now
// mounts on EVERY view; the strip component itself stays byte-unchanged
// (D16-15). Strengthen-only: no existing test above was modified or
// removed.
test.describe("LIB-09/LIB-10 — no-matches era: strip stability + counts-pure mid-search", () => {
  test("Continue Reading strip: mounted and visible on every view — unfinished, all, and finished (D16-14 superseded; D16-15 byte-unchanged)", async ({
    page,
  }) => {
    await seedCorpus(page);

    // Every view: the section is unconditionally mounted and the strip
    // shows the in-progress corpus (STANDALONE_PROGRESS has a mid-article
    // location ⇒ strip cards exist regardless of the view's membership).
    // The pinned chrome never disappears when the reader switches views.
    for (const view of ["unfinished", "all", "finished"] as const) {
      await openView(page, VIEW_HREFS[view]);
      // Issue #241 — Continue reading is a library section; it ignores
      // the view.
      const section = page.locator(".library-section-continue-reading");
      await expect(section).toBeVisible();
      await expect(
        section.getByRole("heading", { level: 2, name: /^Continue reading \d+$/ }),
      ).toBeVisible();
    }

    // Issue #240 — the strip holds real reading only: the lingered
    // standalone (31 s of Time read at offset 0) and the mid-article one
    // are there; the merely opened one — the corpus's MOST RECENT activity
    // — is not, nor is the never-opened one.
    const strip = page.locator(".library-section-continue-reading");
    const card = (id: string) => strip.locator(`a.library-card-link[href="#/article/${id}"]`);
    await expect(card(STANDALONE_LINGERED.id)).toBeVisible();
    await expect(card(STANDALONE_PROGRESS.id)).toBeVisible();
    await expect(card(STANDALONE_OPENED.id)).toHaveCount(0);
    await expect(card(STANDALONE_UNREAD.id)).toHaveCount(0);
  });

  test("view-switcher counts stay membership-pure while a zero-match search narrows the list (D16-16)", async ({
    page,
  }) => {
    await seedCorpus(page);
    await openView(page, "#/");

    // Capture a switcher link's accessible name BEFORE the search. Counts
    // live in the accessible names (D14-23) — the rendered text content IS
    // the accessible name for these links.
    const unfinishedLink = page.getByRole("link", { name: /^Unfinished \(\d+\)$/ });
    const unfinishedNameBefore = (await unfinishedLink.textContent())?.trim();
    expect(unfinishedNameBefore).toContain("Unfinished (");

    // A zero-match query narrows the view to zero rows — each section
    // shows its filtered miss (D16-13, issue #241)…
    await page.locator("input#library-search").fill("zzzz-no-matches-query");
    await expect(page.locator(".library-no-matches").first()).toBeVisible();
    await expect(page.locator(".library-list > li")).toHaveCount(0);

    // …and the captured accessible name is IDENTICAL after the list
    // narrows — a search never rewrites what "Unfinished (N)" means (D16-16).
    await expect(unfinishedLink).toHaveAccessibleName(unfinishedNameBefore!);

    // ALL three switcher names still carry the policy-expected membership
    // totals mid-search (the exact EXPECTED_* names — structural lock).
    await expectSwitcherCounts(page);
  });
});
