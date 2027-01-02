// tests/e2e/a11y.spec.ts
// axe-core harness across the fixture-list route and every article view,
// under the WCAG 2.2 AA ruleset, across the three browser engines declared in
// playwright.config.ts (Chromium, Firefox, WebKit). Asserts zero serious or
// critical violations, and explicitly guards Pitfall 10 (heading-order and
// list-semantics regressions) which are the high-risk a11y failures for a
// semantic renderer.
//
// axe reports only automatable issues — these tests do NOT replace the manual
// keyboard and screen-reader passes documented in VALIDATION.md Manual-Only
// Verifications (performed before each manual verification round).
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { bundledFixtures } from "../../src/fixtures";
import { openArticle, wipeDatabase, waitForReadingSurface } from "./annotations/_fixtures";
// Issue #185 round 6 — the observable page-commit wait for the chapter
// page-turn walks below (the same pagination/_harness seam the pagination
// family uses; replaces the guessed 150ms per-turn sleeps).
import {
  waitForPageSettled,
  waitForPaginationSettled,
  markPaginationEpoch,
  waitForRepagination,
} from "./pagination/_harness";
// Issue #254 — the shared keyboard-walk helper: every walk's start is
// proven visible + actually focused BEFORE keys are sent (the Plan 13-10
// silent-focus incident happened exactly where this guard now stands).
import { tabWalkFrom } from "./_keyboard";
import { readAloudEntry } from "./readaloud/_harness";
import {
  confidentHighlightOn,
  highlightRow,
  makeArticle,
  seedRows,
} from "./portability/_portability";
// Plan 12-06 Task 3 — the book/chapter surfaces (ING-05): the synthetic
// EPUB corpus builder (the generator IS the fixture source; 12-01
// discipline).
import { validBookEpub3 } from "../unit/server/epub-fixtures";
// Plan 16-03 — the shared dialog-opening helper (ADD-01: the intake forms
// live behind the header Add button's modal; the axe scan below targets
// the OPEN dialog surface).
import {
  openAddDialog,
  pickSource,
  setOpenAfterAdding,
  awaitQuietClosed,
} from "./library/add-dialog";
// Issue #113 — the shared BOOK-envelope mock (the schema-valid ok-variant
// the client re-validates at the network boundary).
import { bookEnvelope, mockEpubIngest } from "./library/book-envelope";
// The D-05 substrate — the SAME normalizeText + graphemeClusters the
// in-browser derivations use (the 08-05/12-05 deterministic-seed
// precedent: compute the location offset in Node, never in-page).
import { normalizeText, graphemeClusters } from "../../src/content/normalizeText";
import type { CanonicalArticle } from "../../src/content/types";
// Issue #90 — the read-aloud transport scans below use the shared
// controllable-fake speechSynthesis harness to drive a REAL session, and
// assert the bar's LIVE labels (one rename site).
import { installFakeSpeech } from "./readaloud/_speech";
import { FOLLOW_LABELS } from "../../src/reader/ReadAloudBar";
import { BASE } from "./_base";
import { gotoThenReload } from "./_navigation";
import { showBooksAsRows } from "./library/booksAsRows";
import { LIBRARY_HEADING, openRowMenu } from "./_library";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] as const;
// Pure-string SVG stub (see open-every-fixture.spec.ts for rationale).
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

type AxeViolation = { id: string; impact?: string | null | undefined };
type AxeResultLike = { violations: AxeViolation[] };

function seriousViolations(results: AxeResultLike) {
  return results.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
}

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
});

test("fixture list: zero serious/critical WCAG 2.2 AA violations", async ({ page }) => {
  await page.goto(`${BASE}/`);
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);

  // Plan 16-03 — the intake forms left the page surface (ADD-01); the
  // ingest-form axe scan now targets the OPEN Add dialog. With the modal
  // shown via showModal, the rest of the document is inert — scanning the
  // dialog region proves the picker + inputs surface is axe-clean where
  // the reader actually interacts with it.
  await openAddDialog(page);
  await expect(page.getByRole("radio", { name: "Web address" })).toBeVisible();
  const dialogResults = await new AxeBuilder({ page })
    .withTags([...WCAG_TAGS])
    .include("dialog.add-dialog")
    .analyze();
  const dialogSerious = seriousViolations(dialogResults);
  const dialogIds = dialogSerious.map((v) => v.id);
  expect(dialogIds, JSON.stringify(dialogSerious, null, 2)).not.toContain("heading-order");
  expect(dialogIds).not.toContain("list");
  expect(dialogSerious).toEqual([]);
});

// Issue #84 review follow-up — the two NEW dialog states get the SAME axe
// bar as the URL state above: the Highlights header Add icon's destination
// surface, and the transcript-swap state (hidden picker + swapped flow +
// top status card + the flipped shared submit).
test("a11y #84: the Highlights destination with the header Add icon is axe-clean", async ({
  page,
}) => {
  await wipeDatabase(page);
  await page.goto(`${BASE}/#/notebook`);
  await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
  const trigger = page.locator("button.add-trigger");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(seriousViolations(results), JSON.stringify(seriousViolations(results), null, 2)).toEqual(
    [],
  );
});

// Issue #161 — the about pages (privacy, terms, support) get the SAME axe
// bar: static semantic documents, one h1 each.
test("a11y #161: the about pages are axe-clean", async ({ page }) => {
  for (const [hash, title] of [
    ["#/privacy", "Privacy policy"],
    ["#/terms", "Terms of use"],
    ["#/support", "Support"],
  ] as const) {
    await page.goto(`${BASE}/${hash}`);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    expect(seriousViolations(results), JSON.stringify(seriousViolations(results), null, 2)).toEqual(
      [],
    );
  }
});

// Issue #121 — the Discover destination gets the SAME axe bar, in BOTH of
// its states: the no-content state (empty library) and the subscription
// surface (list rows + bounded previews + remove controls), the latter
// reached through the real subscribe flow against a browser-level canned
// feed envelope (no real feed host is contacted).
test("a11y #121: the Discover destination is axe-clean (empty state and subscription surface)", async ({
  page,
}) => {
  await wipeDatabase(page);
  // Empty state.
  await page.goto(`${BASE}/#/feed`);
  await expect(page.getByRole("heading", { level: 1, name: "Feed" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No subscriptions yet." })).toBeVisible();
  const emptyResults = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(
    seriousViolations(emptyResults),
    JSON.stringify(seriousViolations(emptyResults), null, 2),
  ).toEqual([]);

  // The subscription surface: subscribe via a canned feed envelope.
  await page.route("**/api/ingest", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        feed: {
          url: "https://journal.example.com/feed.xml",
          title: "The Calm Reader Journal",
          description: "Essays on quiet interfaces",
          items: [
            {
              title: "On stable reading positions",
              link: "https://journal.example.com/stable-positions",
              datePublished: "2026-09-20T15:00:00.000Z",
              excerpt: "Why the page should not move under the reader's eye.",
            },
          ],
        },
      }),
    }),
  );
  await page
    .getByRole("textbox", { name: "Subscribe to a feed" })
    .fill("https://journal.example.com/feed.xml");
  await page.getByRole("button", { name: "Subscribe" }).click();
  // Issue #123 anatomy: the ONE unified timeline announces through the
  // level-2 "Latest articles" region heading; the feed's own name is a
  // level-3 heading inside "Your feeds" (the feed controls section).
  await expect(page.getByRole("heading", { level: 2, name: "Latest articles" })).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 3, name: "The Calm Reader Journal" }),
  ).toBeVisible();
  const listResults = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(
    seriousViolations(listResults),
    JSON.stringify(seriousViolations(listResults), null, 2),
  ).toEqual([]);
});

