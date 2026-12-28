// tests/e2e/review-panel/scope.spec.ts
// Issue #76 (decision #72) — the URL-borne per-article review scope:
// #/notebook?article=<id>. The locked surface set, end-to-end:
//
//   (a) drawer entry — the annotations drawer's "Review annotations" anchor
//       (hidden at 0 highlights) navigates to the scoped URL
//   (b) library-row entry — the row cluster's highlights anchor carries the
//       count in its accessible name; rows at 0 highlights carry none
//   (c) scoped UI — the scope chip replaces the article combobox (one slot,
//       two states); the "article" sort option is absent while scoped; only
//       the scoped article's rows render
//   (d) chip clear — the inside-× navigates to the unscoped review (a real
//       history push, so browser-Back returns to the scoped URL)
//   (e) deep link + reload — a scoped URL survives both (addressable state)
//   (f) scope outlives its article — a scoped id absent from the library
//       renders the calm "(deleted article)" chip; its remaining orphan
//       rows still render, badged "Article missing" (never silently dropped)
//   (g) vanished scope, zero rows — the calm empty state with the
//       back-to-all affordance
//
// Harness discipline mirrors listing.spec.ts (the shared seeding helpers,
// the schema-declaring reload, role/name selectors).
import { test, expect, type Page } from "@playwright/test";
import { BASE, wipeDatabase } from "../annotations/_fixtures";
import {
  confidentHighlightOn,
  highlightRow,
  makeArticle,
  seedRows,
  type SeedRows,
} from "../portability/_portability";
import { LIBRARY_HEADING, openRowMenu } from "../_library";
import { gotoThenReload } from "../_navigation";

const A_ID = "scope-alpha-corpus";
const B_ID = "scope-zeta-corpus";
const TITLE_A = "Alpha Scope Field Notes";
const TITLE_B = "Zeta Scope Ledger";

const ARTICLE_A = makeArticle({
  id: A_ID,
  title: TITLE_A,
  paragraphs: [
    "The scope field station kept its ledgers in alphabetical order, a habit begun by the first warden and never questioned since. Every morning the surveyors copied the overnight readings into the alpha book, and every evening the warden checked their arithmetic by candlelight, correcting mistakes with a steady hand and an unhurried frown. The station survives him now, and the ledgers survive the station's budget, which is perhaps the surest argument either record could make.",
  ],
});
const ARTICLE_B = makeArticle({
  id: B_ID,
  title: TITLE_B,
  paragraphs: [
    "The harbor ledger began as a single stubborn column in a ship chandler's account book, reserved for debts the chandler expected never to collect. Over four decades the column grew into its own volume, recording every small promise made across the quays of the aging port, and the chandler's heirs still consult it on the rare occasions a descendant of a debtor walks in to settle an ancestor's account.",
  ],
});

const ANCHOR_A1 = confidentHighlightOn(ARTICLE_A, { start: 8 });
const ANCHOR_A2 = confidentHighlightOn(ARTICLE_A, { start: 120 });
const ANCHOR_B1 = confidentHighlightOn(ARTICLE_B, { start: 8 });

const CORPUS_ROWS: SeedRows = {
  articles: [ARTICLE_A, ARTICLE_B],
  highlights: [
    highlightRow(A_ID, ANCHOR_A1, "hl-scope-a1"),
    highlightRow(A_ID, ANCHOR_A2, "hl-scope-a2"),
    highlightRow(B_ID, ANCHOR_B1, "hl-scope-b1"),
  ],
};

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

/** Reload-boot the app (the schema-declaring reload), seed the corpus, and
 * leave the browser on the library. */
async function seedCorpus(page: Page, rows: SeedRows = CORPUS_ROWS): Promise<void> {
  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();
  await expect(page.getByText("Getting started with Keepbook").first()).toBeVisible();
  await seedRows(page, rows);
}

