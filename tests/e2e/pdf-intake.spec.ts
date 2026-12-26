// tests/e2e/pdf-intake.spec.ts
// Plan 11-05 — ING-04 browser-level proof. Task 1: SC#1 upload→read happy
// path + the SC#2/SC#3/corrupt refusals + the D7-07 dedupe flow. Task 2: the
// SC#1 "identically to other articles" second half — a highlight created
// through the real selection flow survives reload, and the reading position
// restores after reload. Every flow drives input#ingest-file via
// setInputFiles + the Add file button through the REAL pipeline: picker →
// extension-aware client cap → chunked base64 → POST /api/ingest (Vite Node
// dev middleware — the 07-06 RUNTIME_GUARDRAIL runtime) → server/ingest.ts
// fourth Stage-1 branch → pdfToBlocks (unpdf) → ArticleSchema.parse →
// probeRoundTripAnchor → deriveConfidence → stamp → Dexie save →
// ArticleView open. No test bypasses the UI — every flow drives
// input#ingest-file via setInputFiles + the Add file button (the plan's
// no-direct-API-POST acceptance criterion).
//
// Harness (cloned from tests/e2e/library/markdown-upload.spec.ts, which
// cloned happy-path.spec.ts — the 11-PATTERNS "clone again" instruction):
//   - BASE URL:    http://localhost:5173 (Vite dev server; the
//                  /api/ingest middleware serves the full /server pipeline)
//   - beforeEach:  image-stub route + IndexedDB wipe via
//                  indexedDB.deleteDatabase (first-run state) — reused from
//                  annotations/_fixtures.ts wipeDatabase (the identical
//                  pattern; reuse-don't-fork)
//   - fixtures:    the committed synthetic PDF corpus at tests/fixtures/pdf/
//                  (11-01) loaded with node:fs readFileSync — five shapes:
//                  single-column, two-column, scanned, outline, corrupt
//
// Plan 11-03/11-04 contracts exercised:
//   - id = pdf-<shortHash(b64)> — identical bytes → identical id → the
//     D7-07 dedupe-refuse mirrors D8-18's md-<hash> precedent.
//   - D11-07 title chain: the synthetic fixtures carry NO /Info /Title (the
//     generator's trailer has only /Size /Root), so the chain falls through
//     saneInfoTitle → stripPdfExtension(filename) → "calm-report" for
//     "calm-report.pdf". D11-09 consume does NOT fire (the page-1 heading
//     "A Study of Calm Reading" ≠ "calm-report"), so the heading stays in
//     the body — proving both channels in one flow.
//   - mapReasonToCopy calm strings (byte-pinned in pdf-copy.test.ts) are
//     asserted here at the live .status surface with their distinguishing
//     substrings: "looks like scanned images" / "couldn't be opened" /
//     "Already in your library."
//
// Threat register (11-05-PLAN <threat_model>):
//   - T-11-03 (Tampering, silently reordered multi-column text) → since ADR
//     0016 the two-column fixture is ADMITTED with its reading order rebuilt
//     from the page geometry: each column is read down before the next, so
//     column text is never interleaved.
//   - T-11-04 (Info disclosure, refusal copy leakage) → assertions match
//     the exact calm substrings; no enum/jargon appears.
//   - T-11-13 (Repudiation, refusal with silent side effects) → EVERY
//     refusal asserts BOTH the copy AND the no-side-effect state (URL stays
//     #/ and no PDF-badged library row appears). The library composites the
//     6 bundled fixtures with Dexie rows (LibrarySource.ts), so "nothing
//     entered" is asserted as: total rows === libraryFixtures.length AND zero rows
//     carrying a "PDF" source badge — the markdown-upload dedupe shape
//     (libraryFixtures.length + 1 after a successful save) generalized to refusals.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import {
  BASE,
  wipeDatabase,
  selectRangeInBlock,
  findFirstBlockWithText,
  switchMode,
  announcementRegion,
  totalPages,
  turnToPage,
  waitForReadingSurface,
} from "./annotations/_fixtures";
// Issue #185 round 5 — the location-lifecycle readiness helpers (one home:
// tests/e2e/location-readiness.ts, shared with epub-intake).
import { locationSaveMarker, waitForLocationSaved, restoredScrollY } from "./location-readiness";
// Plan 16-03 — the shared dialog-opening helper (the forms live behind the
// header Add button's modal since the add-section dissolution).
import {
  openAddDialog,
  pickSource,
  awaitAutoOpened,
  skipContentsReview,
} from "./library/add-dialog";
import { LIBRARY_HEADING } from "./_library";