// Issue #242 / #246 — lists get the SAME axe bar, in ALL of their states:
// the OPEN Add to list dialog (first-list state), the library with the
// lists strip, the empty and populated in-place list view, the OPEN add
// readings dialog, and the OPEN rename dialog — the same WCAG 2.2 AA
// serious-violations gate every other destination carries.
test("a11y #246: lists are axe-clean (Add to list, strip, in-place list view, dialogs)", async ({
  page,
}) => {
  await wipeDatabase(page);
  await gotoThenReload(page, `${BASE}/#/`);
  const scan = async () => {
    const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    expect(seriousViolations(results), JSON.stringify(seriousViolations(results), null, 2)).toEqual(
      [],
    );
  };
  // No list yet: no strip. Add to list from the starter row's ⋯ menu.
  await page
    .getByRole("button", { name: "More actions for Getting started with Keepbook" })
    .click();
  await page.getByRole("button", { name: /^Add to list…/ }).click();
  const addToList = page.getByRole("dialog", { name: "Add to list" });
  await expect(addToList.getByLabel("Name your first list")).toBeFocused();
  await scan();
  await addToList.getByLabel("Name your first list").fill("Morning queue");
  await addToList.getByRole("button", { name: "Create and add" }).click();
  await expect(addToList.getByRole("checkbox", { name: "Morning queue" })).toBeChecked();
  await scan();
  await addToList.getByRole("button", { name: "Done" }).click();

  // The library with the strip.
  const strip = page.getByRole("navigation", { name: "Lists" });
  await expect(strip).toBeVisible();
  await scan();

  // The populated in-place list view.
  await strip.getByRole("link", { name: /^Morning queue/ }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Readings in order" })).toBeVisible();
  await scan();

  // The OPEN add readings dialog.
  await page.getByRole("button", { name: "Add readings" }).click();
  const dialog = page.getByRole("dialog", { name: "Add readings" });
  await expect(dialog).toBeVisible();
  await scan();
  await dialog.getByRole("button", { name: "Done" }).click();

  // The OPEN rename dialog.
  await page.getByRole("button", { name: "Rename list" }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename list" });
  await expect(renameDialog).toBeVisible();
  await scan();
  await renameDialog.getByRole("button", { name: "Cancel" }).click();

  // An empty list in place (made from the strip's New list).
  await strip.getByRole("button", { name: "New list" }).click();
  await page.getByRole("dialog", { name: "New list" }).getByLabel("Name").fill("Evening queue");
  await page
    .getByRole("dialog", { name: "New list" })
    .getByRole("button", { name: "Create" })
    .click();
  await expect(
    page.getByRole("heading", { level: 3, name: "No readings in this list yet." }),
  ).toBeVisible();
  await scan();
});

test("a11y #84: the Add dialog transcript-swap state is axe-clean", async ({ page }) => {
  // The same route seam as youtube-transcript.spec.ts N5: the bot-check
  // refusal for a real YouTube URL is what mounts the swapped flow.
  await page.route("**/api/ingest", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, reason: "youtube-bot-check" }),
    });
  });
  await page.goto(`${BASE}/#/`);
  await openAddDialog(page);
  await page
    .getByRole("textbox", { name: /add by url/i })
    .fill("https://www.youtube.com/watch?v=axeSwapVi11");
  await page.getByRole("button", { name: /^add$/i }).click();
  // The swap is live: the refusal moved focus to the required title and
  // the picker + source forms are hidden — the state under scan.
  await expect(page.getByRole("textbox", { name: "Title" })).toBeFocused();
  await expect(page.locator("dialog.add-dialog fieldset.add-source-picker")).toBeHidden();
  const results = await new AxeBuilder({ page })
    .withTags([...WCAG_TAGS])
    .include("dialog.add-dialog")
    .analyze();
  const serious = seriousViolations(results);
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

// Issue #163 — the quiet-save LANDING gets the axe bar the retired #112
// result screen used to get: the library surface with the notice status
// region live (the confirmation the unchecked landing announces). Payloads
// are schema-valid CanonicalArticles via makeArticle (the client
// re-validates at the network boundary — the add-result.spec.ts harness
// discipline).
test("a11y #163: the quiet-save landing (library + notice region) is axe-clean", async ({
  page,
}) => {
  await wipeDatabase(page);
  const confident = makeArticle({
    id: "a11y-saved-confident",
    title: "Saved Result: Confident",
    paragraphs: ["Body text."],
    sourceUrl: "https://example.com/saved-confident",
  });
  await page.route("**/api/ingest", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      // The IngestionResponse ok-variant envelope (add-result.spec.ts's
      // mockIngest shape — bare articles are refused at the boundary).
      body: JSON.stringify({
        ok: true,
        article: confident,
        confidence: { state: "confident" },
      }),
    });
  });
  await page.goto(`${BASE}/#/`);
  await openAddDialog(page);
  // The UNCHECKED landing — the confirmation must land in the library's
  // notice region for the scan to have the live region under test.
  await setOpenAfterAdding(page, false);
  await page
    .getByRole("textbox", { name: /add by url/i })
    .fill(confident.provenance.sourceUrl ?? "");
  await page.getByRole("button", { name: /^add$/i }).click();
  // The state under scan: the dialog is gone, the landing is the library,
  // and the notice region carries the confirmation live (an absent region
  // would silently weaken the gate).
  await awaitQuietClosed(page);
  await expect(page.locator(".library-add-notice")).toContainText("Saved to your library.");
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);
});

// Issue #163 — the BOOK quiet landing gets the SAME axe bar: the notice
// carries the honest skip sentence (one skipped chapter live) and the
// BookRow's durable disclosure sits beneath it. The envelope is a
// schema-valid book ok-variant from the SHARED builder (the client
// re-validates the envelope + every article at the network boundary — the
// book-envelope.ts harness discipline).
test("a11y #163: the book quiet landing (skip sentence live) is axe-clean", async ({ page }) => {
  await wipeDatabase(page);
  await mockEpubIngest(page, {
    current: bookEnvelope("epub-a11yresult1", "Axe Result Book", 1),
  });
  await page.goto(`${BASE}/#/`);
  await openAddDialog(page);
  await pickSource(page, "file");
  await setOpenAfterAdding(page, false);
  await page.locator("input#ingest-file").setInputFiles({
    name: "axe-book.epub",
    mimeType: "application/epub+zip",
    buffer: Buffer.from("PK-mock-bytes"),
  });
  await page.getByRole("button", { name: /add file/i }).click();
  // The state under scan: the quiet landing with the skip sentence live
  // (an absent disclosure would silently weaken the gate).
  await awaitQuietClosed(page, "Saved to your library. 1 chapter could not be read.");
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);
});

// Issue #34: every bundled article — the starter library AND the regression
// corpus (addressable by id even though only the starter is on the shelf).
// Iterating the starter-only list silently narrowed this gate to one
// article from 2026-09-07 until #34.
// #205: an open is covered (".reader-cover", with the loading card fading in
// after a short delay) until the surface has prepared the chapter; the page
// fragments already exist underneath it. Scan the reader at rest, not mid-fade.
async function readerAtRest(page: Page) {
  await page.waitForFunction(
    () =>
      !!document.querySelector(
        ".page-fragment [data-block-index], .article-body:not(.article-body-measurement) [data-block-index]",
      ),
    undefined,
    { timeout: 10_000 },
  );
  await expect(page.locator(".reader-cover, .reader-loading-card")).toHaveCount(0);
}

