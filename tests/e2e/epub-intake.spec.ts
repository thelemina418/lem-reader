// tests/e2e/epub-intake.spec.ts
// Plan 12-05 Task 3 — ING-05 SC#1 browser-level proof. The whole book
// journey through the REAL pipeline: picker → .epub client arm → chunked
// base64 → POST /api/ingest?format=epub (Vite Node dev middleware) →
// server/ingest.ts fifth Stage-1 branch → epubToBooks → per-chapter parse +
// anchor gate → book envelope → booksStore.saveBook (one transaction) →
// Dexie v5 → the book-aware library surface (BookRow grouping, strip
// entries, tag/search surfacing, cascade removal). No test bypasses the UI
// — every upload drives input#ingest-file via setInputFiles + the Add file
// button (the pdf-intake.spec.ts no-direct-API-POST discipline).
//
// Harness (cloned from tests/e2e/pdf-intake.spec.ts, which cloned
// markdown-upload.spec.ts):
//   - BASE URL:    http://localhost:5173 (Vite dev server; /api/ingest
//                  middleware serves the full /server pipeline)
//   - beforeEach:  image-stub route + IndexedDB wipe via the shared
//                  annotations/_fixtures.ts wipeDatabase
//   - fixtures:    the in-test synthetic EPUB corpus built from the imported
//                  generator builders (tests/unit/server/epub-fixtures.ts —
//                  the generator IS the fixture source; 12-01 discipline)
//   - refresh:     page.reload() after upload — the book success path STAYS
//                  on #/ and LibraryView loads once per mount, so the
//                  reload forces the remount that reveals the new book row
//                  (the 08-05 openLibrary remount precedent)
//
// Row-count discipline (the 08-05 direct-child lesson): top-level rows are
// counted with `.library-list > li` — chapter sub-rows live INSIDE the book
// li as nested children and never inflate the count.
//
// Threat register (12-05-PLAN <threat_model>):
//   - T-12-12 (accidental destructive cascade) → the remove case proves the
//     BookRemoveConfirm copy names the chapter count, data-initial-focus
//     lands on Keep book, and the cascade leaves ZERO rows across all six
//     Dexie stores for the book's ids.
//   - T-12-15 (disclosure state confusion) → the grouping case asserts the
//     real aria-expanded/aria-controls pairing + that row-click never
//     toggles (two gestures, two targets).
import { test, expect, type Page } from "@playwright/test";
import {
  BASE,
  announcementRegion,
  wipeDatabase,
  selectRangeInBlock,
  findFirstBlockWithText,
  switchMode,
  waitForReadingSurface,
} from "./annotations/_fixtures";
// Issue #185 round 5 — the observable turn-commit wait (one home, the
// pagination family's own readiness plumbing; same DEV overflow-settled
// contract the round-3 conversion built).
import {
  readPagination,
  waitForPageSettled,
  waitForPaginationSettled,
} from "./pagination/_harness";
// The location-lifecycle readiness helpers (waitForLocationSaved /
// locationSaveMarker / restoredScrollY) — one home for epub + pdf intake.
import { locationSaveMarker, waitForLocationSaved, restoredScrollY } from "./location-readiness";
import { readingDetailsDialog, readingDetailsTagInput, saveReadingDetails } from "./readingDetails";
import {
  validBookEpub3,
  mixedAdmissionBook,
  drmAdeptBook,
  corruptNotEpub,
  emptyBook,
  renderedFigureBook,
  refusedFigureBook,
} from "../unit/server/epub-fixtures";
// Plan 16-03 — the shared dialog-opening helper (the forms live behind the
// header Add button's modal since the add-section dissolution). Issue #163:
// every successful book upload lands on the QUIET close (the remembered
// checkbox unchecked BEFORE the submission) — the dialog closes onto the
// library with the confirmation announced and the new row Unread.
import {
  openAddDialog,
  pickSource,
  setOpenAfterAdding,
  awaitQuietClosed,
} from "./library/add-dialog";
// The client-side cap for the over-cap refusal gate (the 11-04 earliest-
// enforcement proof: the picker refuses on file.size BEFORE any read).
import { EPUB_MAX_BYTES } from "../../src/ingestion/types";
// The D-05 substrate — used to compute the FINISHED-location seed offset in
// Node with the SAME normalizeText + graphemeClusters the reading surface
// uses in-browser (the 08-05 "seed graphemeOffset = total for deterministic
// Finished state" precedent; a one-screen chapter's window scroll can never
// reach the 98% offset, so the finished state is seeded, not scrolled).
import { normalizeText, graphemeClusters } from "../../src/content/normalizeText";
import type { CanonicalArticle } from "../../src/content/types";
import { showBooksAsRows } from "./library/booksAsRows";
import { seedTimeRead } from "./library/seedStoreRows";
import { LIBRARY_HEADING } from "./_library";

/** Baseline top-level rows after the wipe: the fresh-library starter
 * corpus (src/fixtures `fixtures` = libraryFixtures). The 7-article
 * regression corpus (FIXTURES) stays URL-addressable but does NOT render
 * as library rows since the Getting Started split (b13eba5) — counting it
 * here was the pre-refresh rot (issue #81). */
const BASELINE_ROWS = (await import("../../src/fixtures")).libraryFixtures.length;

/** The calm status line inside the Add dialog's live region. */
function ingestStatus(page: Page, text: string): import("@playwright/test").Locator {
  return page.locator("dialog.add-dialog .status").filter({ hasText: text });
}

/** Open the Add dialog on the file source, attach an EPUB to the picker,
 * and submit via the Add file button (every drive goes through the real
 * header button — ADD-01). Idempotent open: after a REFUSAL the dialog
 * stays open, so consecutive drives in one test skip the trigger click.
 * Issue #163: the quiet landing is selected BEFORE the submission — these
 * drives need the book saved Unread on the library, never auto-opened. */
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

/** Issue #163 — a book success CLOSES the dialog onto the library (the
 * quiet landing — the dialog closes itself; nothing here dismisses it).
 * Wait for the confirmation announcement, optionally pinning the honest
 * skip sentence it carries (the D12-11 copy rides the notice); the
 * durable disclosure is re-asserted on the BookRow by the callers. The
 * new row is already in the library (the snapshot invalidated before the
 * close). */
async function awaitBookLanding(page: Page, skipText?: string): Promise<void> {
  await awaitQuietClosed(page, skipText ?? "Saved to your library.");
}

/** Upload the canonical 4-chapter book and wait for the quiet-close
 * landing + the new row. Issue #163: a book success CLOSES the dialog onto
 * the library (the quiet landing — the checkbox was unchecked before the
 * submission); the never-opened book is Unread, and the new row is already
 * there (onSaved → snapshot invalidation fired before the close). */
async function uploadValidBook(page: Page): Promise<void> {
  await uploadEpub(page, "the-synthetic-book.epub", validBookEpub3());
  await awaitBookLanding(page);
  await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });
}