/** Load a committed synthetic PDF fixture's bytes (11-01 corpus). */
function pdfFixture(name: string): Buffer {
  return readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "pdf", name),
  );
}

const SINGLE_COLUMN_PDF = pdfFixture("synthetic-single-column.pdf");
const TWO_COLUMN_PDF = pdfFixture("synthetic-two-column.pdf");
const SCANNED_PDF = pdfFixture("synthetic-scanned.pdf");
const CORRUPT_PDF = pdfFixture("synthetic-corrupt.pdf");
const OUTLINE_PDF = pdfFixture("synthetic-outline.pdf");

/** Baseline library row count after the wipe: the fresh-library starter
 * corpus (src/fixtures `libraryFixtures`), NOT the URL-only
 * regression corpus — the b13eba5 split made the old FIXTURES.length
 * baseline stale (issue #81 rot). */
const BASELINE_ROWS = (await import("../../src/fixtures")).libraryFixtures.length;

/** Library rows whose source badge reads "PDF" (badgeLabel("pdf")). */
function pdfLibraryRows(page: Page): import("@playwright/test").Locator {
  return page.locator(".library-list > li").filter({
    has: page.locator(".source-badge", { hasText: "PDF" }),
  });
}

/** The calm-refusal status line inside the Add dialog's live region. */
function ingestStatus(page: Page, text: string): import("@playwright/test").Locator {
  return page.locator("dialog.add-dialog .status").filter({ hasText: text });
}

/** Open the Add dialog on the file source, attach a PDF to the picker, and
 * submit via the Add file button (every drive goes through the real header
 * button — ADD-01). */
async function uploadPdf(
  page: Page,
  name: string,
  bytes: Buffer,
  { skipReview = true }: { skipReview?: boolean } = {},
): Promise<void> {
  await openAddDialog(page);
  await pickSource(page, "file");
  await page.locator("input#ingest-file").setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: bytes,
  });
  // These flows add the PDF as one article. An outlined PDF suggests Book
  // once its outline is read, which can land before or after the click
  // (it did in WebKit CI). Only a reader's own choice holds against a late
  // suggestion, and checking Article while it is still the default changes
  // nothing, so it records no choice: the suggestion then switched the add
  // to Book. Choosing Book, then Article, is an explicit choice either way.
  await page.getByRole("radio", { name: "Book", exact: true }).check();
  await page.getByRole("radio", { name: "Article", exact: true }).check();
  await page.getByRole("button", { name: /add file/i }).click();
  // Issue #208 — a PDF with uncertain headings opens Contents review first;
  // these flows are about the article itself, so they add it as read.
  if (skipReview) await skipContentsReview(page);
}