for (const article of bundledFixtures) {
  test.describe(`a11y ${article.id}`, () => {
    test("zero serious/critical violations; no heading-order or list violations (Pitfall 10)", async ({
      page,
    }) => {
      await page.goto(`${BASE}/#/article/${article.id}`);
      await readerAtRest(page);
      const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
      const serious = seriousViolations(results);
      const ids = serious.map((v) => v.id);
      // Pitfall 10 — explicit guards on the two high-risk semantic regressions.
      expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
      expect(ids).not.toContain("list");
      expect(serious).toEqual([]);
    });
  });
}

// ── Issue #90: the read-aloud transport, both states ────────────────────────
// The idle collapse (one quiet entry) and the expanded session bar (skips +
// jump + Stop + follow text + rate) are permanent reader chrome — held to
// the SAME axe bar as every other surface. The per-fixture scans above
// sample the bar only in its IDLE rest state (no session); a real session
// needs the fake speech harness, so the expanded state gets its own scan
// here. axe reports only automatable issues; the keyboard walkthrough lives
// in the readaloud suite (tab-walk + Enter activation).
test("a11y 90: read-aloud bar idle AND session-active is axe-clean", async ({ page }) => {
  await installFakeSpeech(page, "word");
  await page.goto(`${BASE}/#/article/essay-long-form`);
  await page.waitForFunction(
    () =>
      !!document.querySelector(
        ".page-fragment [data-block-index], .article-body:not(.article-body-measurement) [data-block-index]",
      ),
    undefined,
    { timeout: 10_000 },
  );
  await readerAtRest(page);
  const bar = page.locator(".readaloud-bar");
  await expect(readAloudEntry(page)).toHaveAttribute("aria-pressed", "false");

  // Idle: the band's Read aloud tool is in the tree and axe-clean (no bar).
  const idle = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const idleSerious = seriousViolations(idle);
  const idleIds = idleSerious.map((v) => v.id);
  expect(idleIds, JSON.stringify(idleSerious, null, 2)).not.toContain("heading-order");
  expect(idleIds).not.toContain("list");
  expect(idleSerious).toEqual([]);

  // Start a session via KEYBOARD (focus + Enter — no pointer), wait for the
  // probe, then scan the EXPANDED transport (skips, jump, Stop, follow
  // text, rate all in the tree).
  await readAloudEntry(page).focus();
  await page.keyboard.press("Enter");
  await expect(bar.getByText(FOLLOW_LABELS.word)).toBeVisible({
    timeout: 10_000,
  });
  const active = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const activeSerious = seriousViolations(active);
  const activeIds = activeSerious.map((v) => v.id);
  expect(activeIds, JSON.stringify(activeSerious, null, 2)).not.toContain("heading-order");
  expect(activeIds).not.toContain("list");
  expect(activeSerious).toEqual([]);

  await bar.getByRole("button", { name: "Stop" }).click();
  await expect(readAloudEntry(page)).toHaveAttribute("aria-pressed", "false");
});

// ── A11Y-03 single-content-tree: settings panel open ─────────────────────────
// Phase 2 (02-01): with the settings panel open via showModal, the article
// must NOT be duplicated (single content tree). The browser auto-inerts the
// rest of the document under showModal, so screen-reader reading order stays
// equal to document order. Asserted on one fixture article (representative)
// because the panel mechanism is identical across fixtures.
test("a11y 02-01 single-content-tree: article is rendered exactly once while panel is open (A11Y-03)", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/article/essay-long-form`);
  await readerAtRest(page);

  // Open the settings panel via the gear.
  await page.getByRole("button", { name: "Reading settings" }).click();
  await expect(page.locator("dialog.settings-panel")).toBeVisible();

  // Run axe on the panel-open state — zero serious/critical violations.
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

  // A11Y-03 invariant: exactly ONE .article-body in the DOM (not duplicated).
  const articleCount = await page.locator("article.article-body").count();
  expect(articleCount, "article-body must appear exactly once").toBe(1);

  // The dialog is open — the browser has made the rest of the document inert
  // (showModal's top-layer behavior). Confirm the dialog is in the open state
  // so the inert backdrop is in effect.
  const dlgOpen = await page
    .locator("dialog.settings-panel")
    .evaluate((el) => (el as HTMLDialogElement).open);
  expect(dlgOpen, "dialog must be open (modal inert backdrop active)").toBe(true);
});

// ── ACPT-02 finding #2: note popover open (native <dialog> + showModal) ──────
// The Phase 5 note popover used <div popover="manual">, which VoiceOver browse
// could not enter (the field was unreachable — debug session
// `vo-note-popover-focus`). The fix promoted it to native <dialog> + showModal.
// This mirrors the A11Y-03 settings-panel check on the popover-open state:
// zero serious/critical axe violations, single-content-tree, and the dialog is
// genuinely modal (:modal — the focus scope + inert background VoiceOver needs
// to enter the editor and reach the textarea). axe catches only automatable
// issues; the final VO confirmation is the human ACPT-02 Flow D checkpoint.
test("a11y ACPT-02 #2: note popover open is a modal dialog + axe-clean + single-content-tree", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/article/essay-long-form`);
  // Wait for a selectable block to mount.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.waitForFunction(
    () =>
      !!document.querySelector(
        ".page-fragment [data-block-index], .article-body:not(.article-body-measurement) [data-block-index]",
      ),
    undefined,
    { timeout: 10_000 },
  );
  // Observable readiness (issue #185 round 6 — was a guessed 600ms settle):
  // fonts + the live surface + the paginated overflow guard completing —
  // the selection below runs against a settled surface, and the range the
  // toolbar receives is the one the final publication renders.
  await waitForReadingSurface(page);

  // Create a highlight + open the note editor via the N shortcut.
  await page.evaluate(() => {
    const block = document.querySelector<HTMLElement>(
      "[data-block-index]:not(.article-body-measurement [data-block-index])",
    );
    if (!block) return;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode() as Text | null;
    if (!first) return;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(first, Math.min(18, first.nodeValue?.length ?? 0));
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await page.keyboard.press("n");
  const popover = page.locator("dialog#highlight-popover");
  await expect(popover).toBeVisible();

  // (a) Zero serious/critical axe violations with the editor open.
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

  // (b) A11Y-03 invariant: exactly ONE .article-body (not duplicated by the
  //     top-layer editor). Note: .article-body-measurement (the hidden
  //     measurement copy) is excluded — it is intentionally a second tree but
  //     aria-hidden + user-select:none.
  const visibleArticleCount = await page
    .locator("article.article-body:not(.article-body-measurement)")
    .count();
  expect(visibleArticleCount, "visible article-body appears exactly once").toBe(1);

  // (c) The popover is genuinely modal — the focus scope + inert background
  //     VoiceOver needs (the property popover="manual" lacked). :modal matches
  //     a <dialog> opened via showModal in the target browser baseline.
  const isModal = await popover.evaluate((el) => el.matches(":modal"));
  expect(isModal, "note popover is modal (:modal — showModal opened it)").toBe(true);
});