test.describe("issue #76 — the per-article review scope", () => {
  test("(a) the drawer's Review-highlights entry navigates to the scoped review", async ({
    page,
  }) => {
    await seedCorpus(page);

    // The zero gate: a fixture article stores no highlights — the drawer
    // carries no review entry (hidden at 0, one entry point per surface).
    await page.goto(`${BASE}/#/article/essay-long-form`);
    await page.getByRole("button", { name: /^Highlights and notes/ }).click({ timeout: 10_000 });
    await expect(page.locator("dialog.annotations-drawer")).toBeVisible();
    await expect(
      page.locator("dialog.annotations-drawer").getByRole("link", { name: "Open in Notebook" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close highlights and notes" }).click();

    await page.goto(`${BASE}/#/article/${A_ID}`);
    await expect(page.getByRole("heading", { level: 1, name: TITLE_A })).toBeVisible({
      timeout: 10_000,
    });

    // Open the annotations drawer (the header trigger) — the entry lives
    // next to "Export highlights" and is visible at ≥ 1 highlight (the
    // drawer keeps its highlight-specific gate; issue #210 renames the
    // link to the destination vocabulary).
    await page.getByRole("button", { name: /^Highlights and notes/ }).click();
    const reviewEntry = page
      .locator("dialog.annotations-drawer")
      .getByRole("link", { name: "Open in Notebook" });
    await expect(reviewEntry).toBeVisible();

    await reviewEntry.click();
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(new RegExp(`#\\/notebook\\?article=${A_ID}$`));
  });

  test("(b) the library-row entry carries the count in its accessible name; zero-highlight rows carry none", async ({
    page,
  }) => {
    await seedCorpus(page);
    // LibraryView loads once per mount — reload so the seeded rows join
    // the composite list (the 08-05 openLibrary discipline).
    await page.reload();
    await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible();

    // Issue #245 — the review entry sits in each row's ⋯ menu.
    const rowA = page.locator(".library-row").filter({ hasText: TITLE_A });
    const menuA = await openRowMenu(rowA);
    await expect(
      menuA.getByRole("link", { name: `Review 2 highlights for ${TITLE_A}` }),
    ).toBeVisible();

    // A fixture row stores no highlights — a disabled item, no link.
    const fixtureRow = page
      .locator(".library-row")
      .filter({ hasText: "Getting started with Keepbook" });
    const fixtureMenu = await openRowMenu(fixtureRow);
    await expect(fixtureMenu.getByRole("link", { name: /Review \d+ highlights? for/ })).toHaveCount(
      0,
    );
    await expect(fixtureMenu.getByRole("button", { name: /^No highlights for/ })).toBeDisabled();

    await (
      await openRowMenu(rowA)
    )
      .getByRole("link", { name: `Review 2 highlights for ${TITLE_A}` })
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page).toHaveURL(new RegExp(`#\\/notebook\\?article=${A_ID}$`));
  });

  test("(c) scoped: the chip replaces the combobox, the article sort hides, rows narrow", async ({
    page,
  }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook?article=${A_ID}`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();

    // One slot, two states: the combobox is gone; the chip names the scope.
    await expect(page.locator("#review-article-filter")).toHaveCount(0);
    const chip = page.locator(".review-scope-chip");
    await expect(chip).toContainText(TITLE_A);

    // The "article" sort option is absent while scoped (Date + Position stay).
    const sortTexts = await page.locator("#review-sort option").allTextContents();
    expect(sortTexts).toEqual(["Date", "Position"]);

    // Only the scoped article's rows render (2 of A's, none of B's).
    await expect(page.locator(".review-row")).toHaveCount(2);
    await expect(page.getByRole("heading", { level: 2, name: TITLE_B, exact: true })).toHaveCount(
      0,
    );
  });

  test("(d) chip clear navigates unscoped; browser-Back returns to the scoped URL", async ({
    page,
  }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook?article=${A_ID}`);
    await expect(page.locator(".review-scope-chip")).toBeVisible();

    await page.getByRole("button", { name: "Show annotations from all articles" }).click();
    await expect(page).toHaveURL(new RegExp(/#\/notebook$/));
    await expect(page.locator("#review-article-filter")).toBeVisible();
    await expect(page.locator(".review-row")).toHaveCount(3);

    // The clear pushed a history entry — Back lands on the scoped URL.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`#\\/notebook\\?article=${A_ID}$`));
    await expect(page.locator(".review-scope-chip")).toBeVisible();
  });

  test("(e) a scoped URL survives a reload (addressable state)", async ({ page }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook?article=${B_ID}`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(page.locator(".review-scope-chip")).toContainText(TITLE_B);

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(page.locator(".review-scope-chip")).toContainText(TITLE_B);
    await expect(page.locator(".review-row")).toHaveCount(1);
  });

  test("(f) a scope that outlives its article: the deleted chip + kept orphan rows", async ({
    page,
  }) => {
    // Highlights whose articleId was never in the library render as honest
    // orphans; the scoped URL still resolves to them (never dropped).
    await seedCorpus(page, {
      articles: [ARTICLE_A],
      highlights: [
        highlightRow(A_ID, ANCHOR_A1, "hl-scope-a1"),
        highlightRow("ghost-article", ANCHOR_B1, "hl-scope-ghost"),
      ],
    });

    await page.goto(`${BASE}/#/notebook?article=ghost-article`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(page.locator(".review-scope-chip")).toContainText("(deleted article)");
    // The orphan row survives in the never-drop tail, badged honestly.
    await expect(page.locator(".review-row")).toHaveCount(1);
    await expect(page.locator(".review-badge-orphan")).toHaveText("Article missing");
  });

  test("(g) a vanished scope with zero rows: the calm empty state + back-to-all", async ({
    page,
  }) => {
    await seedCorpus(page);

    await page.goto(`${BASE}/#/notebook?article=never-was`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(page.locator(".review-scope-chip")).toContainText("(deleted article)");
    await expect(page.locator(".review-row")).toHaveCount(0);
    await expect(page.locator(".review-scope-empty")).toContainText("no annotations remain");

    await page.getByRole("link", { name: "Show all annotations" }).click();
    await expect(page).toHaveURL(new RegExp(/#\/notebook$/));
    await expect(page.locator(".review-row")).toHaveCount(3);
  });
});

// ── Issue #107 — the unscoped article slot's searchable picker ──────────────
// The native all-articles <select> stopgap (shipped by #76 "until #75's
// TagPicker lands") becomes the searchable ArticlePicker: the browse list
// shows ONLY articles with highlights (count-desc, visible counts), search
// finds every article including zero-highlight ones, and a pick navigates
// into the URL scope — the chip takes over (one slot, two states), Back
// returns unscoped.
test.describe("issue #107 — the unscoped article picker", () => {
  test("browse shows highlighted-only with counts; picking navigates into the scope; Back returns", async ({
    page,
  }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();

    await page.locator("#review-article-filter").click();
    const suggestions = page.locator(".article-picker-suggestions");
    // Exactly the two highlighted articles, count-desc, counts visible —
    // the zero-highlight fixture row is noise and stays out of the browse
    // list.
    await expect(suggestions.getByRole("option")).toHaveCount(2);
    await expect(
      suggestions.getByRole("option", {
        name: `${TITLE_A} 2 annotations`,
      }),
    ).toBeVisible();
    await expect(
      suggestions.getByRole("option", { name: `${TITLE_B} 1 annotation` }),
    ).toBeVisible();
    await expect(suggestions.getByText("Getting started with Keepbook")).toHaveCount(0);

    // Picking IS scoping: Enter commits the active (head) suggestion —
    // the URL lands scoped, the chip takes over the slot, and only A's
    // rows render. Back returns to the unscoped picker.
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`#\\/notebook\\?article=${A_ID}$`));
    await expect(page.locator(".review-scope-chip")).toContainText(TITLE_A);
    await expect(page.locator(".review-row")).toHaveCount(2);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(/#\/notebook$/));
    await expect(page.locator("#review-article-filter")).toBeVisible();
    await expect(page.locator(".review-scope-chip")).toHaveCount(0);
  });

  test("search finds a zero-highlight article; scoping to it renders the honest zero", async ({
    page,
  }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();

    const input = page.locator("#review-article-filter");
    await input.click();
    await input.fill("Getting started");
    const suggestions = page.locator(".article-picker-suggestions");
    // The zero-highlight fixture IS findable by search — with its honest 0.
    await expect(
      suggestions.getByRole("option", {
        name: "Getting started with Keepbook 0 annotations",
      }),
    ).toBeVisible();

    await input.press("Enter");
    await expect(page).toHaveURL(new RegExp(`#\\/notebook\\?article=getting-started$`));
    await expect(page.locator(".review-scope-chip")).toContainText("Getting started with Keepbook");
    // The scoped article exists but carries no highlights — zero rows, and
    // the filters-miss state stays honest (never a silent full list).
    await expect(page.locator(".review-row")).toHaveCount(0);
    await expect(page.getByText("No annotations match these filters.")).toBeVisible();
  });

  test("an unmatched search renders the calm no-match line; Escape stays a calm no-op", async ({
    page,
  }) => {
    await seedCorpus(page);
    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();

    const input = page.locator("#review-article-filter");
    await input.click();
    await input.fill("zzz-no-such-article");
    const suggestions = page.locator(".article-picker-suggestions");
    await expect(suggestions.getByText("No articles match “zzz-no-such-article”")).toBeVisible();
    await expect(suggestions.getByRole("option")).toHaveCount(1);

    // Escape does nothing here (no modal, no hijack): the route holds, the
    // input keeps focus (the panel-keyboard calm-no-op contract).
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(/#\/notebook$/));
    await expect(input).toBeFocused();
  });
});

test("Clear filters removes article scope and confidence while keeping the chosen sort", async ({
  page,
}) => {
  await seedCorpus(page);
  await page.goto(`${BASE}/#/notebook?article=${A_ID}`);
  await page.getByLabel("Sort", { exact: true }).selectOption("position");
  await page.getByLabel("Placement").selectOption("orphan");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/#\/notebook$/);
  await expect(page.getByRole("combobox", { name: "Article", exact: true })).toHaveValue("");
  await expect(page.getByLabel("Placement")).toHaveValue("all");
  await expect(page.getByLabel("Sort", { exact: true })).toHaveValue("position");
  await expect(page.locator(".review-row")).toHaveCount(3);
});