/**
 * Remount LibraryView so the freshly-saved book renders. Plan 16-03: the
 * book success path invalidates the library snapshot via onSaved (the row appears
 * without a remount — uploadValidBook waits on it), so the reload is a
 * belt-and-suspenders remount for the derivations below (the 08-05
 * precedent, kept for the deterministic one-load-per-mount discipline).
 */
async function reloadLibrary(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".library-list > li").first()).toBeVisible({
    timeout: 10_000,
  });
}

/** The single book row (scoped for strict-mode uniqueness). */
function bookRow(page: Page): import("@playwright/test").Locator {
  return page.locator("li.book-row");
}

/** Expand the book's chapter region via the real chevron button. */
async function expandBook(page: Page): Promise<void> {
  await bookRow(page).locator(".book-toggle").click();
  await expect(bookRow(page).locator(".book-toggle")).toHaveAttribute("aria-expanded", "true");
}

/** Wait for an opened chapter's reading surface (pdf-intake waitForOpenedArticle). */
async function waitForOpenedArticle(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
    timeout: 10_000,
  });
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
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__lemPagination !== undefined,
    undefined,
    { timeout: 10_000 },
  );
  await waitForReadingSurface(page);
}

/** readRow — single Dexie row by key (remove-cascade.spec.ts L71-103). */
async function readRow(
  page: Page,
  storeName: string,
  key: IDBValidKey,
): Promise<Record<string, unknown> | null> {
  type SerializableKey = string | number | (string | number)[];
  return page.evaluate<Record<string, unknown> | null, { storeName: string; key: SerializableKey }>(
    async ({ storeName, key }): Promise<Record<string, unknown> | null> => {
      return new Promise<Record<string, unknown> | null>((resolve) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            resolve(null);
            return;
          }
          const tx = db.transaction(storeName, "readonly");
          const getReq = tx.objectStore(storeName).get(key as IDBValidKey);
          getReq.onsuccess = () =>
            resolve((getReq.result ?? null) as Record<string, unknown> | null);
          getReq.onerror = () => resolve(null);
        };
        req.onerror = () => resolve(null);
      });
    },
    { storeName, key: key as SerializableKey },
  );
}

/** countRows — count a Dexie store's rows (remove-cascade.spec.ts L109-130). */
async function countRows(page: Page, storeName: string): Promise<number> {
  return page.evaluate(async (storeName) => {
    return new Promise<number>((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          resolve(-1);
          return;
        }
        const tx = db.transaction(storeName, "readonly");
        const countReq = tx.objectStore(storeName).count();
        countReq.onsuccess = () => resolve(countReq.result);
        countReq.onerror = () => resolve(-1);
      };
      req.onerror = () => resolve(-1);
    });
  }, storeName);
}

/** readAllRows — every row of a Dexie store, read raw (the readRow/countRows
 * one-home family; issue #185 round 5's tag-chip + observable-write polls
 * read whole stores because their rows are few and the wanted predicate is
 * the caller's). */
async function readAllRows<T>(page: Page, storeName: string): Promise<T[]> {
  return page
    .evaluate(async (storeName) => {
      return new Promise<unknown[]>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            resolve([]);
            return;
          }
          const tx = db.transaction(storeName, "readonly");
          const getReq = tx.objectStore(storeName).getAll();
          getReq.onsuccess = () => resolve(getReq.result ?? []);
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      });
    }, storeName)
    .then((rows) => rows as T[]);
}

/** Read one article row from Dexie by id (raw — extra index keys intact,
 * harmless to normalizeText which only reads blocks/footnotes/lang). */
async function readArticleRow(page: Page, articleId: string): Promise<CanonicalArticle> {
  const row = await readRow(page, "articles", articleId);
  expect(row, `article row ${articleId} must exist`).not.toBeNull();
  return row as unknown as CanonicalArticle;
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
  // Issue #207 — this spec proves the book ROW; books default to covers.
  await showBooksAsRows(page);
});