/** Upload the single-column fixture and wait for the article to settle. */
async function uploadAndOpen(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await uploadPdf(page, "calm-report.pdf", SINGLE_COLUMN_PDF);
  // Issue #112 — "Open article" on the result screen navigates.
  await awaitAutoOpened(page, /#\/article\/pdf-/);
  await waitForOpenedArticle(page);
}

/**
 * Wait for the uploaded article's reading surface to be interaction-ready —
 * the openArticle() waits from annotations/_fixtures.ts minus the goto
 * (upload navigation already landed on #/article/pdf-<id>): a visible
 * selectable block mounted, the pagination engine committed (the DEV
 * __lemPagination hook), then the mode-aware observable settle. Issue #185
 * round 5: the shared 600ms font/commit guess is now waitForReadingSurface
 * (fonts + live surface + the paginated overflow-settled flag).
 */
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

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
  // The wipe deletes the database under the running app, and every test's
  // first navigation (#/) is a same-document hash change — so without this
  // the app would go on with the Dexie connection the delete force-closed.
  // On WebKit the upload's save through that connection intermittently
  // fails ("Something went wrong. Try again." with the dialog left open — the
  // webkit deleteDatabase race other specs dodge with clear-rows). Leaving
  // the document makes each test's first goto a fresh load on a fresh DB.
  await page.goto("about:blank");
});