// ── Phase 10 (RECV-01.i): the #/notebook axe gate on a seeded non-empty panel ──
// Plan 10-06 Task 2 — the review panel route held to the SAME bar as the
// fixture list + article views: zero serious/critical WCAG 2.2 AA
// violations plus the Pitfall-8 guards (the one-h1 "Highlights" +
// h2 section structure must pass heading-order; the grouped
// ul.review-section-list rows must pass the list rule). Seeded NON-EMPTY
// (article + confident highlight + note) so axe samples the real row
// structure — quote, note preview, date, curation cluster. The two
// manual-only SR rows in 10-VALIDATION.md stay queued for manual
// verification (axe reports only automatable issues).
test("review panel #/notebook: zero serious/critical WCAG 2.2 AA violations (seeded non-empty panel)", async ({
  page,
}) => {
  // Deterministic first-run state (the shared e2e harness discipline).
  await wipeDatabase(page);
  // Re-mount so Dexie re-declares its schema BEFORE seeding — the 10-03
  // harness fix (a hash-only goto is same-document; without the reload,
  // seedRows' raw indexedDB.open recreates a store-less v1 DB whose open
  // connection blocks Dexie's v4 upgrade).
  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
  // A fixture row renders only once the repository read completed — the
  // deterministic "Dexie is open + schema declared" signal.
  await expect(page.getByText("Getting started with Keepbook").first()).toBeVisible();
  const article = makeArticle({
    id: "a11y-review-corpus",
    title: "A Field Guide to Harbor Bells",
    paragraphs: [
      "The harbor bells were cast in four different centuries, and the oldest of them still carries an inscription asking to be rung only in fog, a request the pilots have honored so faithfully that nobody alive has heard its voice.",
      "The bell-ringer's ledger records every fog since 1803, in a hand that grows more confident with each decade, and the margins carry tide notes that the modern meteorological office quietly consults when its models disagree with the water.",
    ],
  });
  const anchor = confidentHighlightOn(article);
  // Issue #117 — the seeded row carries a TAG so the tag dialog below
  // opens with a real pill (the picker's populated state, not a stub).
  await seedRows(page, {
    articles: [article],
    highlights: [
      { ...highlightRow("a11y-review-corpus", anchor, "hl-a11y-review-1"), tags: ["margin"] },
    ],
    notes: [
      {
        schemaVersion: 1,
        id: "note-a11y-review-1",
        highlightId: "hl-a11y-review-1",
        text: "Cross-check the ledger margins against the tide tables.",
        updatedAt: "2026-08-15T00:00:00.000Z",
      },
    ],
  });
  await page.goto(`${BASE}/#/notebook`);
  await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
  // The seeded row rendered (the panel's load effect settled) before axe
  // samples the tree — an empty panel would silently weaken the gate.
  await expect(page.getByRole("link", { name: /^Go to highlight:/ }).first()).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  // Pitfall 8 — the one-h1 + h2-section and grouped-ul structures must
  // pass their explicit guards, not just the zero-violation total.
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);

  // Issue #119 — with the row's color dialog OPEN (the "Change color"
  // affordance hosting the reader's HighlightColorEntry picker), the modal
  // must hold the same bar: the labelled radio group (color never the sole
  // identifier), the dialog's accessible name, the fieldset/legend
  // grouping, and the :modal contract the note-popover cell pins.
  await page
    .getByRole("button", { name: /^Change color, currently / })
    .first()
    .click();
  const colorDialog = page.getByRole("dialog", { name: "Change color" });
  await expect(colorDialog).toBeVisible();
  // Issue #222 — the dialog hosts the slot pills (labelled action buttons —
  // color never the sole identifier); the fieldset/legend grouping holds.
  await expect(colorDialog.getByRole("button", { name: "Apply slot 1: Default" })).toBeVisible();
  const colorResults = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const colorSerious = seriousViolations(colorResults);
  expect(colorSerious, JSON.stringify(colorSerious, null, 2)).toEqual([]);
  const colorIsModal = await colorDialog.evaluate((el) => el.matches(":modal"));
  expect(colorIsModal, "color dialog is modal (:modal — showModal opened it)").toBe(true);

  // Issue #125 (AC3) — the review TAG dialog (#117's ReviewTagsDialog)
  // gets the same modal-surface bar: opened on the seeded tagged row, with
  // the existing pill mounted, the dialog holds zero serious/critical
  // violations and the :modal contract.
  await colorDialog.getByRole("button", { name: "Done" }).click();
  await expect(colorDialog).toBeHidden();
  await page
    .getByRole("button", { name: /^Edit tags: / })
    .first()
    .click();
  const tagsDialog = page.getByRole("dialog", { name: "Edit tags" });
  await expect(tagsDialog).toBeVisible();
  await expect(tagsDialog.locator(".tag-picker-pill-text", { hasText: "margin" })).toBeVisible();
  const tagsResults = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const tagsSerious = seriousViolations(tagsResults);
  expect(tagsSerious, JSON.stringify(tagsSerious, null, 2)).toEqual([]);
  const tagsIsModal = await tagsDialog.evaluate((el) => el.matches(":modal"));
  expect(tagsIsModal, "tag dialog is modal (:modal — showModal opened it)").toBe(true);
});

// Issue #125 (AC3) — the Library SORT control (#115) is part of the
// toolbar axe scans by DOM membership, but the sorted surface gets its
// own named gate here: a mixed corpus (articles + a BOOK row, the #114
// mixed-library shape) scanned while the sort select is present and a
// non-default choice is active, so the scanned tree is the sorted one.
test("a11y #115/#125: the library under a non-default sort is axe-clean (mixed corpus)", async ({
  page,
}) => {
  await wipeDatabase(page);
  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
  await expect(page.getByText("Getting started with Keepbook").first()).toBeVisible();

  const corpus = ["mizzen", "augarde", "kestrel"].map((seed, i) =>
    makeArticle({
      id: `a11y-sort-${seed}`,
      title: `Sort Corpus ${String.fromCharCode(90 - i)} — ${seed}`,
      paragraphs: [
        `The ${seed} corpus row stands in for the mixed library's article half, carrying enough prose for the list rows to render their full anatomy under the sorted order.`,
      ],
    }),
  );
  await seedRows(page, { articles: corpus });

  await page.goto(`${BASE}/#/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
  const sortSelect = page.locator("#library-sort-articles");
  await expect(sortSelect).toBeVisible();
  await sortSelect.selectOption({ label: "Title" });
  await expect(sortSelect).toHaveValue("title");

  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);
});

// Issue #125 (AC3) — COMPACT NAVIGATION: the primary nav at the 320px
// narrow cell (the shell-nav NARROW discipline) gets the axe bar in both
// of its reachable destinations — the library (switcher + search + sort
// toolbar) and Discover (the subscription surface) — so the compact
// chrome is not just visible and operable but clean under WCAG 2.2 AA.
test.describe("compact navigation (320px)", () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test("a11y #125: the narrow library chrome is axe-clean", async ({ page }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
    // Issue #19: at the narrow cell the destinations sit behind the Menu
    // disclosure. Scan BOTH states — closed (the band as a reader first
    // meets it) and open (the destination list visible, asserted before
    // the scan so a collapsed surface can't silently weaken the gate).
    const nav = page.getByRole("navigation", { name: "Primary" });
    const menu = nav.getByRole("button", { name: "Menu" });
    await expect(menu).toBeVisible();
    for (const state of ["closed", "open"] as const) {
      if (state === "open") {
        await menu.click();
        await expect(nav.getByRole("link", { name: "Feed" })).toBeVisible();
      }
      const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
      const serious = seriousViolations(results);
      const ids = serious.map((v) => v.id);
      expect(ids, `${state}: ${JSON.stringify(serious, null, 2)}`).not.toContain("heading-order");
      expect(ids, state).not.toContain("list");
      expect(serious, state).toEqual([]);
    }
  });

  test("a11y #125: narrow Discover is axe-clean (empty state)", async ({ page }) => {
    await wipeDatabase(page);
    await page.goto(`${BASE}/#/feed`);
    await expect(page.getByRole("heading", { level: 1, name: "Feed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No subscriptions yet." })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    const serious = seriousViolations(results);
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  });
});