test.describe("ING-05 — EPUB book intake (SC#1)", () => {
  test("book grouping: one expandable row, four nested chapters, open + collapse", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await uploadValidBook(page);
    await reloadLibrary(page);

    // ONE book row at top level; the chapter articles NEVER render as
    // top-level rows (D12-01) — the count stays fixtures + the one book.
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);
    await expect(bookRow(page)).toHaveCount(1);
    await expect(
      // h3 under the Books section's h2 (issue #241).
      bookRow(page).getByRole("heading", { level: 3, name: "The Synthetic Book" }),
    ).toBeVisible();

    // T-12-15 — real disclosure semantics BEFORE expanding: collapsed
    // aria-expanded + a resolvable aria-controls region.
    const toggle = bookRow(page).locator(".book-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const regionId = await toggle.getAttribute("aria-controls");
    expect(regionId).toBeTruthy();
    await expect(page.locator(`#${regionId}`)).toBeHidden();

    // Expand → exactly 4 chapter sub-rows (nested — never top-level).
    await expandBook(page);
    await expect(bookRow(page).locator(".book-chapter-list > li")).toHaveCount(4);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);

    // The sub-rows reuse the LibraryRow anatomy one level below (h4).
    await expect(
      bookRow(page).getByRole("heading", { level: 4, name: "Chapter 1. Loomings" }),
    ).toBeVisible();

    // No skip disclosure on the clean book (D12-11 — absent at 0).
    await expect(bookRow(page).locator(".book-skip-disclosure")).toHaveCount(0);

    // Open chapter 1 → it opens in the reader (h1 = chapter title).
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Loomings" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c00$/, {
      timeout: 10_000,
    });
    await waitForOpenedArticle(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Chapter 1. Loomings" }),
    ).toBeVisible();

    // Back → collapse works (aria-expanded false again, region hidden).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expandBook(page);
    await bookRow(page).locator(".book-toggle").click();
    await expect(bookRow(page).locator(".book-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`#${regionId}`)).toBeHidden();
  });

  test("skip disclosure: mixed admission shows the calm note; admitted chapters open", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // mixedAdmissionBook: 2 readerable chapters + 1 pure-image plate →
    // skippedCount 1. Issue #163: the book success CLOSES onto the library
    // (the quiet landing), and the confirmation ANNOUNCES the honest
    // skipped-chapter count at the moment of success; the durable skip
    // disclosure is asserted again on the ROW below (never silently
    // missing).
    await uploadEpub(page, "mixed-book.epub", mixedAdmissionBook());
    await awaitBookLanding(page, "1 chapter could not be read.");
    await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });

    // …and the LIBRARY grouping discloses it again (D12-11 — never silently
    // missing): 2 admitted chapter sub-rows + the calm note.
    await reloadLibrary(page);
    await expect(bookRow(page)).toHaveCount(1);
    await expandBook(page);
    await expect(bookRow(page).locator(".book-chapter-list > li")).toHaveCount(2);
    await expect(bookRow(page).locator(".book-skip-disclosure")).toHaveText(
      "1 chapter could not be read.",
    );

    // The admitted chapters open like any article.
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Loomings" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c00$/, {
      timeout: 10_000,
    });
    await waitForOpenedArticle(page);
  });

  test("tag + search: book tags surface the BOOK row; chapter-title search finds the book", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Tag the book in its Reading details (issue #221 — D12-04: tags live
    // on the Book; the row shows them read-only). Type + Enter commits the
    // draft tag; Save writes it with the rest in the dialog's one put.
    await bookRow(page).locator(".library-row-edit").click();
    const dialog = readingDetailsDialog(page);
    await expect(dialog).toBeVisible();
    const bookTagInput = readingDetailsTagInput(page);
    await bookTagInput.fill("essays");
    await bookTagInput.press("Enter");
    await saveReadingDetails(page);
    await expect(
      bookRow(page).locator(".tag-chip-readonly").filter({ hasText: "essays" }),
    ).toBeVisible();
    // Issue #185 round 5: observe the books-row write itself — the poll
    // returns when the row's tags carry "essays".
    await expect
      .poll(
        async () => {
          const rows = await readAllRows<{ title?: string; tags?: string[] }>(page, "books");
          const book = rows.find((r) => r.title === "The Synthetic Book");
          return (book?.tags ?? []).includes("essays");
        },
        {
          timeout: 10_000,
          message: 'the Reading details save never landed "essays" on the books row',
        },
      )
      .toBe(true);

    // Reload so the chip strip derives essays (article tags ∪ book tags).
    await reloadLibrary(page);
    const essaysChip = page.locator(".tag-filter .tag-chip").filter({ hasText: "essays" });
    await expect(essaysChip).toBeVisible();

    // The tag filter surfaces the BOOK row ONLY — never standalone chapter
    // rows (D12-04): exactly one top-level li (the book).
    await essaysChip.click();
    await expect(essaysChip).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".library-list > li")).toHaveCount(1);
    await expect(bookRow(page)).toHaveCount(1);

    // Clear the filter — all rows return (fixtures + the book).
    await essaysChip.click();
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);

    // Search by a CHAPTER title surfaces the book row (D12-04 — "find the
    // essay collection containing the essay"): one top-level row, the book.
    await page.locator("input#library-search").fill("loomings");
    await expect(page.locator(".library-list > li")).toHaveCount(1);
    await expect(bookRow(page)).toHaveCount(1);
    await expect(bookRow(page)).toContainText("The Synthetic Book");
  });

  test("Continue-Reading: ONE book-level entry resuming the last-read chapter", async ({
    page,
  }) => {
    // The synthetic chapters fit ONE default-viewport screen (773px body /
    // 720px viewport → 53px of scroll, graphemeOffset stays 0). Shrink the
    // viewport so the chapter has real scroll depth and a mid-article
    // window-scroll saves a NONZERO offset (setViewportSize is the
    // sanctioned harness control — the 06 high-zoom precedent).
    // 13-06 repair: 360×640 (the D13-13 pinned mobile geometry) — at
    // 360×480 the 13-04 compact metadata spot (~209px) leaves the 251px
    // page-1 box physically unsplittable (no widow-legal slice fits under
    // the spot), so the guard's honest scrolling fallback fires and the
    // M-label round-trip below cannot pass. At 640 the spot + a
    // widow-legal slice coexist (the 13-04 header-geometry target).
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Open chapter 2, switch to scrolling, scroll partway, let the
    // location save settle (the persistence.spec timing discipline).
    await expandBook(page);
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 2. The Carpet-Bag" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, {
      timeout: 10_000,
    });
    await waitForOpenedArticle(page);
    await switchMode(page); // M-shortcut — the readingMode write is store-observed
    const chapterId = chapterIdFromUrl(page.url());
    const saveMarker = await locationSaveMarker(page);
    await page.evaluate(() => window.scrollTo(0, 300));
    await waitForLocationSaved(page, chapterId, saveMarker);
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    expect(scrollYBefore, "expected to have scrolled inside chapter 2").toBeGreaterThan(200);
    // Issue #240 — a shallow scroll can legitimately save offset 0 (block
    // granularity), and opening is not reading: the chapter enters
    // Continue reading through real reading — here 31 s of Time read.
    await seedTimeRead(page, chapterId, 31);

    // Back to the library → exactly ONE strip entry, the BOOK-level
    // title + "Chapter N of M" card (D12-02; issue #242 — chapters never
    // double-list individually).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    const stripRows = page.locator(".continue-reading-row");
    await expect(stripRows).toHaveCount(1);
    const bookEntry = stripRows.filter({
      hasText: /The Synthetic Book[\s\S]*Chapter 2 of 4/,
    });
    await expect(bookEntry).toBeVisible();

    // Clicking it opens chapter 2 AT THE SAVED POSITION (D12-07 resume) —
    // block-level restore tolerance, never top-of-article for a mid-article
    // save (the persistence.spec tolerances mirrored verbatim).
    await bookEntry.locator("a").click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, {
      timeout: 10_000,
    });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Issue #185 round 5: the restore IS the wait (was a guessed 1000ms
    // settle before a raw read — the poll cannot return before the
    // restore moves the viewport).
    const scrollYAfter = await restoredScrollY(page);
    expect(scrollYAfter).toBeGreaterThan(100);
    expect(Math.abs(scrollYAfter - scrollYBefore)).toBeLessThan(600);
  });

  test("book progress: finishing a chapter advances the book hairline to 1/4", async ({ page }) => {
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Finish chapter 1 DETERMINISTICALLY (the 08-05 precedent): a synthetic
    // chapter fits one viewport screen, so window-scroll can never carry the
    // saved offset past the 98% threshold (max scroll 53px → offset 0) —
    // seed graphemeOffset = total via raw IndexedDB instead, with `total`
    // computed in Node by the SAME normalizeText + graphemeClusters the
    // in-browser derivation uses.
    await expandBook(page);
    const chapter1Href = await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Loomings" })
      .locator('a[href^="#/article/"]')
      .getAttribute("href");
    const chapterId = (chapter1Href ?? "").replace("#/article/", "");
    expect(chapterId).toMatch(/-c00$/);
    const articleRow = await readArticleRow(page, chapterId);
    const total = graphemeClusters(normalizeText(articleRow), articleRow.lang).length;
    expect(total).toBeGreaterThan(0);
    await page.evaluate(
      async ({ chapterId, total }) => {
        const location = {
          schemaVersion: 1,
          articleId: chapterId,
          revision: 1,
          graphemeOffset: total, // 100% — >= 0.98 x total by construction
          savedAt: new Date().toISOString(),
        };
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open("lem-reader");
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("location", "readwrite");
            tx.objectStore("location").put(location);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      },
      { chapterId, total },
    );

    // Remount — issue #206: the book hairline = book progress (text read);
    // the synthetic book's four chapters are equal in length, so finishing
    // one of them → scaleX(0.25) on the card's ProgressHairline fill.
    await reloadLibrary(page);
    const fill = bookRow(page).locator(".book-card .progress-hairline-fill");
    await expect(fill).toBeVisible();
    await expect(fill).toHaveAttribute("style", expect.stringContaining("scaleX(0.25)"));
  });

  test("remove cascade: book + chapters + highlight + note + location all go (T-12-12)", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Open chapter 1 and create a highlight through the REAL selection flow
    // (chapters annotate identically to any article — SC#1's second half).
    await expandBook(page);
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Loomings" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/(epub-[a-z0-9-]+)$/, {
      timeout: 10_000,
    });
    const chapterUrl = page.url();
    const chapterId = chapterUrl.match(/#\/article\/(.+)$/)?.[1] ?? "";
    expect(chapterId).toMatch(/-c00$/);
    await waitForOpenedArticle(page);

    const blockIndex = await findFirstBlockWithText(page, 24);
    expect(blockIndex).not.toBe(-1);
    expect(await selectRangeInBlock(page, blockIndex, 0, 24)).toBeTruthy();
    const toolbar = page.locator(".selection-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Slot 1: Default" }).click();
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    const highlightId = await mark.getAttribute("data-highlight-id");
    expect(highlightId).toBeTruthy();

    // Seed a note (on the real highlight) + a location for the chapter —
    // the remove-cascade.spec.ts raw-IndexedDB discipline.
    await page.evaluate(
      async ({ chapterId, highlightId }) => {
        const note = {
          schemaVersion: 1,
          id: "nt-book-cascade-001",
          highlightId,
          text: "Seeded note for the book cascade assertion.",
          updatedAt: "2026-08-18T00:00:00.000Z",
        };
        const location = {
          schemaVersion: 1,
          articleId: chapterId,
          revision: 1,
          graphemeOffset: 42,
          savedAt: "2026-08-18T00:00:00.000Z",
        };
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open("lem-reader");
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(["notes", "location"], "readwrite");
            tx.objectStore("notes").put(note);
            tx.objectStore("location").put(location);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      },
      { chapterId, highlightId },
    );
    const bookId = chapterId.replace(/-c\d+$/, "");

    // Back to the library → Remove book → BookRemoveConfirm.
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expandBook(page);
    // Issue #67 — the remove trigger is the row action cluster's trash
    // icon (the shared .library-row-remove aria-label template); the
    // chapter sub-rows carry no cluster, so this locates exactly one.
    await bookRow(page).locator(".library-row-remove").click();

    const dialog = page.locator("dialog.book-remove-confirm");
    await expect(dialog).toBeVisible();
    // Copy names the consequence with the chapter count (T-12-12); the
    // cascade is honest about chapter notes too (#208).
    await expect(dialog).toContainText(
      "Remove The Synthetic Book? Its 4 chapters and their highlights and notes will be removed.",
    );
    // Pitfall 8 — non-destructive default focus.
    await expect(dialog.locator(".book-remove-cancel")).toHaveAttribute(
      "data-initial-focus",
      "true",
    );

    // Proceed → the ONE-transaction cascade (the sole removeBook call site).
    await dialog.locator(".book-remove-destructive").click();
    await expect(dialog).not.toBeVisible();

    // The book row disappears AND zero rows remain for its chapters (they
    // were never top-level; the library returns to the fixture baseline).
    await expect(bookRow(page)).toHaveCount(0);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);

    // Physical Dexie proof (T-8-19 discipline): books/articles/highlights/
    // notes/location are ALL empty of the book's ids.
    expect(await readRow(page, "books", bookId)).toBeNull();
    expect(await countRows(page, "articles")).toBe(0);
    expect(await readRow(page, "highlights", highlightId ?? "")).toBeNull();
    expect(await readRow(page, "notes", "nt-book-cascade-001")).toBeNull();
    expect(await readRow(page, "location", [chapterId, 1])).toBeNull();
  });

  test("dedupe-refuse: re-uploading identical EPUB bytes stays ONE book", async ({ page }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // First upload — book-level dedupe key = content-hash book id.
    await uploadValidBook(page);
    await reloadLibrary(page);
    await expect(bookRow(page)).toHaveCount(1);

    // Second upload — IDENTICAL builder bytes → calm already-in-library
    // copy (D7-07 at book level), no overwrite, no orphans.
    await uploadEpub(page, "the-synthetic-book.epub", validBookEpub3());
    await expect(ingestStatus(page, "Already in your library.")).toBeVisible({ timeout: 15_000 });

    // Still exactly one book row (stable row count).
    await reloadLibrary(page);
    await expect(bookRow(page)).toHaveCount(1);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);
  });
});

