// tests/e2e/chrome/shell-nav.spec.ts
// Plan 15-02 — the persistent application shell (D15-01/D15-02): a
// nav.shell-nav[aria-label="Primary"] with up to four text links (Library →
// #/, Discover → #/feed (issue #121), Highlights → #/notebook, and
// the data-driven Read destination added by decision #68 / issue #82 —
// D15-08 revised) inside the existing 48px app-header on ALL destinations,
// the brand link home (D15-05), the ModeToggle joining the articleMounted
// gate (D15-15), and the ≤639px wordmark collapse + narrow tuning
// (D15-17).
//
// The Read link's FULL behavior (appear/use/roll/hide, aria-current,
// row-budget sweep) lives in read-nav.spec.ts; this file pins the
// fresh-library baseline: with no unfinished target the Read link is
// hidden ENTIRELY, so a wiped library shows exactly three links.
//
// Requirements owned by this file:
//   - NAV-01 — direct Library ↔ Highlights navigation through the shell
//   - NAV-02 — brand as the predictable home (#/ All view)
//   - NAV-05 — reading-only controls gated, global prefs (gear) everywhere
//
// Task 3 (this revision): the six real test groups extending the Wave-0
// sentinel (which stays as the harness proof — the 04-02 precedent: a REAL
// passing sentinel, NOT test.todo). Plain test() blocks inherit the
// 3-engine matrix (chromium/firefox/webkit) from playwright.config.ts; the
// 3-engine run lands at Plan 15-04's matrix task.
//
// Harness reuse (REUSE-DO-NOT-FORK): BASE + wipeDatabase + FIXTURES from
// ../annotations/_fixtures (the shared e2e discipline — deterministic
// first-run state + image stub; the fixture corpus is app-bundled, so
// #/article/FIXTURES[0] opens without seeding — the back-nav precedent).
//
// Selector discipline: query by role/name (getByRole) — never by CSS class
// for identity assertions. Two sanctioned exceptions, both mirroring existing
// precedent: the geometry group reads .app-header measurements via
// page.evaluate (header-geometry.spec.ts evaluate-geometry style — layout
// truth is not role-queryable), and the collapse-safety Tab walk matches the
// active element by its rendered text "Keepbook" (the brand's accessible
// name IS its text — D15-10) plus its href, never a class hook.
import { test, expect, type Page } from "@playwright/test";
import { BASE, wipeDatabase, FIXTURES } from "../annotations/_fixtures";
import { LIBRARY_HEADING } from "../_library";

/** The persistent shell destination nav (the a11y landmark contract). */
function primaryNav(page: Page) {
  return page.getByRole("navigation", { name: "Primary" });
}

/** The shell Highlights link scoped inside the Primary nav (role + name +
 *  landmark scoping — unambiguous against any content link). */
function shellHighlightsLink(page: Page) {
  return primaryNav(page).getByRole("link", { name: "Notebook" });
}

/**
 * The brand link. exact:true pins the accessible name to the FULL string
 * "Keepbook" (D15-10 — no aria-label, no "home" suffix); resolving at all
 * in strict mode IS the exact-name assertion.
 */
function brandLink(page: Page) {
  return page.getByRole("link", { name: "Keepbook", exact: true });
}

/** The 320×640 narrow-phone cell (POLISH-07 / the D13-13 reference family). */
const NARROW = { width: 320, height: 640 } as const;

/**
 * Engine-honest Tab-walk gate (the back-nav.spec.ts 09-06 precedent):
 * chromium + firefox follow DOM order in sequential navigation. WebKit's
 * default sequential navigation skips links (Safari form-controls-only), so
 * the collapse-safety claim degrades to programmatic focusability + Enter
 * activation there (asserted in the same test).
 */
function tabOrderFollowsDom(): boolean {
  return test.info().project.name !== "webkit";
}

/**
 * Press Tab up to maxPresses times until the active element is the brand
 * link — matched by href "#/" AND rendered text "Keepbook" (the Library
 * link shares the href but not the name). Returns true when the walk landed.
 */
async function tabWalkToBrand(page: Page, maxPresses: number): Promise<boolean> {
  for (let i = 0; i < maxPresses; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(60);
    const matched = await page.evaluate(() => {
      const el = document.activeElement;
      return (
        el instanceof HTMLAnchorElement &&
        el.getAttribute("href") === "#/" &&
        el.textContent?.trim() === "Keepbook"
      );
    });
    if (matched) return true;
  }
  return false;
}