// ── Plan 12-06 (ING-05): the book + chapter surfaces ────────────────────────
// The D12-08 context line, the D12-05 chapter nav, and the 12-05 book row
// held to the SAME bar as every other surface: zero serious/critical WCAG
// 2.2 AA violations with the Pitfall guards (heading-order, list), native
// keyboard operability (Tab reaches, Enter activates, aria-expanded toggles
// via keyboard), visible focus, and the reduced-motion gate on the
// disclosure animation. axe reports only automatable issues — the manual
// SR flows stay Phase 13's ACPT gate.

/** Attach an EPUB to the picker + submit (the epub-intake harness clone,
 * routed through the Add dialog per Plan 16-03). Issue #163: the quiet
 * landing is selected BEFORE the submission — every book save in this
 * suite must leave the library unblocked, never auto-open a chapter. */
async function uploadEbook(page: Page): Promise<void> {
  await openAddDialog(page);
  await pickSource(page, "file");
  await setOpenAfterAdding(page, false);
  await page.locator("input#ingest-file").setInputFiles({
    name: "the-synthetic-book.epub",
    mimeType: "application/epub+zip",
    buffer: Buffer.from(validBookEpub3()),
  });
  await page.getByRole("button", { name: /add file/i }).click();
}

/** Wipe + upload + remount the library with the book row visible. */
async function seedBookLibrary(page: Page): Promise<void> {
  await wipeDatabase(page);
  // Issue #207 — these scans cover the book ROW; books default to covers.
  await showBooksAsRows(page);
  await uploadEbook(page);
  // Issue #163 — the book success CLOSES onto the library (the quiet
  // landing): the library interactions below are not blocked by the
  // modal, and the row appears via the pre-close snapshot invalidation.
  await awaitQuietClosed(page);
  await expect(page.locator("li.book-row")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator("li.book-row")).toBeVisible({ timeout: 10_000 });
}

/**
 * Keyboard-order proof, engine-honest (the 09-06 stacked-modal precedent):
 * chromium + firefox follow DOM order from a programmatic focus, so the
 * tab-order walks assert there. WebKit's sequential navigation skips
 * links/buttons (the Safari form-controls-only default — probe: body →
 * INPUT → TEXTAREA), so on webkit the claim degrades to focusability +
 * Enter activation (asserted separately, all engines). The walk itself
 * lives in tests/e2e/_keyboard.ts — issue #254 moved it there so its start
 * precondition (visible + actually focused, else a loud precondition
 * failure) is shared, never re-derived per spec.
 */
function tabOrderFollowsDom(): boolean {
  return test.info().project.name !== "webkit";
}