// ── Plan 12-06 Task 2 — SC#2 + SC#3 + the refusal no-side-effect gates ───────
//
// The reader-side half of the phase exit: chapters are INDISTINGUISHABLE
// from articles to the reading engine (proven, not assumed), cross-chapter
// navigation is calm + keyboard-reachable in both modes, reopen-resume and
// book progress derive from per-chapter locations, and every refusal class
// (DRM / corrupt / empty / over-cap) surfaces calmly with ZERO library side
// effects. All 12-05 cases above stay intact (strengthen-only).

/** The chapter article id from the current URL (epub-<hash>-cNN). */
function chapterIdFromUrl(url: string): string {
  return url.match(/#\/article\/(.+)$/)?.[1] ?? "";
}

/**
 * Wait for an opened chapter's reading surface WITHOUT the __lemPagination
 * gate — that hook publishes only in paginated mode (PaginatedSurface's
 * pagination effect), so a scrolling-mode reload would hang on the 12-05
 * waitForOpenedArticle helper. Paginated contexts wait for the hook
 * explicitly via waitForPaginationHook below.
 */
async function waitForOpenedChapter(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
    timeout: 10_000,
  });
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
  // Issue #185 round 5: the guessed 600ms settle becomes the mode-aware
  // observable settle (fonts + live surface + the paginated overflow flag —
  // waitForReadingSurface). It never covered the 1200ms-debounced open-save
  // (that lands later by construction), and every dependent read below the
  // open helpers is either auto-retrying or itself a poll now.
  await waitForReadingSurface(page);
}

/** Wait for the paginated surface's FRESH commit — the live page fragment
 * mounting (window.__lemPagination persists across article swaps in
 * scrolling mode, so the hook alone can resolve on stale values; the
 * fragment only renders once the CURRENT article's pages committed).
 * Issue #185 round 5: the fragment-visibility proof above is the freshness
 * gate, then the harness's own settled wait (REUSE-DO-NOT-FORK — the
 * round-3 overflow-settled contract) replaces the guessed 400ms. */
async function waitForPaginatedSurface(page: Page): Promise<void> {
  await expect(page.locator(".page-fragment [data-block-index]").first()).toBeVisible({
    timeout: 10_000,
  });
  await waitForPaginationSettled(page);
}