test.describe("ING-04 — PDF upload intake (SC#1–SC#3 + D7-07)", () => {
  test("SC#1 happy path: text-heavy PDF → pdf-<id> article that opens + paginates like any other", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // The submitting state announces "Reading file…" while the binary read +
    // base64 + POST + server-side parse run (markdown-upload L168-171 shape).
    // Issue #281 — this small PDF can finish before the check first looks, so
    // the request is held open until the announcement has been seen.
    let release!: () => void;
    const seen = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/ingest", async (route) => {
      await seen;
      await route.continue();
    });
    await uploadPdf(page, "calm-report.pdf", SINGLE_COLUMN_PDF, { skipReview: false });
    await expect(ingestStatus(page, "Reading file…")).toBeVisible();
    release();
    // Issue #208 — this PDF has no outline, so Contents review opens; "Add
    // now" saves the article exactly as read.
    await skipContentsReview(page);

    // Issue #112 — "Open article" on the result screen navigates (the
    // pdf- prefix asserts the content-hash id shape).
    await awaitAutoOpened(page, /#\/article\/pdf-/);

    // D11-07 filename channel: no /Info title in the fixture, so the
    // provenance h1 renders stripPdfExtension("calm-report.pdf"). PDF body
    // headings start at h2 (one-h1-per-page), so the level-1 heading is the
    // provenance title alone.
    await expect(page.getByRole("heading", { level: 1, name: "calm-report" })).toBeVisible({
      timeout: 10_000,
    });

    // The page-1 large text ("A Study of Calm Reading") did NOT match the
    // filename title, so D11-09 consume left it as the body's first heading
    // (font-size fallback → h2). Structure survived extraction.
    await expect(
      page.getByRole("heading", { name: "A Study of Calm Reading", exact: true }),
    ).toBeVisible();

    // Fixture body text is visibly rendered on the standard reading surface
    // (page-1 first paragraph, verbatim from the generator's constants).
    // 13-10 gate-run repair: scope to the VISIBLE surface — the always-
    // mounted hidden measurement clone (Plan 04-08) carries the same
    // paragraph and trips strict mode on a bare getByText once pagination
    // commits (the visibleBlocks selector discipline used right below).
    await expect(
      page
        .locator("[data-block-index]:not(.article-body-measurement [data-block-index])")
        .filter({ hasText: "Long-form reading asks for steady attention" }),
    ).toBeVisible();

    // The article paginates through the standard machinery: [data-block-
    // index] elements exist on the VISIBLE surface (excluding the always-
    // mounted hidden measurement body — the _fixtures.ts selector shape).
    const visibleBlocks = page.locator(
      "[data-block-index]:not(.article-body-measurement [data-block-index])",
    );
    expect(await visibleBlocks.count()).toBeGreaterThan(0);

    // Navigate back to #/ — the library row carries the quiet "PDF" badge
    // (SourceBadge badgeLabel("pdf") — markdown-upload L205-208 shape).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(pdfLibraryRows(page)).toHaveCount(1);
  });

  test("the outline sentence arriving mid-press does not cost the reader the click (issue #281)", async ({
    page,
  }) => {
    // Hold the dialog's own outline read (the first file read) so it finishes
    // while the pointer is down on Add file.
    await page.addInitScript(() => {
      const read = File.prototype.arrayBuffer;
      let held = false;
      File.prototype.arrayBuffer = function (this: File) {
        if (held) return read.call(this);
        held = true;
        return new Promise<ArrayBuffer>((resolve) => {
          (window as unknown as { __finishOutlineRead: () => void }).__finishOutlineRead = () =>
            resolve(read.call(this));
        });
      };
    });
    await page.goto(`${BASE}/#/`);
    await openAddDialog(page);
    await pickSource(page, "file");
    await page.locator("input#ingest-file").setInputFiles({
      name: "calm-report.pdf",
      mimeType: "application/pdf",
      buffer: SINGLE_COLUMN_PDF,
    });
    const add = page.getByRole("button", { name: /add file/i });
    await add.hover();
    const pressedAt = await add.boundingBox();
    await page.mouse.down();
    // The outline read and its parse both finish under the press.
    await page.evaluate(async () => {
      (window as unknown as { __finishOutlineRead: () => void }).__finishOutlineRead();
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });
    expect(await add.boundingBox(), "Add file stays under the pointer").toEqual(pressedAt);
    await page.mouse.up();
    await expect(page.getByRole("heading", { name: "Review contents" })).toBeVisible();
  });

  test("outline admission (11-07): sparse outline PDF → h2 section headings from bookmarks + one PDF row", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // Same D11-09 filename discipline as the ingest regression: the
    // synthetic fixtures carry no /Info title, so the title chain lands on
    // stripPdfExtension("outline-notes.pdf") = "outline-notes" — and
    // "outline notes" fuzzy-matches NEITHER section heading in either
    // containment direction, so BOTH h2 headings reaching the DOM is part
    // of the proof (a filename like "outlined-doc" would consume the first
    // heading via consumeDuplicatedTitle).
    await uploadPdf(page, "outline-notes.pdf", OUTLINE_PDF);

    // Issue #112 — "Open article" on the result screen navigates (the
    // UAT Test 2 flow this gap closure pins — previously refused
    // "Couldn't reliably read this page").
    await awaitAutoOpened(page, /#\/article\/pdf-/);
    await waitForOpenedArticle(page);

    // D11-07 filename title chain — no Info title on the fixture, so the
    // level-1 heading is the filename-derived provenance title alone.
    await expect(page.getByRole("heading", { level: 1, name: "outline-notes" })).toBeVisible();

    // UAT Test 2 expectation — the outline bookmarks reach the real reading
    // surface as structured h2 section headings, not one undifferentiated
    // text blob. Plan 13-06 repair: under the Option A page-1 budget
    // (viewport − the metadata spot's reserve) the fixture's 5-block body no
    // longer fits page 1 whole — WALK PAGES until the SECOND section
    // heading is on the visible fragment (the D13-09 walk-pages precedent;
    // only the current page fragment is mounted in paginated mode). The
    // first section heading asserts on page 1 as before.
    await expect(
      page.getByRole("heading", { name: "Outlined Document", exact: true }),
    ).toBeVisible();
    const total = await totalPages(page);
    let secondSectionFound = false;
    for (let target = 0; target < total; target++) {
      await turnToPage(page, target);
      // exact: the visually hidden page-start heading names the section too
      // ("Page 2 begins — Second Section") once it opens the page.
      const heading = page.getByRole("heading", { name: "Second Section", exact: true });
      if ((await heading.count()) > 0) {
        await expect(heading).toBeVisible();
        secondSectionFound = true;
        break;
      }
    }
    expect(secondSectionFound, "Second Section heading must render on some page").toBe(true);

    // One admitted PDF-badged library row (the SC#1 badge shape).
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(pdfLibraryRows(page)).toHaveCount(1);
  });

  test("SC#2 scanned refusal: zero-text PDF refuses calmly; nothing enters the library", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await uploadPdf(page, "scanned-document.pdf", SCANNED_PDF);

    // The typed pdf-scanned reason surfaces its calm copy in the live
    // region (exact substring — the pdf-copy.test.ts byte-pinned string).
    await expect(ingestStatus(page, "looks like scanned images")).toBeVisible({
      timeout: 15_000,
    });

    // No side effects (T-11-13): no navigation away from #/, and no PDF
    // row entered the library (total stays at the bundled baseline).
    await expect(page).toHaveURL(/\/#\/$/);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);
    await expect(pdfLibraryRows(page)).toHaveCount(0);
  });

  test("SC#3 columns (ADR 0016): a two-column PDF is admitted with each column read in order", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await uploadPdf(page, "journal-spread.pdf", TWO_COLUMN_PDF);
    await awaitAutoOpened(page, /#\/article\/pdf-/);
    await waitForOpenedArticle(page);

    // The hard line (T-11-03): the reader never sees interleaved column
    // text. The left column's second paragraph comes before the right
    // column's first one. Read from the always-mounted measurement body,
    // which holds every block in document order whatever page is showing.
    const texts = await page
      .locator(".article-body-measurement [data-block-index]")
      .allTextContents();
    const leftSecond = texts.findIndex((t) => t.startsWith("Magazines and journals"));
    const rightFirst = texts.findIndex((t) => t.startsWith("Screens inherited the convention"));
    expect(leftSecond).toBeGreaterThanOrEqual(0);
    expect(rightFirst).toBeGreaterThan(leftSecond);
    // Every page was confident: no reading-order note.
    await expect(page.locator(".reading-order-note")).toHaveCount(0);
  });

  test("corrupt refusal: non-PDF bytes refuse with the unreadable copy", async ({ page }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    await uploadPdf(page, "broken.pdf", CORRUPT_PDF);

    // The typed pdf-unreadable reason (unpdf throws on the marker bytes).
    await expect(ingestStatus(page, "couldn't be opened")).toBeVisible({
      timeout: 15_000,
    });

    // Same no-side-effect contract as the honest refusals above.
    await expect(page).toHaveURL(/\/#\/$/);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS);
    await expect(pdfLibraryRows(page)).toHaveCount(0);
  });

  test("D7-07 dedupe: re-uploading identical PDF bytes refuses with Already in your library", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

    // First upload — succeeds; "Open article" navigates to #/article/pdf-<id>
    // (issue #112 result screen).
    await uploadPdf(page, "calm-report.pdf", SINGLE_COLUMN_PDF);
    await awaitAutoOpened(page, /#\/article\/pdf-/);

    // Navigate back to #/ and capture the row count (auto-retrying count —
    // the LibraryView load effect resolves async after mount; markdown-
    // upload L239-243 shape). Baseline + the one saved PDF article.
    await page.evaluate(() => {
      window.location.hash = "#/";
    });
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);

    // Second upload — IDENTICAL buffer (content-hash id collides; the
    // dedupe-refuse check runs BEFORE save — no overwrite, no orphans).
    await uploadPdf(page, "calm-report.pdf", SINGLE_COLUMN_PDF);

    // The .status region announces the dedupe-refuse copy (D7-04 calm
    // voice; the exact markdown-upload dedupe assertion shape).
    await expect(ingestStatus(page, "Already in your library.")).toBeVisible({
      timeout: 15_000,
    });

    // No navigation away from #/ and the row count is unchanged.
    await expect(page).toHaveURL(/\/#\/$/);
    await expect(page.locator(".library-list > li")).toHaveCount(BASELINE_ROWS + 1);
  });
});