test.describe("a11y 12-06 — library with a book", () => {
  test("zero serious/critical violations collapsed AND expanded; disclosure animation reduced-motion-gated", async ({
    page,
  }) => {
    await seedBookLibrary(page);

    // Collapsed book row — the SAME bar + explicit guards as the fixture
    // list scan above.
    let results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    let serious = seriousViolations(results);
    let ids = serious.map((v) => v.id);
    expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
    expect(ids).not.toContain("list");
    expect(serious).toEqual([]);

    // Expanded — the chapter sub-list (h3 rows), skip disclosure, TagEntry,
    // and Remove trigger join the tree. Settle first: the positively-gated
    // disclosure animation fades opacity 0→1 over 160ms, and axe resolves
    // contrast from COMPUTED styles — sampling mid-animation reports a
    // blended foreground and false-fails color-contrast.
    await page.locator("li.book-row .book-toggle").click();
    await expect(page.locator("li.book-row .book-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("li.book-row .book-chapter-list > li").first()).toBeVisible();
    // Observable animation settle (issue #185 round 6 — was a guessed
    // 350ms "out-run the 160ms book-disclose animation"): poll until
    // every animation on the disclosure has FINISHED — running, paused,
    // or not-yet-started all keep it waiting, so the poll cannot pass
    // before a late animation begins. A reduced-motion UA (animation
    // gated off) settles immediately; a starved runner waits for the
    // real end instead of a guessed one.
    await expect
      .poll(
        async () => {
          const unfinished = await page.evaluate(() => {
            const list = document.querySelector(".book-chapters");
            // -1 = not mounted (kept ≠ 0 so the poll waits rather than
            // passes; the visibility assert above makes this pure defense).
            if (!list) return -1;
            return list.getAnimations({ subtree: true }).filter((a) => a.playState !== "finished")
              .length;
          });
          return unfinished;
        },
        { timeout: 5_000, message: "book disclosure animation never settled" },
      )
      .toBe(0);
    results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    serious = seriousViolations(results);
    ids = serious.map((v) => v.id);
    expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
    expect(ids).not.toContain("list");
    expect(serious).toEqual([]);

    // Reduced-motion (structural — the visual-motion assertions stay in
    // reduced-motion.spec.ts's domain): the disclosure animation exists
    // ONLY inside a positive (prefers-reduced-motion: no-preference) media
    // guard. Proven via the CSSOM — .book-chapters animation rules must
    // live inside the media block, never at the top level.
    const guarded = await page.evaluate(() => {
      const mediaTexts: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue; // cross-origin sheet — skip
        }
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSMediaRule) {
            mediaTexts.push(rule.media.mediaText);
            for (const inner of Array.from(rule.cssRules)) {
              if (inner instanceof CSSStyleRule && inner.selectorText.includes(".book-chapters")) {
                return {
                  found: true,
                  media: rule.media.mediaText,
                  selector: inner.selectorText,
                };
              }
            }
          }
        }
      }
      return { found: false, media: mediaTexts.join(" ; "), selector: "" };
    });
    expect(guarded.found, "the .book-chapters animation rule must exist").toBe(true);
    expect(guarded.media).toContain("prefers-reduced-motion: no-preference");
  });

  test("keyboard walkthrough: chapter toggle aria-expanded via keyboard; Tab order reaches Resume, chapter links, Remove; focus ring visible", async ({
    page,
  }) => {
    await seedBookLibrary(page);

    // Deterministic Resume link: seed a mid-chapter location for chapter 1
    // via raw IndexedDB (the 12-05 seeding precedent — the scroll-save path
    // is proven by epub-intake SC#3; THIS test is about keyboard semantics,
    // so the location must not depend on the 1200ms save debounce). The
    // library rows are visible = Dexie is open + schema declared (10-03).
    await page.locator("li.book-row .book-toggle").click();
    const chapter1Id = await page
      .locator("li.book-row .book-chapter-list > li")
      .filter({ hasText: "Chapter 1. Loomings" })
      .locator('a[href^="#/article/"]')
      .getAttribute("href")
      .then((h) => (h ?? "").replace("#/article/", ""));
    expect(chapter1Id).toMatch(/-c00$/);
    const articleRow = await page.evaluate(async (id) => {
      return new Promise<Record<string, unknown> | null>((resolve) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const tx = req.result.transaction("articles", "readonly");
          const get = tx.objectStore("articles").get(id);
          get.onsuccess = () => resolve(get.result ?? null);
          get.onerror = () => resolve(null);
        };
        req.onerror = () => resolve(null);
      });
    }, chapter1Id);
    expect(articleRow, "chapter 1 article row must exist").not.toBeNull();
    // Mid-chapter offset (half the D-05 grapheme total) — an UNFINISHED
    // location so the Resume link renders (computed in Node by the SAME
    // substrate the in-browser derivation uses).
    const total = graphemeClusters(
      normalizeText(articleRow as unknown as CanonicalArticle),
      "en",
    ).length;
    await page.evaluate(
      async ({ chapter1Id, offset }) => {
        await new Promise<void>((resolve) => {
          const req = indexedDB.open("lem-reader");
          req.onsuccess = () => {
            const tx = req.result.transaction("location", "readwrite");
            tx.objectStore("location").put({
              schemaVersion: 1,
              articleId: chapter1Id,
              revision: 1,
              graphemeOffset: offset,
              savedAt: new Date().toISOString(),
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          };
          req.onerror = () => resolve();
        });
      },
      { chapter1Id, offset: Math.max(1, Math.floor(total / 2)) },
    );
    // Remount so LibraryView's load picks the location up.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator("li.book-row")).toBeVisible({ timeout: 10_000 });

    // Keyboard-order proof (issue #67 — the TITLE is the resume affordance):
    // the book title link is the focusable IMMEDIATELY before the chapter
    // toggle (issue #201 — the labelled "Book · N chapters" button) in
    // DOM order — focus it (focusability, ALL engines), then ONE real Tab
    // must land on the toggle (the DOM-order claim on chromium + firefox;
    // webkit skips links in sequential nav — the 09-06 engine-divergence
    // precedent). The selector scopes to the book row's main-column title
    // (h3 under the Books section's h2 — issue #241) —
    // chapter sub-row links share the .library-card-link class but live
    // inside the (hidden) disclosure region.
    const resume = "li.book-row .book-card > .library-row-main > h3 .library-card-link";
    await expect(page.locator(resume)).toBeVisible({ timeout: 10_000 });
    await page.locator(resume).focus();
    await expect(page.locator(resume)).toBeFocused();
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(page, resume, "li.book-row .book-toggle", 2),
        "Tab from the title (resume) link must reach the chapter toggle (adjacent focusables)",
      ).toBe(true);
      // Keyboard focus → the global :focus-visible ring (UI-SPEC §4): a
      // Tab-originated focus matches :focus-visible, so the computed
      // outline carries the 2px token ring.
      const focusRing = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return { style: "none", width: "0" };
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, width: cs.outlineWidth };
      });
      expect(focusRing.style).not.toBe("none");
    }

    // Issue #201 — the labelled toggle keeps the row standard's 44px
    // (--touch) target, all engines.
    const toggleBox = await page.locator("li.book-row .book-toggle").boundingBox();
    expect(toggleBox?.height ?? 0, "chapter toggle target height").toBeGreaterThanOrEqual(44);

    // aria-expanded toggles via KEYBOARD (Enter on the focused button) —
    // ALL engines (button activation, not sequential navigation).
    await page.locator("li.book-row .book-toggle").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("li.book-row .book-toggle")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Enter");
    await expect(page.locator("li.book-row .book-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    // Sane order — DOM order: the title (resume) link BEFORE the toggle,
    // chapter open links + the cluster trash AFTER it.
    const bookRow = page.locator("li.book-row");
    await expect(page.locator(resume)).toBeVisible();
    const resumeIndex = await page.locator(resume).evaluate((el) => {
      const row = el.closest("li");
      const focusables = row?.querySelectorAll("a[href], button:not([disabled]), input");
      return focusables ? Array.from(focusables).indexOf(el) : -1;
    });
    const toggleIndex = await bookRow.locator(".book-toggle").evaluate((el) => {
      const row = el.closest("li");
      const focusables = row?.querySelectorAll("a[href], button:not([disabled]), input");
      return focusables ? Array.from(focusables).indexOf(el) : -1;
    });
    expect(resumeIndex).toBeGreaterThan(-1);
    expect(toggleIndex).toBeGreaterThan(resumeIndex);

    // Expand again, then walk forward from the (still-focused) toggle
    // through the region: the chapter open link and the Remove button are
    // keyboard-reachable in DOM order after the toggle (chromium + firefox;
    // on webkit the structural DOM-order indices above + focus() +
    // Enter-activation carry the claim).
    await page.keyboard.press("Enter"); // re-expand (still focused)
    await expect(page.locator("li.book-row .book-toggle")).toHaveAttribute("aria-expanded", "true");
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(
          page,
          "li.book-row .book-toggle",
          "li.book-row .book-chapter-list a[href^='#/article/']",
          6,
        ),
        "Tab from the chapter toggle must reach the chapter sub-row open link",
      ).toBe(true);
      // Continue the walk to the book's own actions button (issue #245 —
      // Remove sits in the book row's ⋯ menu; chapter sub-rows have their
      // own ⋯ inside the chapter list, so the selector names the book's).
      expect(
        await tabWalkFrom(
          page,
          "li.book-row .book-chapter-list a[href^='#/article/']",
          "li.book-row > .book-card > .library-row-actions .overflow-menu-trigger",
          12,
        ),
        "Tab must reach the Book actions button",
      ).toBe(true);
      // Enter opens the menu; Tab moves on into it and reaches Remove.
      await page.keyboard.press("Enter");
      expect(
        await tabWalkFrom(
          page,
          "li.book-row > .book-card > .library-row-actions .overflow-menu-trigger",
          "li.book-row > .book-card > .library-row-actions .book-actions-remove",
          // A begun book also offers Mark unread before Remove (issue #259).
          6,
        ),
        "Tab must reach the Remove book item",
      ).toBe(true);
      // The focused Remove item also carries the visible focus ring.
      const removeRing = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return "none";
        return getComputedStyle(el).outlineStyle;
      });
      expect(removeRing).not.toBe("none");
    }
  });
});