/** Read the DEV pagination hook's committed state (T-04-16). */
async function devPagination(page: Page): Promise<{ pagesLength: number; currentPageIdx: number }> {
  return page.evaluate(() => {
    const dev = (window as unknown as Record<string, unknown>).__lemPagination as
      { pagesLength: number; currentPageIdx: number } | undefined;
    return {
      pagesLength: dev?.pagesLength ?? 0,
      currentPageIdx: dev?.currentPageIdx ?? -1,
    };
  });
}

/** Turn pages via the REAL keyboard (ArrowLeft) until the first page is
 * current. Bounded; fails loudly if never reached. Issue #185 round 5: each
 * turn's 150ms sleep is now the observable turn commit (waitForPageSettled —
 * the round-3 settled contract), so the walk advances as fast as turns
 * actually commit and never presses mid-correction. */
async function turnToFirstPage(page: Page): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const state = await devPagination(page);
    if (state.pagesLength > 0 && state.currentPageIdx === 0) return;
    await page.keyboard.press("ArrowLeft");
    await waitForPageSettled(page, state.currentPageIdx - 1);
  }
  const state = await devPagination(page);
  expect(
    state.currentPageIdx,
    `expected to reach the first page (got ${state.currentPageIdx} of ${state.pagesLength})`,
  ).toBe(0);
}

/** Turn pages via the REAL keyboard (ArrowRight — PageTurnControls) until
 * the final page is current. Bounded; fails loudly if never reached. */
async function turnToFinalPage(page: Page): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const state = await devPagination(page);
    if (state.pagesLength > 0 && state.currentPageIdx === state.pagesLength - 1) {
      return;
    }
    await page.keyboard.press("ArrowRight");
    await waitForPageSettled(page, state.currentPageIdx + 1);
  }
  const state = await devPagination(page);
  expect(
    state.currentPageIdx,
    `expected to reach the final page (got ${state.currentPageIdx} of ${state.pagesLength})`,
  ).toBe(state.pagesLength - 1);
}

/**
 * First visible-surface block whose bounding rect is inside the viewport
 * with >= minChars of text — the scrolled-position highlight picker (the
 * toolbar renders position:fixed from the selection rect, so the selection
 * must be on-screen).
 */
async function firstVisibleBlockInViewport(page: Page, minChars = 24): Promise<number> {
  return page.evaluate(
    ({ min }) => {
      const blocks = Array.from(
        document.querySelectorAll<HTMLElement>(
          "[data-block-index]:not(.article-body-measurement [data-block-index])",
        ),
      );
      for (const el of blocks) {
        const rect = el.getBoundingClientRect();
        const text = (el.textContent ?? "").length;
        if (text >= min && rect.top >= 0 && rect.bottom <= window.innerHeight) {
          return Number(el.dataset.blockIndex);
        }
      }
      return -1;
    },
    { min: minChars },
  );
}

/**
 * Expand the book (fresh-mount only — the row starts collapsed after every
 * LibraryView remount) and open a chapter by sub-row title. Returns the
 * chapter id. Uses the scrolling-safe surface wait.
 */
async function openChapterByTitle(page: Page, title: string): Promise<string> {
  await expandBook(page);
  await bookRow(page)
    .locator(".book-chapter-list > li")
    .filter({ hasText: title })
    .locator('a[href^="#/article/"]')
    .click();
  await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c\d+$/, {
    timeout: 10_000,
  });
  await waitForOpenedChapter(page);
  return chapterIdFromUrl(page.url());
}

/** Seed a FINISHED location row (graphemeOffset = total) via raw IndexedDB —
 * the 08-05/12-05 deterministic precedent (a one-screen chapter's window
 * scroll can never carry the saved offset past the 98% threshold). */
async function seedFinishedLocation(page: Page, chapterId: string): Promise<void> {
  const articleRow = await readArticleRow(page, chapterId);
  const total = graphemeClusters(normalizeText(articleRow), articleRow.lang).length;
  expect(total).toBeGreaterThan(0);
  await page.evaluate(
    async ({ chapterId, total }) => {
      const location = {
        schemaVersion: 1,
        articleId: chapterId,
        revision: 1,
        graphemeOffset: total, // 100% — >= 0.98 x total by construction
        savedAt: new Date().toISOString(),
      };
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("location", "readwrite");
          tx.objectStore("location").put(location);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { chapterId, total },
  );
}

test.describe("ING-05 — chapter reading identity (SC#2)", () => {
  test("a chapter annotates + restores location in BOTH modes exactly like an article", async ({
    page,
  }) => {
    // Real scroll depth for a one-screen synthetic chapter (12-05 precedent).
    // 13-06 repair: 360×640, not 360×480 — at 480 the 13-04 metadata spot
    // (~209px) makes the 251px page-1 box unsplittable (the guard's honest
    // scrolling fallback fires; the M-label round-trips below cannot pass).
    // 640 is the D13-13 pinned mobile geometry where the spot + a
    // widow-legal page-1 slice coexist (probe-verified: chapters paginate
    // into 3 guard-healed pages).
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Open chapter 2 (default paginated mode on first run).
    const chapter2Id = await openChapterByTitle(page, "Chapter 2. The Carpet-Bag");
    expect(chapter2Id).toMatch(/-c01$/);

    // Physical substrate identity: the persisted row carries ingestionMeta
    // source "epub-chapter" + the book FK (SC#2's "a chapter IS an article"
    // starts from the row the reader engine actually reads).
    const chapter2Row = await readArticleRow(page, chapter2Id);
    expect(chapter2Row.ingestionMeta?.source).toBe("epub-chapter");
    expect(chapter2Row.ingestionMeta?.bookId).toBeTruthy();

    // D12-08 — the context line pins the exact literal shape (U+00B7).
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 2 of 4");
    // Heading order: the h1 is the chapter title; the context line is a p.
    await expect(
      page.getByRole("heading", { level: 1, name: "Chapter 2. The Carpet-Bag" }),
    ).toBeVisible();

    // SCROLLING identity: M (persisted), scroll to a mid-chapter offset,
    // highlight at the scrolled position through the REAL selection flow.
    await switchMode(page); // → scrolling (the readingMode write is store-observed)
    const saveMarker = await locationSaveMarker(page);
    await page.evaluate(() => window.scrollTo(0, 300));
    await waitForLocationSaved(page, chapter2Id, saveMarker);
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    expect(scrollYBefore, "expected to have scrolled inside chapter 2").toBeGreaterThan(200);

    const blockIndex = await firstVisibleBlockInViewport(page, 24);
    expect(blockIndex, "expected a visible selectable block at the scroll").not.toBe(-1);
    expect(await selectRangeInBlock(page, blockIndex, 0, 24)).toBeTruthy();
    const toolbar = page.locator(".selection-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Slot 1: Default" }).click();
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    const highlightId = await mark.getAttribute("data-highlight-id");
    expect(highlightId).toBeTruthy();
    // The mark is drawn optimistically before saveHighlight resolves; the
    // announce fires only after the write lands. Reloading on the mark alone
    // can interrupt the write (same race as old #315's note save).
    await expect(announcementRegion(page)).toContainText(/Highlight saved/i);

    // Reload #1 — location restores within the persistence.spec tolerances
    // AND the highlight re-renders from Dexie at its offset.
    await page.reload();
    await waitForOpenedChapter(page);
    const scrollYRestored = await restoredScrollY(page);
    expect(scrollYRestored, "expected restored scrollY > 100").toBeGreaterThan(100);
    expect(Math.abs(scrollYRestored - scrollYBefore)).toBeLessThan(600);
    await expect(page.locator(`mark.highlight[data-highlight-id="${highlightId}"]`)).toHaveCount(1);

    // PAGINATED identity: M back — the chapter paginates (page count > 1)
    // and the highlight still renders. The D4-10 scrolling→paginated anchor
    // has BLOCK-level granularity, so the surface may land on the page
    // BEFORE a mid-block split (webkit fragments differently than chromium)
    // — start from page 1 and walk FORWARD through every page so the mark's
    // page is guaranteed current (real ArrowRight keys).
    await switchMode(page); // → paginated
    await waitForPaginatedSurface(page);
    const pagination = await devPagination(page);
    expect(pagination.pagesLength, "expected the chapter to paginate").toBeGreaterThan(1);
    await turnToFirstPage(page);
    const markLocator = page.locator(`mark.highlight[data-highlight-id="${highlightId}"]`);
    for (let i = 0; i < pagination.pagesLength + 3; i++) {
      if ((await markLocator.count()) > 0) break;
      const state = await devPagination(page);
      await page.keyboard.press("ArrowRight");
      await waitForPageSettled(page, state.currentPageIdx + 1);
    }
    await expect(markLocator).toBeVisible();
    // The context line persists across the mode swap.
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 2 of 4");

    // Two-mode reading at chapter granularity: M back to scrolling, then
    // location restore works after ANOTHER reload (same tolerances). The
    // pre-reload 700+1400ms settles are gone: switchMode observes the
    // readingMode write itself, and any location save still pending at the
    // reload is persisted by useScrollSave's pagehide dual-flush — the
    // restoredScrollY wait below then observes the restore that read it.
    await switchMode(page); // → scrolling
    await page.reload();
    await waitForOpenedChapter(page);
    const scrollYRestoredAgain = await restoredScrollY(page);
    expect(scrollYRestoredAgain).toBeGreaterThan(100);
    expect(Math.abs(scrollYRestoredAgain - scrollYBefore)).toBeLessThan(600);
    await expect(page.locator(`mark.highlight[data-highlight-id="${highlightId}"]`)).toHaveCount(1);
  });
});

