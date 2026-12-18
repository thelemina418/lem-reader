// tests/e2e/chrome/back-nav.spec.ts
// POLISH-05 / D13-15 — the standardized "Back to library" affordance,
// proven in the article header across all 3 engines, alongside the
// Highlights shell-navigation alternative (plain test() inherits the matrix):
//
//   (a) in-app return from an article — library → article → Back →
//       history.back() lands on the library at exactly "#/"
//   (b) deep-link fallback — a FRESH context goto of a fixture article
//       (no in-app history; App's hasAppHistory flag is false) → Back
//       assigns the literal "#/" route → library visible AND the page never
//       navigated away from the app origin (Pitfall 7 — history.back() on a
//       deep-link tab would exit the app; the fallback makes that
//       unreachable)
//   (c) Highlights — no Back control; shell Library navigation returns
//       to the library, with Clear filters confined to the filter area
//   (d) keyboard — the control is a role=button with accessible name
//       "Back to library", Tab-reachable from the page top in DOM order
//       (chromium + firefox; webkit skips links/buttons in sequential
//       navigation — the 09-06 stacked-modal engine-divergence precedent,
//       degraded to focusability + Enter activation there) and Enter-
//       activatable on every engine
//
// Harness discipline: no DB wipe needed (the fixture corpus is app-bundled
// and the library rows mount without seeding — the open-every-fixture
// precedent); image stub keeps loads deterministic; no fixed sleeps for
// load-bearing assertions (toBeVisible auto-waiting only — Pitfall 8).
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { LIBRARY_HEADING } from "../_library";

const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
});

/**
 * The shared back affordance (role + accessible name — the a11y contract).
 * The article retains "Back to library"; Highlights uses shell navigation.
 */
function backToLibrary(page: Page, name = "Back to library") {
  return page.getByRole("button", { name });
}

/** The library's byte-stable h1 (the arrival proof for every case). */
function libraryHeading(page: Page) {
  return page.getByRole("heading", { level: 1, name: LIBRARY_HEADING });
}

/**
 * Keyboard-order proof, engine-honest (the a11y.spec.ts 09-06 precedent):
 * chromium + firefox follow DOM order in sequential navigation, so the
 * Tab-walk asserts there. WebKit's default sequential navigation skips
 * links/buttons (Safari form-controls-only), so on webkit the claim
 * degrades to programmatic focusability + Enter activation (asserted
 * separately on every engine).
 */
function tabOrderFollowsDom(): boolean {
  return test.info().project.name !== "webkit";
}

/** Press Tab up to maxPresses times from the current focus until the
 *  active element matches selector. Returns true when the walk landed. */
async function tabWalkUntil(
  page: Page,
  targetSelector: string,
  maxPresses: number,
): Promise<boolean> {
  for (let i = 0; i < maxPresses; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(60);
    const matched = await page.evaluate(
      (s) => document.activeElement?.matches(s) ?? false,
      targetSelector,
    );
    if (matched) return true;
  }
  return false;
}

test("(a) in-app: library → article → Back to library returns to the library at #/", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/`);
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });

  // Open an article through its library row (a real in-app navigation that
  // pushes a history entry and flips App's hasAppHistory flag).
  await page.locator(".library-list a[href^='#/article/']").first().click();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(LIBRARY_HEADING);
  await expect(backToLibrary(page)).toBeVisible();

  // history.back() → the prior "#/" entry; the router swaps to the library.
  await backToLibrary(page).click();
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/#\/$/);
});

test("(b) deep link: fresh article URL → Back to library lands at #/ without leaving the app", async ({
  page,
}) => {
  const appOrigin = new URL(BASE).origin;
  // Fresh context direct goto — no prior in-app entry (hasAppHistory false).
  await page.goto(`${BASE}/#/article/essay-long-form`);
  await expect(backToLibrary(page)).toBeVisible({ timeout: 10_000 });

  await backToLibrary(page).click();
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });

  // The fallback assigned the literal "#/" route (parseHash → list)…
  const hash = await page.evaluate(() => window.location.hash);
  expect(hash).toBe("#/");
  // …and the page NEVER navigated away from the app origin (Pitfall 7).
  expect(new URL(page.url()).origin).toBe(appOrigin);
});