// ── Task 2 — the "identically to other articles" proof (SC#1 second half) ──
//
// The PDF article must annotate and restore location through the IDENTICAL
// ArticleView / PaginatedSurface / Dexie machinery as every other article —
// the load-bearing Phase 7/8 invariant ("ingested = fixture to the reading
// engine"). Both tests reuse the annotations/_fixtures.ts helpers wholesale
// (the capture spec's selection→toolbar→highlight flow + the persistence
// spec's restore assertion shape) at ONE representative typography/viewport
// (default settings, default Playwright viewport — the core-reading-flow
// OQ2 economy precedent); the cross-engine matrix is the engine axis.
test.describe("ING-04 — annotate + location-restore identity (SC#1)", () => {
  test("highlight created via the real selection flow survives a full reload", async ({ page }) => {
    await uploadAndOpen(page);

    // Select a known range in the first text-rich block on the visible page
    // fragment (the capture-highlight.spec.ts flow — a synthetic DOM Range
    // through the 1:1 [data-block-index] mapping; NEVER Selection.toString()).
    const blockIndex = await findFirstBlockWithText(page, 24);
    expect(blockIndex, "pdf article must have a selectable block").not.toBe(-1);
    const ok = await selectRangeInBlock(page, blockIndex, 0, 24);
    expect(ok, `selection must be set on block ${blockIndex}`).toBeTruthy();

    // The floating toolbar appears; the bare Highlight action creates the
    // record through the same Dexie path every other article uses.
    const toolbar = page.locator(".selection-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Slot 1: Default" }).click();

    // The inline mark renders + the announce fires (STATE-03 via the shared
    // persistence path — not a PDF-specific branch).
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("data-highlight-id", /.+/);
    await expect(announcementRegion(page)).toContainText(/Highlight saved/i);
    const highlightId = await mark.getAttribute("data-highlight-id");
    expect(highlightId).toBeTruthy();

    // Full reload — the mark MUST re-render from Dexie at the same passage
    // (the persist-reload.spec.ts assertion shape). Issue #185 round 5: the
    // guessed 800ms settle is gone — toHaveCount retries itself.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(`mark.highlight[data-highlight-id="${highlightId}"]`)).toHaveCount(1);
  });

  test("reading position restores after reload (scrolling-mode save/restore)", async ({ page }) => {
    await uploadAndOpen(page);

    // Switch to scrolling mode via the real M-shortcut toggle (the
    // annotations switchMode helper). The toggle PERSISTS readingMode
    // (STATE-02), so the reload below hydrates scrolling mode and the
    // window-level save/restore path is the one persistence.spec.ts proves
    // for every other article (its L62-65 comment documents paginated
    // page-index restore as the deferred option (b) — the plan's sanctioned
    // "or scroll substantially in scrolling mode" alternative).
    await switchMode(page);

    // Scroll substantially into the article. Issue #185 round 5: switchMode
    // itself observes the readingMode write in Dexie (the old 700ms debounce
    // sleep is gone), and the location save is observed by polling the row's
    // savedAt past a pre-scroll marker (the old 100+1400ms sleeps raced the
    // debounce on a starved runner) — persistence.spec.ts STATE-01 shape.
    const pdfIdMatch = page.url().match(/#\/article\/(.+)$/);
    expect(pdfIdMatch, `expected a pdf article URL, got ${page.url()}`).toBeTruthy();
    const pdfId = pdfIdMatch![1]!;
    const saveMarker = await locationSaveMarker(page);
    await page.evaluate(() => window.scrollTo(0, 500));
    await waitForLocationSaved(page, pdfId, saveMarker);
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    expect(scrollYBefore, "expected to have scrolled down inside the pdf article").toBeGreaterThan(
      200,
    );

    // Reload — the saved location MUST restore near the same passage
    // (block-level restore tolerance, never top-of-article for a mid-
    // article save; persistence.spec.ts tolerances mirrored verbatim). The
    // restore IS the wait (restoredScrollY — was a guessed 1000ms settle).
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const scrollYAfter = await restoredScrollY(page);
    expect(scrollYAfter, `expected restored scrollY > 100, got ${scrollYAfter}`).toBeGreaterThan(
      100,
    );
    expect(
      Math.abs(scrollYAfter - scrollYBefore),
      `expected |delta| within 600px, got ${Math.abs(scrollYAfter - scrollYBefore)}`,
    ).toBeLessThan(600);
  });
});