test.describe("ING-05 — cross-chapter navigation, resume, progress (SC#3)", () => {
  test("Next/Previous chapter links navigate calmly in both modes", async ({ page }) => {
    // Shrunk viewport (the 12-05 precedent): at the default 1280x720 a
    // synthetic chapter fits ONE page (page 1 IS the final page, so the
    // absent-on-non-final assertion would be geometrically impossible);
    // 360x640 paginates each chapter into ~3 pages (13-06 repair: 640,
    // not 480 — at 480 the 13-04 metadata spot makes the page-1 box
    // unsplittable and the guard flips every chapter to the scrolling
    // fallback, so the paginated-mode assertions below could never run).
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // ── Scrolling mode: the Next link sits at the flow end of chapter 1. ──
    const chapter1Id = await openChapterByTitle(page, "Chapter 1. Loomings");
    expect(chapter1Id).toMatch(/-c00$/);
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 1 of 4");
    await switchMode(page); // → scrolling (persisted — store-observed)
    // Scroll to the very end of the chapter flow.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const nextLink = page.locator("a.chapter-next");
    await expect(nextLink).toBeVisible();
    // The lighter title span carries the next chapter's title.
    await expect(nextLink).toContainText("Chapter 2. The Carpet-Bag");
    // Keyboard-focusable + Enter-activatable (native anchor, no shortcut).
    await nextLink.focus();
    const focusedIsNext = await page.evaluate(
      () => document.activeElement?.classList.contains("chapter-next") ?? false,
    );
    expect(focusedIsNext).toBe(true);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, { timeout: 10_000 });
    await waitForOpenedChapter(page);
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 2 of 4");

    // ── Paginated mode: the Next link appears ONLY on the final page. ────
    await switchMode(page); // → paginated (persisted)
    await waitForPaginatedSurface(page);
    // Turn back to the FIRST page regardless of where the D4-10 anchor
    // landed: there the Next link is ABSENT (non-final page) and the
    // Previous link is PRESENT (chapter start reachability) — never
    // permanent chrome.
    await turnToFirstPage(page);
    await expect(page.locator("a.chapter-next")).toHaveCount(0);
    await expect(page.locator("a.chapter-prev")).toHaveCount(1);
    // Turn to the final page via the REAL page-turn key — the Next link
    // mounts on that page only.
    await turnToFinalPage(page);
    const chapter2EndOffset = (await readPagination(page))?.anchorOffset;
    expect(chapter2EndOffset).toBeGreaterThan(0);
    const paginatedNext = page.locator("a.chapter-next");
    await expect(paginatedNext).toBeVisible();
    await expect(paginatedNext).toHaveAttribute("href", /#\/article\/epub-[a-z0-9]+-c02$/);
    await paginatedNext.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c02$/, { timeout: 10_000 });
    await waitForOpenedChapter(page);
    await waitForPaginatedSurface(page);
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 3 of 4");

    // Previous link reachable from chapter start (first page) + returns.
    const paginatedPrev = page.locator("a.chapter-prev");
    await expect(paginatedPrev).toBeVisible();
    await expect(paginatedPrev).toHaveAttribute("href", /#\/article\/epub-[a-z0-9]+-c01$/);
    await paginatedPrev.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, { timeout: 10_000 });
    await expect(
      page.getByRole("heading", { level: 1, name: "Chapter 2. The Carpet-Bag" }),
    ).toBeVisible();
    await waitForOpenedChapter(page);
    // Explicit chapter links resume, unlike ordinary boundary handoffs.
    // Leaving chapter 2 flushed its final-page position, so returning must
    // restore that passage rather than silently reset to the first page.
    await expect
      .poll(async () => (await readPagination(page))?.anchorOffset)
      .toBe(chapter2EndOffset);
    await expect(page.locator(".restoration-marker")).toHaveCount(1);
    // The book context is article-start metadata: verify it on page 1,
    // not on the correctly restored final page where it is absent.
    await turnToFirstPage(page);
    await expect(page.locator("p.book-context")).toHaveText("The Synthetic Book · Chapter 2 of 4");
  });

  test("reopen-resume: the strip resumes the LAST-read chapter (D12-07 re-skim wins)", async ({
    page,
  }) => {
    // 13-06 repair: 360×640 (the D13-13 pinned mobile geometry — see the
    // SC#2 comment above; at 480 the guard's spot-induced fallback wedges
    // the M-label round-trip this cell's scrolling section depends on).
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Read chapter 3 partway in scrolling mode.
    const chapter3Id = await openChapterByTitle(page, "Chapter 3. The Sermon");
    expect(chapter3Id).toMatch(/-c02$/);
    await switchMode(page); // → scrolling (the readingMode write is store-observed)
    const saveMarker = await locationSaveMarker(page);
    await page.evaluate(() => window.scrollTo(0, 260));
    await waitForLocationSaved(page, chapter3Id, saveMarker);
    const scrollYCh3 = await page.evaluate(() => window.scrollY);
    expect(scrollYCh3).toBeGreaterThan(150);
    // Issue #240 — real reading (31 s of Time read; the shallow scroll may
    // save offset 0) puts the book in Continue reading.
    await seedTimeRead(page, chapter3Id, 31);

    // The strip card reads the title + "Chapter 3 of 4" and Resume opens
    // chapter 3 AT the saved offset (the 12-05 resume tolerances).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    const stripRows = page.locator(".continue-reading-row");
    await expect(stripRows).toHaveCount(1);
    const ch3Entry = stripRows.filter({
      hasText: /The Synthetic Book[\s\S]*Chapter 3 of 4/,
    });
    await expect(ch3Entry).toBeVisible();
    await ch3Entry.locator("a").click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c02$/, { timeout: 10_000 });
    await waitForOpenedChapter(page);
    const scrollYResumed = await restoredScrollY(page);
    expect(scrollYResumed).toBeGreaterThan(100);
    expect(Math.abs(scrollYResumed - scrollYCh3)).toBeLessThan(600);

    // Re-skim chapter 1 briefly → the strip now resumes chapter 1 (the
    // LAST savedAt wins, NOT the first-unfinished chapter).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    const chapter1Id = await openChapterByTitle(page, "Chapter 1. Loomings");
    expect(chapter1Id).toMatch(/-c00$/);
    const reskimMarker = await locationSaveMarker(page);
    await page.evaluate(() => window.scrollTo(0, 140));
    await waitForLocationSaved(page, chapter1Id, reskimMarker);

    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(page.locator(".continue-reading-row")).toHaveCount(1);
    const ch1Entry = page
      .locator(".continue-reading-row")
      .filter({ hasText: /The Synthetic Book[\s\S]*Chapter 1 of 4/ });
    await expect(ch1Entry).toBeVisible();
    // The first-unfinished reading (Chapter 3) is NOT what resumes.
    await expect(
      page.locator(".continue-reading-row").filter({
        hasText: /The Synthetic Book[\s\S]*Chapter 3 of 4/,
      }),
    ).toHaveCount(0);
    await ch1Entry.locator("a").click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c00$/, { timeout: 10_000 });
  });

  test("book progress advances with finished chapters; a finished book leaves the strip", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await uploadValidBook(page);
    await reloadLibrary(page);

    // Finish chapter 1 deterministically (graphemeOffset = total — the
    // 08-05/12-05 seeding precedent; window scroll can't reach 98% on a
    // one-screen chapter).
    await expandBook(page);
    const chapterIds = await bookRow(page)
      .locator(".book-chapter-list > li a[href^='#/article/']")
      .evaluateAll((links) =>
        links.map(
          (a) => (a as HTMLAnchorElement).getAttribute("href")?.replace("#/article/", "") ?? "",
        ),
      );
    expect(chapterIds).toHaveLength(4);
    await seedFinishedLocation(page, chapterIds[0]!);

    // Issue #206 — one of four equal-length chapters finished → a quarter
    // of the book's text → the book hairline reads scaleX(0.25).
    await reloadLibrary(page);
    const fill = bookRow(page).locator(".book-card .progress-hairline-fill");
    await expect(fill).toBeVisible();
    await expect(fill).toHaveAttribute("style", expect.stringContaining("scaleX(0.25)"));
    // In-progress → still on the continue strip (resume = chapter 1).
    await expect(
      page
        .locator(".continue-reading-row")
        .filter({ hasText: /The Synthetic Book[\s\S]*Chapter 1 of 4/ }),
    ).toBeVisible();

    // Finish ALL FOUR → the book leaves the continue strip (FINISHED state,
    // the FINISHED_THRESHOLD convention) but stays in the library.
    for (const id of chapterIds.slice(1)) {
      await seedFinishedLocation(page, id);
    }
    // A finished book lives in All (the Unfinished landing at #/ drops it).
    await page.goto(`${BASE}/#/all`);
    await reloadLibrary(page);
    // Finished book: leaves the continue strip (FINISHED_THRESHOLD
    // convention) but stays in the library — the D8-12/D12 algebra swaps
    // the hairline for the quiet "Finished" chip at progress >= 1
    // (issue #67: ONE chip treatment for every row; the filled-circle
    // glyph is superseded). Scoped to the book row's MAIN column (the
    // finished chapter sub-rows nested inside .book-chapter-list carry
    // their own marks).
    await expect(page.locator(".continue-reading-row")).toHaveCount(0);
    await expect(bookRow(page)).toHaveCount(1);
    await expect(
      bookRow(page).locator(".book-card > .library-row-main > .finished-mark"),
    ).toHaveText("Finished");
  });
});