test("(c) Highlights uses shell navigation instead of a Back control", async ({ page }) => {
  await page.goto(`${BASE}/#/notebook`);
  await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Library" })
    .click();
  await expect(libraryHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/$/);
});

test("(d) keyboard: Back to library is Tab-reachable from the article top and Enter-activatable", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/`);
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });
  await page.locator(".library-list a[href^='#/article/']").first().click();
  await expect(backToLibrary(page)).toBeVisible({ timeout: 10_000 });

  // The control's identity contract: role button + accessible name.
  await expect(backToLibrary(page)).toHaveAttribute("type", "button");

  // Tab from the page top (the skip link is the FIRST focusable in DOM
  // order — App.tsx) walks the app-header controls and reaches the back
  // affordance at the article header start, in DOM order. Chromium +
  // firefox only (webkit sequential-nav divergence — see header comment).
  if (tabOrderFollowsDom()) {
    await page.locator("a.skip-link").focus();
    await expect(page.locator("a.skip-link")).toBeFocused();
    // Plan 18-03 adjacency sweep (Rule 1 — stale budget, pre-existing from
    // 18-02): the walk cap was calibrated to the pre-18-02 four-button
    // article-scoped header; D18-02's locked 5th button (contents, FIRST in
    // the group) inserted one focusable. Issue #121 then inserted the
    // Discover destination between Library and Highlights in the primary
    // nav, so DOM order to the back affordance is now skip-link → wordmark
    // → Library → Discover → Highlights → contents → tags → annotations →
    // mode → gear → back-to-library = 10 presses. Spec #68 (#70) then put the
    // Correction view toggle beside the mode toggle: 11 presses. The assertion's contract
    // (Tab-reachability in DOM order within a bounded walk) is unchanged —
    // only the bound tracks the sanctioned anatomy. The unsupported-speech
    // notice adds one dismiss button before the article when it is present.
    // The reader-band critique moved the read-aloud entry into the band (a
    // Read aloud tool beside the tags trigger) where speech is available:
    // one more stop before the article. Issue #212 moved every reading tool
    // into the reader bar AFTER the back affordance (skip link → wordmark →
    // destinations → back), so the walk is shorter now; the bound stays an
    // upper limit.
    const readAloudToolStops = await page.locator(".reader-bar .readaloud-trigger").count();
    const speechNoticeStops = await page
      .getByRole("complementary", { name: "Read-aloud availability" })
      .getByRole("button", { name: "Dismiss", exact: true })
      .count();
    expect(
      await tabWalkUntil(
        page,
        "button.back-to-library",
        11 + speechNoticeStops + readAloudToolStops,
      ),
      "Tab from the skip link must reach Back to library in DOM order",
    ).toBe(true);
    // Enter while focused → history.back() (the in-app path) → library.
    await page.keyboard.press("Enter");
    await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/#\/$/);
  } else {
    // webkit: programmatic focusability + Enter activation carry the claim.
    await backToLibrary(page).focus();
    await expect(backToLibrary(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/#\/$/);
  }
});

// Plan 14-04 Task 2 — strengthen-only addition (D14-13/D14-14): view
// switches are replaceState, so the library's single history entry carries
// the switched-to view URL. Back from an article must return to the
// SWITCHED-TO view — never an intermediate view entry (views are
// state-within-destination, not destinations).
test("(e) view-route: library → switcher view → article → Back returns to the library at the switched-to view URL", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/`);
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });

  // Switch views via the switcher (replaceState — the in-app gesture; All
  // holds the whole fixture corpus).
  await page.getByRole("link", { name: /^All \(\d+\)/ }).click();
  await expect(page).toHaveURL(/#\/all$/);

  // Open an article through its library row (a real destination PUSH).
  await page.locator(".library-list a[href^='#/article/']").first().click();
  await expect(backToLibrary(page)).toBeVisible({ timeout: 10_000 });

  // Back → the library at #/all (the entry the reader actually left),
  // with the All view's aria-current in place.
  await backToLibrary(page).click();
  await expect(libraryHeading(page)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/#\/all$/);
  await expect(page.locator(".view-switcher a[aria-current='page']")).toHaveAttribute(
    "href",
    "#/all",
  );
});