test.describe("shell nav (15-02 — NAV-01/NAV-02/NAV-05)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  test("sentinel: harness wires up (library h1 renders)", async ({ page }) => {
    await page.goto(`${BASE}/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  });

  // (1) Persistent shell — D15-02: one shell, one rule. The Primary nav and
  // its text links render on every destination. D15-08 (revised by decision
  // #68): exactly FOUR text links when an unfinished resume target exists;
  // the data-driven Read link is hidden ENTIRELY otherwise (no disabled
  // state, no library fallback). A wiped library has no target → exactly
  // three links (Library, Discover — issue #121, Highlights) on every
  // destination, and parking in the reader with no saved location does not
  // conjure one (destination links are text links at every width — D15-17).
  test("(1) Primary nav renders Library + Feed + Notebook (exactly 3 links, no target) on all destinations", async ({
    page,
  }) => {
    for (const url of [
      `${BASE}/`,
      `${BASE}/#/feed`,
      `${BASE}/#/notebook`,
      `${BASE}/#/article/${FIXTURES[0]}`,
    ]) {
      await page.goto(url);
      const nav = primaryNav(page);
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("link", { name: "Library" })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Feed" })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Notebook" })).toBeVisible();
      // Issue #82 — no unfinished target on a wiped library: the Read
      // destination is absent, never disabled.
      await expect(nav.getByRole("link", { name: "Continue reading" })).toHaveCount(0);
      await expect(
        nav.getByRole("link"),
        "D15-08 — exactly three destination links with no resume target",
      ).toHaveCount(3);
    }
  });

  // (2) aria-current discipline — D15-09: exactly one shell-nav link carries
  // aria-current="page", matching the ACTIVE destination. ANY list view is
  // the Library destination (#/ AND #/finished); #/feed is the Discover
  // destination (issue #121); #/notebook reverses the polarity; the
  // Reader carries neither. The brand link NEVER carries the attribute —
  // its semantic role is app-home, not a destination.
  test("(2) aria-current follows the destination; the brand never carries it", async ({ page }) => {
    const library = primaryNav(page).getByRole("link", { name: "Library" });
    const discover = primaryNav(page).getByRole("link", { name: "Feed" });
    const highlights = shellHighlightsLink(page);

    // ANY list view = the Library destination.
    for (const url of [`${BASE}/`, `${BASE}/#/finished`]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
      await expect(library).toHaveAttribute("aria-current", "page");
      expect(await discover.getAttribute("aria-current")).toBeNull();
      expect(await highlights.getAttribute("aria-current")).toBeNull();
    }

    // The Discover destination (issue #121) carries its own polarity.
    await page.goto(`${BASE}/#/feed`);
    await expect(page.getByRole("heading", { level: 1, name: "Feed" })).toBeVisible();
    await expect(discover).toHaveAttribute("aria-current", "page");
    expect(await library.getAttribute("aria-current")).toBeNull();
    expect(await highlights.getAttribute("aria-current")).toBeNull();

    // The Highlights destination reverses the polarity.
    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(highlights).toHaveAttribute("aria-current", "page");
    expect(await library.getAttribute("aria-current")).toBeNull();
    expect(await discover.getAttribute("aria-current")).toBeNull();

    // In the Reader NEITHER destination link is current.
    await page.goto(`${BASE}/#/article/${FIXTURES[0]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await library.getAttribute("aria-current")).toBeNull();
    expect(await discover.getAttribute("aria-current")).toBeNull();
    expect(await highlights.getAttribute("aria-current")).toBeNull();

    // D15-09 — the brand link carries no aria-current on ANY destination.
    const brand = brandLink(page);
    for (const url of [
      `${BASE}/`,
      `${BASE}/#/feed`,
      `${BASE}/#/notebook`,
      `${BASE}/#/article/${FIXTURES[0]}`,
    ]) {
      await page.goto(url);
      expect(await brand.getAttribute("aria-current")).toBeNull();
    }
  });

  // (3) Brand home — NAV-02/D15-05: the brand link's href is the FIXED
  // literal #/ (never view-tracking), so activation from the reader lands
  // the All view. Resolving the exact:true locator IS the D15-10 exact-name
  // assertion ("Keepbook", no "home" suffix).
  test("(3) brand link 'Keepbook' returns to the #/ All view from the reader", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURES[0]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await brandLink(page).click();

    await expect(page).toHaveURL(/#\/$/);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  });

  // (4) Gating — NAV-05/D15-15/D15-16: the mode toggle renders ONLY when an
  // article is mounted; the gear renders on every destination. Count-zero +
  // contrast-leg pattern (the route-entry (e) discipline): each count-zero
  // is gated on the destination h1 first (never a pre-mount false zero),
  // and the SAME name regex matches in the reader to prove the selector.
  test("(4) mode toggle renders only in the reader; the gear renders on every destination", async ({
    page,
  }) => {
    const modeToggle = page.getByRole("button", { name: "Paginated reading" });
    const gear = page.getByRole("button", { name: "Reading settings" });

    // Count-zero on Library + Highlights, h1-gated (articleMounted gate).
    await page.goto(`${BASE}/`);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    await expect(modeToggle).toHaveCount(0);
    await expect(gear).toBeVisible();

    await page.goto(`${BASE}/#/notebook`);
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    await expect(modeToggle).toHaveCount(0);
    await expect(gear).toBeVisible();

    // Contrast leg: the regex matches in the reader — the zero-counts above
    // pin the gating, not a bad selector. The gear stays visible (D15-16).
    await page.goto(`${BASE}/#/article/${FIXTURES[0]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(modeToggle).toBeVisible();
    await expect(gear).toBeVisible();
  });

  // (5) 320×640 geometry — POLISH-07 assist / Pitfall 1: on the article
  // view (the WORST case — [brand][nav] + [tags][annotations][mode][gear]
  // compete for one row) the header neither wraps nor overflows. The 48px
  // min-height is byte-stable regression surface; this asserts the row
  // holds via scrollHeight/scrollWidth (the header-geometry evaluate style).
  //
  // Plan 15-04 strengthening (strengthen-only — the audit's adjacent
  // geometry, the 15-02 silent-overlap lesson): scrollWidth cannot see a
  // deficit that manifests as the two flex groups OVERLAPPING each other
  // (the 14.2px 15-02 trap — .header-start's min-width: 0 let it shrink
  // below content). Pin the row's spatial truth directly: .header-controls
  // fits within the row's content box, and the two groups never overlap
  // (start's right edge ≤ controls' left edge). Measured slack at the
  // tightest cell: 10px between groups on all three engines (15-04).
  //
  // Issue #212 — the reading tools moved to the reader bar, so the Reader's
  // tightest row is the bar now: the same one-row truths are pinned on it
  // (its start group — back, title, pencil — against its tools).
  test("(5) 320×640 reader bar: one row — no wrap, no horizontal overflow", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURES[0]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.setViewportSize({ width: NARROW.width, height: NARROW.height });

    const geom = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".reader-bar");
      const start = document.querySelector<HTMLElement>(".reader-bar-start");
      const controls = document.querySelector<HTMLElement>(".reader-bar-tools");
      if (!header || !start || !controls) return null;
      return {
        scrollHeight: header.scrollHeight,
        clientHeight: header.clientHeight,
        scrollWidth: header.scrollWidth,
        clientWidth: header.clientWidth,
        rowLeft: header.getBoundingClientRect().left,
        rowRight: header.getBoundingClientRect().right,
        startRight: start.getBoundingClientRect().right,
        controlsLeft: controls.getBoundingClientRect().left,
        controlsRight: controls.getBoundingClientRect().right,
      };
    });
    expect(geom, ".reader-bar must be mounted").not.toBeNull();
    expect(
      geom!.scrollHeight,
      `header must not wrap at 320×640 (scrollHeight ${geom!.scrollHeight} vs clientHeight ${geom!.clientHeight})`,
    ).toBeLessThanOrEqual(geom!.clientHeight + 1);
    expect(
      geom!.scrollWidth,
      `header must not overflow horizontally at 320×640 (scrollWidth ${geom!.scrollWidth} vs clientWidth ${geom!.clientWidth})`,
    ).toBeLessThanOrEqual(geom!.clientWidth + 1);
    // Strengthened (15-04): the control cluster fits inside the row's
    // content box — a deficit can no longer hide as silent overlap.
    expect(
      geom!.controlsRight,
      `.header-controls must fit within the row at 320×640 (right ${geom!.controlsRight} vs row ${geom!.rowRight})`,
    ).toBeLessThanOrEqual(geom!.rowRight + 0.5);
    expect(
      geom!.controlsLeft,
      `.header-controls must start inside the row at 320×640 (left ${geom!.controlsLeft} vs row ${geom!.rowLeft})`,
    ).toBeGreaterThanOrEqual(geom!.rowLeft - 0.5);
    // Strengthened (15-04): the two flex groups never overlap (the 15-02
    // silent-overlap trap — flex-shrink: 0 makes a deficit overflow visibly;
    // this pins the spatial separation directly).
    expect(
      geom!.startRight,
      `.header-start must not overlap .header-controls at 320×640 (start right ${geom!.startRight} vs controls left ${geom!.controlsLeft})`,
    ).toBeLessThanOrEqual(geom!.controlsLeft + 0.5);
  });

  // (6) Collapse safety — Pitfall 9: the ≤639px wordmark is visually hidden
  // via the shipped .visually-hidden CLIP treatment, which keeps it in the
  // accessibility tree AND the tab order. A bounded Tab walk from the
  // document start must reach the collapsed link (display:none /
  // visibility:hidden would remove it — the exact failure mode this pins).
  test("(6) collapsed wordmark stays keyboard reachable at 320×640", async ({ page }) => {
    await page.setViewportSize({ width: NARROW.width, height: NARROW.height });
    // Issue #81 rot inventory — deterministic walk start. The wipe's
    // goto(`#/`) leaves this article goto a SAME-DOCUMENT navigation: the
    // hashchange flips hasAppHistory warm and the h1 destination focus can
    // park focus mid-document (an engine timing race, observed on
    // firefox), and firefox's sequential navigation then continues from
    // that position — skipping the shell, so the walk never represents
    // "from the document start". A REAL load (about:blank detach) mounts
    // cold with focus at the document start on every engine — the reader
    // scenario the claim describes (open article, first Tab reaches the
    // skip link, second the collapsed brand).
    await page.goto("about:blank");
    await page.goto(`${BASE}/#/article/${FIXTURES[0]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    if (tabOrderFollowsDom()) {
      // The skip link is the first focusable in DOM order, the brand the
      // second — a short bounded walk must land on it as activeElement.
      expect(
        await tabWalkToBrand(page, 8),
        "Tab from the document start must reach the collapsed 'Keepbook' link",
      ).toBe(true);
    } else {
      // webkit sequential-nav divergence (the back-nav (d) 09-06 precedent):
      // programmatic focusability + Enter activation carry the claim —
      // focus lands on the collapsed link and activation navigates home.
      const brand = brandLink(page);
      await brand.focus();
      await expect(brand).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/#\/$/);
      await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
    }
  });

  // (7) Issue #19 — the narrow destination Menu. Below 800px (#167) the Primary
  // nav's destinations sit behind one disclosure button: it opens a panel
  // under the band (out of flow — the 48px row and the page width never
  // change), announces the current destination, closes on Escape with
  // focus back on the trigger, and activating a destination navigates and
  // closes it.
  test("(7) 320×640 Menu disclosure: opens in-viewport, Escape returns focus, a link navigates", async ({
    page,
  }) => {
    await page.setViewportSize({ width: NARROW.width, height: NARROW.height });
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const menu = primaryNav(page).getByRole("button", { name: "Menu" });
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(shellHighlightsLink(page)).toBeHidden();

    await menu.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    const library = primaryNav(page).getByRole("link", { name: "Library" });
    await expect(library).toBeVisible();
    await expect(library).toHaveAttribute("aria-current", "page");

    const geom = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".app-header")!;
      const list = document.querySelector<HTMLElement>(".shell-nav-list")!;
      const r = list.getBoundingClientRect();
      return {
        headerHeight: header.getBoundingClientRect().height,
        listLeft: r.left,
        listRight: r.right,
        listTop: r.top,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
      };
    });
    expect(geom.headerHeight, "the band stays 48px with the Menu open").toBe(48);
    expect(geom.listTop, "the panel drops under the band").toBeGreaterThanOrEqual(47.5);
    expect(geom.listLeft).toBeGreaterThanOrEqual(-0.5);
    expect(geom.listRight, "the panel fits the 320px viewport").toBeLessThanOrEqual(320.5);
    expect(geom.docScrollWidth, "no horizontal page scroll").toBeLessThanOrEqual(
      geom.docClientWidth,
    );

    await library.focus();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();

    await menu.click();
    await primaryNav(page).getByRole("link", { name: "Feed" }).click();
    await expect(page).toHaveURL(/#\/feed$/);
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  });
});