test.describe("ING-05 — refusal no-side-effect gates", () => {
  test("DRM/corrupt/empty/over-cap uploads refuse calmly with zero library side effects", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    // The 11-05 fixtures-baseline pattern: row count BEFORE any refusal.
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);
    // The 11-04 earliest-enforcement proof: zero /api/ingest requests for
    // the over-cap pick (the picker refuses BEFORE any read/POST).
    const ingestRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/ingest")) ingestRequests.push(req.url());
    });

    // 1. DRM (ADEPT marker) → the calm protected copy.
    await uploadEpub(page, "drm-book.epub", drmAdeptBook());
    await expect(
      ingestStatus(page, "This book is protected by DRM and cannot be added."),
    ).toBeVisible({ timeout: 15_000 });

    // 2. Corrupt (not a zip) → the unreadable copy.
    await uploadEpub(page, "broken.epub", corruptNotEpub());
    await expect(ingestStatus(page, "This file could not be read as an EPUB book.")).toBeVisible({
      timeout: 15_000,
    });

    // 3. Empty (no readable chapters) → the no-readable-chapters copy.
    await uploadEpub(page, "empty-book.epub", emptyBook());
    await expect(ingestStatus(page, "No readable chapters were found in this book.")).toBeVisible({
      timeout: 15_000,
    });

    // Every refusal: calm AND side-effect-free at the SURFACE — the URL
    // stays #/ and the row count is unchanged (no book row, no epub-badged
    // top-level rows).
    await expect(page).toHaveURL(/\/#\/$/);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);
    await expect(bookRow(page)).toHaveCount(0);

    // 4. Over-cap .epub — a File whose size exceeds EPUB_MAX_BYTES built
    //    from padded bytes. The picker refuses on file.size BEFORE any
    //    ArrayBuffer read, so the too-large copy appears AND zero NEW
    //    ingest requests were issued (the three server-side refusals above
    //    each legitimately POSTed; the over-cap pick must add none).
    const requestsBeforeOverCap = ingestRequests.length;
    const overCap = new Uint8Array(EPUB_MAX_BYTES + 1024);
    overCap.set([0x50, 0x4b, 0x03, 0x04]); // zip magic prefix — irrelevant, refused on size
    await uploadEpub(page, "huge-book.epub", overCap);
    await expect(ingestStatus(page, "This book is too large to add.")).toBeVisible({
      timeout: 15_000,
    });
    await page.waitForTimeout(500); // settle any in-flight request accounting
    expect(ingestRequests.length, "over-cap pick must never reach /api/ingest").toBe(
      requestsBeforeOverCap,
    );

    // Physical Dexie proof after ALL four refusals. reloadLibrary first —
    // the 10-03 discipline: the wipe can complete AFTER the app's initial
    // Dexie read (deleteDatabase unblocks once that connection closes),
    // leaving Dexie closed until the remounted LibraryView re-queries; a
    // raw indexedDB.open before that recreates a store-less v1 DB and
    // blocks Dexie's v5 upgrade. The visible rows ARE the "Dexie is open +
    // schema declared" signal.
    await reloadLibrary(page);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);
    await expect(bookRow(page)).toHaveCount(0);
    expect(await countRows(page, "articles")).toBe(0);
    expect(await countRows(page, "books")).toBe(0);
  });
});