test.describe("a11y 12-06 — chapter reading (both modes)", () => {
  test("context line + chapter nav axe-clean; Next/Previous Tab-reachable + Enter-activatable; context line is a paragraph", async ({
    page,
  }) => {
    // 360x640 — chapters paginate into ~3 pages (the epub-intake geometry;
    // 13-06 repair: 640, not 480 — at 360×480 the 13-04 compact metadata
    // spot (~209px) leaves the 251px page-1 box unsplittable, the guard
    // flips every chapter to the honest scrolling fallback, and the
    // page-fragment/chapter-nav assertions below could never run. 640 is
    // the D13-13 pinned mobile geometry where the spot + a widow-legal
    // page-1 slice coexist).
    await page.setViewportSize({ width: 360, height: 640 });
    await seedBookLibrary(page);

    // Open chapter 2 (default paginated mode on first run). The epoch mark
    // + repagination wait (issue #185 round 6) prove chapter 2's OWN
    // publication committed — the stale __lemPagination from a previous
    // mount otherwise still reads settled while the new chapter is still
    // mounting (the round-5 waitForRepagination caveat).
    await markPaginationEpoch(page);
    await page.locator("li.book-row .book-toggle").click();
    await page
      .locator("li.book-row .book-chapter-list > li")
      .filter({ hasText: "Chapter 2. The Carpet-Bag" })
      .locator('a[href^="#/article/"]')
      .click();
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, { timeout: 10_000 });
    await expect(page.locator(".page-fragment [data-block-index]").first()).toBeVisible({
      timeout: 10_000,
    });
    // Observable pagination settle (issue #185 round 6 — was a guessed
    // 800ms sleep): the guard-completed publication is the state the
    // page-turn walk below drives. The repagination form (not the plain
    // settled wait) because the preceding navigation was a chapter change:
    // only an UNSEEN publication satisfies it, never the previous mount's
    // stale settled flag.
    await waitForRepagination(page);

    // The context line is a PARAGRAPH, never a heading — the h1 chapter
    // title owns the header structure (heading-order preservation).
    const contextTag = await page.evaluate(
      () => document.querySelector("p.book-context")?.tagName ?? "MISSING",
    );
    expect(contextTag).toBe("P");
    await expect(
      page.getByRole("heading", { level: 1, name: "Chapter 2. The Carpet-Bag" }),
    ).toBeVisible();

    // ── PAGINATED: turn to the final page (real keys) — the Next link
    // mounts there; Tab-reach + Enter-activate it. Each turn's commit is
    // observed (issue #185 round 6 — was a guessed 150ms per turn): the
    // render publishing the new currentPageIdx resets overflowSettled
    // synchronously, so the wait cannot pass on the previous page.
    for (let i = 0; i < 30; i++) {
      const dev = await page.evaluate(() => {
        const dev = (window as unknown as Record<string, unknown>).__lemPagination as
          { pagesLength: number; currentPageIdx: number } | undefined;
        if (!dev || dev.pagesLength === 0) return null;
        return { pagesLength: dev.pagesLength, currentPageIdx: dev.currentPageIdx };
      });
      if (!dev) {
        // Transient no-publication read: demand a settled publication
        // (throws loudly at its budget if genuinely absent) instead of
        // silently burning the turn budget on skipped presses.
        await waitForPaginationSettled(page);
        continue;
      }
      if (dev.currentPageIdx === dev.pagesLength - 1) break;
      await page.keyboard.press("ArrowRight");
      try {
        await waitForPageSettled(page, dev.currentPageIdx + 1, 2_000);
      } catch {
        // Swallowed press or a slow commit — loop back, re-read the live
        // state, press again; the 30-press bound and the final
        // chapter-next assertion remain the honest guards (the recovery
        // shape of the blind 150ms re-press it replaces, but observed).
      }
    }
    await expect(page.locator("a.chapter-next")).toBeVisible();
    // Tab-reach the Next link from the deterministic nearby start (the
    // page-turn chevron immediately precedes the chapter nav in DOM order)
    // on chromium + firefox; on webkit the link is still keyboard-FOCUSABLE
    // and Enter-activatable (asserted right after — the 09-06 precedent).
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(page, ".page-turn-next", "a.chapter-next", 4),
        "Tab must reach the Next chapter link in paginated mode",
      ).toBe(true);
    } else {
      await page.locator("a.chapter-next").focus();
      await expect(page.locator("a.chapter-next")).toBeFocused();
    }
    // Mark c01's publication before leaving it (the Enter below navigates
    // chapters): the post-navigation wait can then demand c02's OWN
    // publication, never c01's stale settled flag.
    await markPaginationEpoch(page);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c02$/, { timeout: 10_000 });
    await expect(page.locator(".page-fragment [data-block-index]").first()).toBeVisible({
      timeout: 10_000,
    });
    // Observable new-chapter settle (issue #185 round 6 — was a guessed
    // 600ms sleep) before the axe scan. Repagination form: c02's OWN
    // publication must have committed — c01's stale settled flag (still
    // current at the Enter above, marked then) must not satisfy this.
    await waitForRepagination(page);

    // axe on the chapter view in PAGINATED mode (context line + chapter
    // nav + page fragment all in the tree).
    let results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    let serious = seriousViolations(results);
    let ids = serious.map((v) => v.id);
    expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
    expect(ids).not.toContain("list");
    expect(serious).toEqual([]);

    // ── PAGINATED chapter start: the Previous link is Tab-reachable from
    // the FIRST page + Enter-activatable (back to chapter 2).
    for (let i = 0; i < 30; i++) {
      const idx = await page.evaluate(() => {
        const dev = (window as unknown as Record<string, unknown>).__lemPagination as
          { currentPageIdx: number } | undefined;
        return dev?.currentPageIdx ?? -1;
      });
      if (idx === 0) break;
      if (idx < 0) {
        // Transient no-publication read (same discipline as the forward
        // walk): demand a settled publication rather than pressing blind.
        await waitForPaginationSettled(page);
        continue;
      }
      await page.keyboard.press("ArrowLeft");
      try {
        await waitForPageSettled(page, idx - 1, 2_000);
      } catch {
        // Swallowed press or a slow commit — re-read and press again; the
        // bound and the chapter-prev assertion remain the honest guards.
      }
    }
    await expect(page.locator("a.chapter-prev")).toBeVisible();
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(page, ".page-turn-previous", "a.chapter-prev", 4),
        "Tab must reach the Previous chapter link in paginated mode",
      ).toBe(true);
    } else {
      await page.locator("a.chapter-prev").focus();
      await expect(page.locator("a.chapter-prev")).toBeFocused();
    }
    // Mark c02's publication before the chapter-prev navigation (same
    // epoch discipline as the two chapter navigations above).
    await markPaginationEpoch(page);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, { timeout: 10_000 });
    // Ordered union (the ?? discipline): in paginated mode the hidden
    // measurement body precedes .page-viewport in DOM order, so a comma-
    // union locator would match its invisible blocks first.
    await page.waitForFunction(
      () =>
        !!(
          document.querySelector(".page-fragment [data-block-index]") ??
          document.querySelector(".article-body:not(.article-body-measurement) [data-block-index]")
        ),
      undefined,
      { timeout: 10_000 },
    );
    // Observable chapter-start settle (issue #185 round 6 — was a guessed
    // 600ms sleep): swap modes only from a guard-completed publication —
    // and only from c01's OWN publication (repagination form; the mark
    // above excludes c02's stale settled flag), so the M press below
    // lands on a fully mounted view, never in the remount gap.
    await waitForRepagination(page);

    // ── SCROLLING: M toggles (persisted); scroll to the flow end — the
    // Next link is Tab-reachable + Enter-activatable there too.
    await page.keyboard.press("m");
    // Observable mode swap (issue #185 round 6 — was a guessed 700ms
    // sleep): the scrolling surface mounted + fonts ready is the swap
    // having completed.
    await waitForReadingSurface(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator("a.chapter-next")).toBeVisible();
    // The reading-mode toggle is the reader bar's LAST focusable (issue #212 —
    // Back to library now leads the bar); the flow order is reader bar →
    // prev nav → body → next nav, so a short
    // walk reaches it. (Originally the header export button; the export
    // action moved into the annotations drawer — Plan 13-10 — and the old
    // selector targeted a hidden button whose focus() silently no-oped, so
    // the walk started wherever focus happened to rest. tabWalkFrom now
    // fails at the start precondition for exactly that shape — issue #254.)
    // Firefox adds ONE engine-conditional focusable between the header
    // and the flow: the read-aloud-unsupported notice's Dismiss button
    // (speechSynthesis absent) — the budget absorbs it without weakening
    // the order claim (the walk still fails if the link moves past the
    // body's own focusables).
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(
          page,
          ".reader-bar .mode-toggle:not(.correction-toggle)",
          "a.chapter-next",
          6,
        ),
        "Tab must reach the Next chapter link in scrolling mode",
      ).toBe(true);
    } else {
      await page.locator("a.chapter-next").focus();
      await expect(page.locator("a.chapter-next")).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c02$/, { timeout: 10_000 });
    await expect(
      page
        .locator(
          ".article-body:not(.article-body-measurement):not(.paginated-surface) [data-block-index]",
        )
        .first(),
    ).toBeVisible({ timeout: 10_000 });
    // Observable scrolling-surface settle (issue #185 round 6 — was a
    // guessed 600ms sleep) before the axe scan.
    await waitForReadingSurface(page);

    // axe on the chapter view in SCROLLING mode (context line + both flow
    // navs in the tree).
    results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
    serious = seriousViolations(results);
    ids = serious.map((v) => v.id);
    expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
    expect(ids).not.toContain("list");
    expect(serious).toEqual([]);

    // SCROLLING chapter start: the Previous link sits before the body —
    // the FIRST focusable after the header cluster + Enter-activatable.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator("a.chapter-prev")).toBeVisible();
    if (tabOrderFollowsDom()) {
      expect(
        await tabWalkFrom(
          page,
          ".reader-bar .mode-toggle:not(.correction-toggle)",
          "a.chapter-prev",
          4,
        ),
        "Tab must reach the Previous chapter link in scrolling mode",
      ).toBe(true);
    } else {
      await page.locator("a.chapter-prev").focus();
      await expect(page.locator("a.chapter-prev")).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/article\/epub-[a-z0-9]+-c01$/, { timeout: 10_000 });
  });
});