// ── Plan 20-06 Task 2 — chapter figures from the container (IMG-01/02) ───────
//
// D20-01 + D12-16-retirement realignment note: the D12-16 downgrade pass is
// RETIRED — EPUB chapter figures now extract from the already-open container
// with zero network and either admit as local asset:img refs or refuse
// calmly per-figure (placeholder surface, disclosed). No pre-existing cell
// in this spec pinned the downgrade behavior (the retirement is unit-pinned
// in epub-to-books.spec.ts); the DOC-06 unsupported-content disclosure
// expectation is untouched and stays for GENUINELY unsupported content
// (20-UI-SPEC §Regression Targets — deliberate change #2's scope is the
// EPUB figure path only). Both new cells go through the REAL upload →
// server container-extraction → envelope → saveBook pipeline (no API mock).
test.describe("20-06 — chapter figures (container extraction)", () => {
  test("an admitted chapter figure renders as a semantic figure with a local blob img (D20-01)", async ({
    page,
    browserName,
  }) => {
    // WebKit engine boundary (surfaced 20-05, probe-verified again for this
    // plan 2026-08-31): Playwright's WebKit refuses ALL Blob values at the
    // IndexedDB put ("UnknownError: Error preparing Blob/File data to be
    // stored in object store") while raw Uint8Array/ArrayBuffer values put
    // fine. This cell's saveBook writes the chapter's asset row in the
    // D20-15 `data: Blob` shape, so webkit cannot exercise the save;
    // chromium + firefox prove the full container-extraction → envelope →
    // Dexie → blob-img flow. Real Safari supports IDB Blob storage
    // (Safari 10+) — deferred-items.md records the open Rule-4 option for
    // the 20-07 gate owner.
    test.skip(
      browserName === "webkit",
      "WebKit engine boundary: Playwright's WebKit cannot put Blob values into IndexedDB (UnknownError) — chromium/firefox carry the proof",
    );
    await page.goto(`${BASE}/#/`);
    await uploadEpub(page, "figure-book.epub", renderedFigureBook());
    await awaitBookLanding(page);
    await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });
    await reloadLibrary(page);

    // The book envelope carried the chapter asset: one Dexie assets row
    // attributed to the chapter article (the AddDialog block-walk
    // attribution — model-driven, never envelope-driven).
    await expandBook(page);
    const chapterHref = await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Rendered" })
      .locator('a[href^="#/article/"]')
      .getAttribute("href");
    const chapterId = (chapterHref ?? "").replace("#/article/", "");
    expect(chapterId).toMatch(/-c00$/);
    expect(await countRows(page, "assets")).toBe(1);

    // Open the chapter → the figure renders as a semantic figure element
    // whose img resolves through the per-article AssetProvider (Dexie row →
    // object URL — naturalWidth > 0 proves the local bytes DECODE in the
    // real browser; the stored dims drive the reserved geometry, D20-13).
    // Selector discipline (the 20-04 happy-path precedent): the visible
    // paginated fragment AND the always-mounted hidden measurement body
    // both render inside the provider — assert on the first img, never a
    // strict whole-DOM count.
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Rendered" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c00$/, { timeout: 10_000 });
    await waitForOpenedChapter(page);
    const imgs = page.locator("figure img");
    await expect.poll(async () => await imgs.count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await expect(imgs.first()).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(
        async () => await imgs.first().evaluate((el) => (el as HTMLImageElement).naturalWidth),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect(imgs.first()).toHaveAttribute("width", "8");
    await expect(imgs.first()).toHaveAttribute("height", "6");
    // The caption survives byte-identically (D19-01 — never touched by the
    // src/dims rewrite).
    await expect(page.locator("figure figcaption").first()).toHaveText(
      "The rendered figure caption.",
    );
  });

  test("a refused chapter figure renders the calm placeholder with the caption surviving (D20-09/D20-14)", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    // refusedFigureBook: the chapter's single figure is an animated GIF —
    // sniffed "animated" inside the container (nothing in the calm reader
    // moves on its own), refused per-figure with disclosure.
    await uploadEpub(page, "refused-figure-book.epub", refusedFigureBook());
    await awaitBookLanding(page);
    await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });
    await reloadLibrary(page);

    await expandBook(page);
    await bookRow(page)
      .locator(".book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Refused" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c00$/, { timeout: 10_000 });
    await waitForOpenedChapter(page);

    // ONE calm surface (D20-14): the refused figure emits the placeholder —
    // NEVER an <img> anywhere in the DOM (a refused figure has no code path
    // to a network fetch, and no asset row exists to resolve; the hidden
    // measurement body renders the same placeholder).
    await expect
      .poll(async () => await page.locator("figure").count(), { timeout: 10_000 })
      .toBeGreaterThan(0);
    await expect(page.locator("figure img")).toHaveCount(0);
    const placeholder = page.locator("figure .figure-placeholder");
    await expect
      .poll(async () => await placeholder.count(), { timeout: 10_000 })
      .toBeGreaterThan(0);
    await expect(placeholder.first()).toContainText("An animated illustration the reader refuses.");
    // The caption survives verbatim inside the reserved box.
    await expect(page.locator("figure figcaption").first()).toHaveText(
      "The refused figure caption survives.",
    );
    // The refusal is DISCLOSED, never silent (D12-11 mirror): the chapter
    // article carries the extractionWarnings count.
    const articleRow = await readArticleRow(page, chapterIdFromUrl(page.url()));
    expect(articleRow.ingestionMeta?.extractionWarnings).toEqual(["1 image could not be included"]);
    // And zero asset rows ride the refused book's save.
    expect(await countRows(page, "assets")).toBe(0);
  });
});