// ── Plan 16-04 (ADD-04): the OPEN Add dialog — dedicated axe scan + the
// picker keyboard walkthrough ──────────────────────────────────────────────
// The 16-03 migration embedded a dialog-region scan inside the fixture-list
// case; this dedicated case makes the open-dialog bar independently
// runnable and extends it with the keyboard walkthrough the focused-add
// spec claims at the geometry level: arrow keys move the checked source
// (native radio-group semantics, check + focus together) and a
// Tab-originated focus on a dialog control carries the visible focus ring
// (UI-SPEC §4 — the :focus-visible token ring). Strengthen-only — no
// existing assertion above changed.
test("a11y 16-04: open Add dialog is axe-clean; picker arrow-key walkthrough; visible focus ring on dialog controls", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

  // Open the focused Add dialog (the shared helper — ADD-01).
  await openAddDialog(page);
  await expect(page.getByRole("radio", { name: "Web address" })).toBeVisible();

  // Zero serious/critical WCAG 2.2 AA violations on the OPEN dialog
  // surface (the same bar + explicit Pitfall-8 guards as every scan).
  const results = await new AxeBuilder({ page })
    .withTags([...WCAG_TAGS])
    .include("dialog.add-dialog")
    .analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(ids).not.toContain("list");
  expect(serious).toEqual([]);

  // Keyboard walkthrough of the picker: ArrowDown checks + focuses the
  // next source; only the selected source's input is visible after each
  // move (D16-05 — the focused-add arrow claim, walked here at the a11y
  // layer). Universal progressive moves (engine wrap divergence is
  // owned by focused-add.spec.ts, not re-asserted here).
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Paste text" })).toBeChecked();
  await expect(page.locator("textarea#ingest-paste")).toBeVisible();
  await expect(page.locator("input#ingest-url")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Upload file" })).toBeChecked();
  await expect(page.locator("input#ingest-file")).toBeVisible();
  await expect(page.locator("textarea#ingest-paste")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("radio", { name: "Paste text" })).toBeChecked();
  await expect(page.locator("textarea#ingest-paste")).toBeVisible();

  // Visible focus-ring presence on dialog controls: from the focused
  // paste radio, one REAL Tab lands keyboard-originated focus on the next
  // dialog control — a focus that matches :focus-visible, so the computed
  // outline carries the 2px token ring. Chromium + firefox (the
  // tabOrderFollowsDom engine-honest precedent); webkit's sequential nav
  // skips to form controls only and its :focus-visible heuristic on
  // radios is not cross-engine stable — the programmatic-focus contract
  // is already asserted for all engines in focused-add.spec.ts.
  if (tabOrderFollowsDom()) {
    await page.keyboard.press("Tab");
    const focusRing = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return { style: "none", width: "0", visible: false };
      const cs = getComputedStyle(el);
      return {
        style: cs.outlineStyle,
        width: cs.outlineWidth,
        visible: el.matches(":focus-visible"),
      };
    });
    expect(focusRing.style, "dialog controls must show the focus ring").not.toBe("none");
    expect(focusRing.visible, "Tab-originated focus matches :focus-visible").toBe(true);
  }
});

test("expanded book chapter highlight actions fit at 320px", async ({ page }) => {
  const payload = bookEnvelope("epub-polish", "Narrow Book", 0);
  await mockEpubIngest(page, { current: payload });
  await seedBookLibrary(page);
  const chapter = payload.articles[0];
  if (!chapter) throw new Error("Narrow-book fixture requires a chapter");
  const anchor = confidentHighlightOn(chapter, { start: 0, length: 5 });
  await seedRows(page, { highlights: [highlightRow(chapter.id, anchor, "hl-polish")] });
  await page.reload();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator("li.book-row .book-toggle").click();
  // Issue #245 — the chapter's review entry sits in its ⋯ menu.
  const chapterRow = page.locator("li.book-row .book-chapter-list > li").first();
  await openRowMenu(chapterRow);
  const link = page.getByRole("link", { name: /Review 1 highlight for Chapter 1/ });
  await expect(link).toBeVisible();
  const geometry = await page.evaluate(() => ({
    width: document.body.clientWidth,
    scroll: document.body.scrollWidth,
  }));
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1);
});

// ── Spec #68 / issue #70: the Correction view ───────────────────────────────
// The view replaces the reading surface with a labelled scrolling column of
// framed blocks (role=group named by type, each a tab stop). Held to the
// same axe bar as the reading surfaces, for an article and for an EPUB
// chapter (chapters are articles to the view).
async function scanCorrectionView(page: Page): Promise<void> {
  await page.keyboard.press("c");
  await expect(page.locator(".correction-view")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Correction view" })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const serious = seriousViolations(results);
  const ids = serious.map((v) => v.id);
  expect(ids, JSON.stringify(serious, null, 2)).not.toContain("heading-order");
  expect(serious).toEqual([]);
  // Exactly one content tree: the reading article is gone while the view is up.
  await expect(page.locator("article.article-body")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(page.locator(".correction-view")).toBeHidden();
  await expect(page.locator("article.article-body")).toHaveCount(1);
}

test("a11y #70: the Correction view is axe-clean (article with figures and footnote references)", async ({
  page,
}) => {
  await wipeDatabase(page);
  await openArticle(page, "figure-heavy");
  await scanCorrectionView(page);
});

test("a11y #70: the Correction view works for an EPUB chapter and is axe-clean", async ({
  page,
}) => {
  await seedBookLibrary(page);
  await page.locator("li.book-row .book-toggle").click();
  const chapter = page.locator("li.book-row .book-chapter-list a[href^='#/article/']").first();
  await expect(chapter).toBeVisible();
  await chapter.click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await waitForReadingSurface(page);
  await scanCorrectionView(page);
});
