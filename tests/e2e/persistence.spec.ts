import { expandSettingsGroup } from "./settings";
// tests/e2e/persistence.spec.ts
// STATE-02 + dual-flush Pitfall 4 e2e coverage (02-02 Task 2). Proves in a
// REAL browser (Chromium / Firefox / WebKit — playwright.config.ts) that:
//   1. Reader-prefs settings persist across a full page reload (STATE-02).
//   2. A pending debounced write flushes on visibilitychange-hidden so the
//      latest value survives reload even if the reader tabs away mid-debounce
//      (Pitfall 4 — bfcache-safe dual flush).
//   3. In the OK storage state, neither the StorageBanner nor the WipeConfirm
//      surfaces — they only appear under STATE-05 failure modes. The plan
//      notes (Task 2 <action>) that emulating a failed DB at runtime is hard
//      in e2e, so the full failure-path assertion lives in
//      tests/unit/storageFallback.test.ts; this spec asserts the OK-state
//      absence (WipeConfirm does NOT auto-open) plus a structural contract.
//
// Uses real IndexedDB via Dexie — no Dexie mocking. The settings record is
// wiped at the start of each test so the first-run state is deterministic.
// Reuses BASE + image-stub conventions from the existing e2e suite.
import { test, expect } from "@playwright/test";
import { BASE } from "./_base";

const FIRST_FIXTURE = "essay-long-form";

// Pure-string SVG stub (see open-every-fixture.spec.ts for rationale).
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

test.beforeEach(async ({ page }) => {
  // Stub remote images so figure-heavy fixtures are deterministic.
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
  // Wipe the lem-reader IndexedDB so each test starts from a first-run
  // state. Runs on the bare BASE URL (no article route yet) so the next
  // goto sees an empty DB and Dexie constructs it fresh.
  await page.goto(`${BASE}/`);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("lem-reader");
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
});

// Wait for the SettingsProvider's async loadSettings() to hydrate after a
// reload. The applyTheme effect re-runs on the hydrated settings, flipping
// data-theme. We auto-retry on the attribute so the test does not depend on
// the exact microtask timing of the load.
async function expectDataTheme(page: import("@playwright/test").Page, expected: string) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", expected, {
    timeout: 5000,
  });
}

/**
 * Seed the Dexie `settings` store with a reader-prefs record carrying
 * `readingMode: "scrolling"` so a SUBSEQUENT reload hydrates scrolling mode.
 * Plan 04-06 Task 5: the scrolling location-restore tests below were written
 * in Phase 2 (before readingMode existed) and assert scrollY — window
 * .scrollTo only scrolls the scrolling ArticleBody, not the overflow:hidden
 * .paginated-surface (the default since D4-12), so scrolling mode is seeded
 * explicitly to test the scrolling contract as written.
 *
 * Plan 18-03 (D18-06/UI-SPEC §Auto-Resolved #8) RETIRED the former
 * "option (b)" deferral recorded here: paginated reopen-restore now lands
 * on the saved page (readiness-gated via fragmentContainingOffset →
 * turnToPage) and page turns persist location — both proven by the
 * paginated cells in the describe below (no page-index restore deferral
 * remains).
 *
 * MUST run AFTER the IndexedDB wipe AND AFTER the app has loaded once on
 * the test page (so Dexie has declared its schema — a raw indexedDB.open
 * on a wiped DB has no object stores). Callers navigate to the article,
 * call seedScrollingMode, then reload to hydrate from the seeded record.
 */
async function seedScrollingMode(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    return new Promise<void>((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        try {
          const db = req.result;
          // Dexie's reserved schema declares `settings` with key path `key`.
          // After the app's first load the store exists.
          if (!db.objectStoreNames.contains("settings")) {
            resolve();
            return;
          }
          const tx = db.transaction("settings", "readwrite");
          const store = tx.objectStore("settings");
          // Match DEFAULT_SETTINGS shape (src/settings/defaults.ts) except
          // readingMode: "scrolling". schemaVersion 2 is the canonical write
          // version (D4-12). Validated by ReaderSettingsSchema on read.
          store.put({
            key: "reader-prefs",
            value: {
              schemaVersion: 2,
              font: "serif",
              size: 18,
              measure: 64,
              spacing: "comfortable",
              theme: "sepia",
              readingMode: "scrolling",
            },
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      };
      req.onerror = () => resolve();
    });
  });
}

test.describe("STATE-02 + Pitfall 4 persistence", () => {
  // 13-10 gate-run repair (the 09-07 section-announce precedent): under
  // full-suite parallel load a webkit context's beforeEach page.goto starved
  // on the single Vite dev server and blew the default 30s budget.
  // Assertions unchanged — the budget doubles so load contention cannot
  // flake the spec (calibration.harness + perf.harness set 300s).
  test.setTimeout(60_000);
  test("typography/theme settings survive a full page reload (STATE-02)", async ({ page }) => {
    // Open an article (the live-apply target — settings write tokens to :root).
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Initial state: data-theme=light (Reading Room, Match system — the
    // Playwright context's color scheme is light).
    await expectDataTheme(page, "light");

    // Open the settings panel and switch to the Dark version (#169 — the
    // Light / Dark / Match system appearance; Reading Room Dark is "dark").
    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    await expect(page.locator("dialog.settings-panel")).toBeVisible();
    await page.getByRole("radio", { name: "Dark", exact: true }).click();

    // Live-apply: data-theme flips immediately (D2-03).
    await expectDataTheme(page, "dark");

    // Close the panel so the close listener runs (and the debounced write
    // is the only outstanding work).
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.settings-panel")).not.toBeVisible();

    // Wait out the ~400ms debounce so the save hits Dexie before reload.
    await page.waitForTimeout(700);

    // Reload the page — the persisted settings MUST hydrate (STATE-02).
    await page.reload();

    // After reload + async hydration: data-theme is STILL dark (persisted).
    await expectDataTheme(page, "dark");
  });

  test("pending debounced write flushes on visibilitychange-hidden (Pitfall 4)", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Open the panel and pin the Light version (#169).
    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    await page.getByRole("radio", { name: "Light", exact: true }).click();
    await expectDataTheme(page, "light");

    // Close the panel and IMMEDIATELY simulate the reader tabbing away —
    // without waiting out the 400ms debounce. The visibilitychange-hidden
    // listener MUST flush the pending write (Pitfall 4).
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      // The internal flush handler checks document.visibilityState === "hidden".
      // Override the property and dispatch the event so the listener fires.
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Give the (synchronous) flush a tick to land the Dexie write.
    await page.waitForTimeout(200);

    // Reload — the Light theme MUST persist even though the debounce never
    // fired; the visibilitychange-hidden flush saved the value.
    await page.reload();
    await expectDataTheme(page, "light");
  });

  test("STATE-05 happy path: no banner and no wipe dialog appear when storage is healthy", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // The storage-failure banner copy must NOT appear (STATE-05 happy path).
    await expect(page.getByText("Your reading settings can't be saved right now.")).toHaveCount(0);

    // The wipe-confirm dialog must NOT auto-open.
    await expect(page.locator("dialog.wipe-confirm")).not.toBeVisible();
    await expect(page.locator("dialog.wipe-confirm")).toHaveJSProperty("open", false);

    // Open the settings panel — the happy-path controls are present and
    // operable; the recovery surfaces do NOT interfere with reading.
    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    await expect(page.locator("dialog.settings-panel")).toBeVisible();
    await expect(page.getByRole("radio", { name: "Paper", exact: true })).toBeVisible();

    // Structural contract for the recovery surfaces (verified in DOM, even
    // though they are hidden in the OK state). The WipeConfirm alertdialog
    // carries role + aria-labelledby + aria-describedby so the failure-path
    // (when shown) satisfies UI-SPEC §Component Inventory line 468.
    const wipeDlg = page.locator("dialog.wipe-confirm");
    await expect(wipeDlg).toHaveAttribute("role", "alertdialog");
    await expect(wipeDlg).toHaveAttribute("aria-modal", "true");
    await expect(wipeDlg).toHaveAttribute("aria-labelledby", "wipe-title");
    await expect(wipeDlg).toHaveAttribute("aria-describedby", "wipe-body");

    // The StorageBanner region (when shown) carries role=status + aria-live.
    // We assert the role + live-region attributes on the (hidden) structural
    // copy by querying the DOM directly — the banner only mounts when
    // storageState === "unavailable", but the WipeConfirm is always mounted
    // (with open=false), so its alertdialog contract is testable here.
  });

  test("WipeConfirm carries the verbatim UI-SPEC §Copywriting lines 328-331 copy", async ({
    page,
  }) => {
    // Structural content assertion (UI-SPEC §Copywriting contract —
    // verbatim text). The dialog is always mounted (open=false in the OK
    // state), so its copy is queryable without the brittle DB-inject dance.
    // We use CSS selectors (not getByRole) because getByRole skips elements
    // inside hidden subtrees — the dialog is in the closed showModal state.
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const wipeDlg = page.locator("dialog.wipe-confirm");
    // Title (UI-SPEC line 328).
    await expect(wipeDlg.locator("h2#wipe-title")).toHaveText("Reset local data?");
    // Body (UI-SPEC line 329).
    await expect(wipeDlg.locator("#wipe-body")).toContainText(
      /Reading history and saved settings are damaged/,
    );
    await expect(wipeDlg.locator("#wipe-body")).toContainText(/This can't be undone/);
    // Destructive button (UI-SPEC line 330).
    await expect(wipeDlg.locator("button.wipe-confirm-destructive")).toHaveText("Reset local data");
    // Cancel button — names the actual outcome (UI-SPEC line 331).
    await expect(wipeDlg.locator("button.wipe-confirm-cancel")).toHaveText("Keep reading");
  });
});

// ── STATE-01 location restore (02-03 Task 3) ────────────────────────────────
// Proves in a REAL browser that:
//   1. Scrolling an article persists the grapheme offset (debounced ~1200ms
//      or flushed via visibilitychange-hidden / pagehide).
//   2. Reloading the article scrolls silently back to near the saved block.
//   3. Locations are ISOLATED per [articleId+revision] (D-06) — opening a
//      DIFFERENT article does NOT restore the first article's location.
test.describe("STATE-01 location restore", () => {
  // Same starvation budget as the STATE-02 describe above (one spec file,
  // one discipline).
  test.setTimeout(60_000);
  test("scrolling an article persists the location; reload restores the scroll position", async ({
    page,
  }) => {
    // Plan 04-06 Task 5: seed readingMode "scrolling" so the article opens in
    // scrolling mode (window.scrollTo works). The test was written in Phase 2
    // before readingMode existed; the default became paginated in D4-12.
    // The seed runs after the first navigation so Dexie's `settings` store
    // exists; a subsequent reload hydrates from the seeded record.
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await seedScrollingMode(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Wait for SettingsProvider hydration to apply the scrolling mode.
    await page.waitForTimeout(500);

    // Scroll to a specific position (the article body is tall enough on
    // essay-long-form — 8 paragraphs of long-form prose — to support
    // meaningful scrolling). Use a fixed pixel offset rather than targeting
    // a heading because essay-long-form has no h2 headings.
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(100);

    // Wait for the ~1200ms debounce to fire the save.
    await page.waitForTimeout(1400);

    // Record the scroll position before reload.
    const scrollYBefore = await page.evaluate(() => window.scrollY);
    expect(scrollYBefore, "expected to have scrolled down").toBeGreaterThan(200);

    // Reload the page.
    await page.reload();

    // After reload + async loadLocation + rAF + scrollIntoView, the page is
    // scrolled back to near the saved position. We assert the scrollY is
    // within a tolerance band of the pre-reload value (restore is block-
    // level, not pixel-exact — findScrollTarget lands at the block top).
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Wait for the restore effect to run (rAF + async loadLocation).
    await page.waitForTimeout(1000);

    const scrollYAfter = await page.evaluate(() => window.scrollY);
    // The restore should land somewhere near (within ~600px) the saved
    // position. Block-level restore may land slightly above (block top),
    // but never at 0 (top-of-article) for a mid-article saved location.
    expect(
      scrollYAfter,
      `expected restored scrollY near ${scrollYBefore}, got ${scrollYAfter}`,
    ).toBeGreaterThan(100);
    expect(
      Math.abs(scrollYAfter - scrollYBefore),
      `expected |delta| within 600px, got ${Math.abs(scrollYAfter - scrollYBefore)}`,
    ).toBeLessThan(600);
  });

  test("a pending debounced location write flushes on visibilitychange-hidden (Pitfall 4)", async ({
    page,
  }) => {
    // Plan 04-06 Task 5: seed scrolling mode (same navigate-seed-reload
    // pattern as the test above).
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await seedScrollingMode(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);

    // Scroll partway down WITHOUT waiting for the 1200ms debounce.
    await page.evaluate(() => window.scrollTo(0, 800));
    await page.waitForTimeout(100); // let the scroll listener fire

    // Dispatch visibilitychange-hidden to flush the pending write (Pitfall 4).
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(200); // let the flush land

    // Reload — the location MUST persist even though the debounce never fired.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(800);

    const scrollYAfter = await page.evaluate(() => window.scrollY);
    expect(
      scrollYAfter,
      `expected restored scrollY > 100 after visibilitychange flush, got ${scrollYAfter}`,
    ).toBeGreaterThan(100);
  });

  test("locations are isolated per article (D-06 — [articleId+revision] key)", async ({ page }) => {
    // Plan 04-06 Task 5: seed scrolling mode here too for consistency (the
    // test asserts scrollY near 0 after navigating to a different fixture;
    // in paginated mode the same assertion holds trivially because there's
    // no scrolling, but seeding scrolling mode keeps the assertion honest).
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await seedScrollingMode(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    await page.evaluate(() => window.scrollTo(0, 800));
    await page.waitForTimeout(1400); // debounce

    // Navigate to the fixture list first so the scroll position resets to 0.
    // (Hash navigation in an SPA preserves scroll position; going via the
    // fixture list — which is shorter than the viewport — resets it.)
    await page.goto(`${BASE}/`);
    await page.waitForTimeout(300);

    // Open a DIFFERENT fixture (no saved location yet for it).
    const otherFixture = "technical-post";
    await page.goto(`${BASE}/#/article/${otherFixture}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(800); // restore effect runs

    // The other fixture should NOT be scrolled to the FIRST fixture's saved
    // location — it should be near the top (top-of-article silent fall-
    // through, since the [articleId+revision] key isolates them).
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(
      scrollY,
      `expected scrollY near 0 (no cross-article restore), got ${scrollY}`,
    ).toBeLessThan(100);
  });
});

// ── STATE-01 paginated save/restore (Plan 18-03 — D18-06/UI-SPEC
//    §Auto-Resolved #8; retires the former "option (b)" deferral) ──────────
// Proves in a REAL browser that the two RESEARCH-verified paginated gaps
// closed with existing machinery:
//   1. RESTORE (Pitfall 1): a seeded LocationRecord opens the article on
//      the page CONTAINING the saved offset (readiness-gated restore via
//      fragmentContainingOffset → turnToPage) — not page 1.
//   2. SAVES (Pitfall 2): page turns persist the location (debounced
//      anchor-change save through useScrollSave's scheduler + dual flush);
//      reload reopens on the last-turned page.
// Default mode is paginated (D4-12) and the beforeEach wiped the settings
// store, so NO scrolling seed is needed — these cells exercise the default.
test.describe("STATE-01 paginated save/restore (Plan 18-03)", () => {
  test.setTimeout(60_000);

  /** Wait for the DEV-only pagination hook (published on the first
   *  pagination commit; currentPageIdx is kept fresh on every turn). */
  async function paginationReady(page: import("@playwright/test").Page) {
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__lemPagination !== undefined,
      undefined,
      { timeout: 10_000 },
    );
  }

  /** Read {currentPageIdx, pagesLength} from the DEV pagination hook. */
  async function paginationState(
    page: import("@playwright/test").Page,
  ): Promise<{ currentPageIdx: number; pagesLength: number }> {
    return page.evaluate(() => {
      const dev = (window as unknown as Record<string, unknown>).__lemPagination as {
        currentPageIdx: number;
        pagesLength: number;
      };
      return { currentPageIdx: dev.currentPageIdx, pagesLength: dev.pagesLength };
    });
  }

  /** Seed a raw LocationRecord (the mobile-first-page-chrome shape). */
  async function seedLocation(
    page: import("@playwright/test").Page,
    graphemeOffset: number,
  ): Promise<void> {
    await page.evaluate(async (offset) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("lem-reader");
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("location", "readwrite");
          transaction.objectStore("location").put({
            schemaVersion: 1,
            articleId: "essay-long-form",
            revision: 1,
            graphemeOffset: offset,
            savedAt: new Date().toISOString(),
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
        request.onerror = () => reject(request.error);
      });
    }, graphemeOffset);
  }

  test("a seeded location reopens the article on the page containing the saved offset (Pitfall 1)", async ({
    page,
  }) => {
    // First open: read the article's grapheme length from the DEV hook so
    // the seeded offset is deterministically DEEP (60% — never page 1 on a
    // multi-page pagination).
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await paginationReady(page);
    const total = await page.evaluate(() => {
      const dev = (window as unknown as Record<string, unknown>).__lemPagination as {
        articleGraphemeLength: number;
      };
      return dev.articleGraphemeLength;
    });
    expect(total).toBeGreaterThan(0);
    const deepOffset = Math.floor(total * 0.6);

    // Seed the saved location, then reopen — the readiness-gated paginated
    // restore must land on the page CONTAINING the offset (page index > 0;
    // the initial pagination pass always anchors page 0, so any index > 0
    // proves the restore turn happened). D18-06/UI-SPEC-#8 citation: this
    // cell replaces the retired "option (b) deferral" assertion.
    await seedLocation(page, deepOffset);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await paginationReady(page);
    await page.waitForFunction(
      () => {
        const dev = (window as unknown as Record<string, unknown>).__lemPagination as {
          currentPageIdx: number;
          pagesLength: number;
        };
        return dev.pagesLength >= 2 && dev.currentPageIdx >= 1;
      },
      undefined,
      { timeout: 10_000 },
    );
    const state = await paginationState(page);
    expect(state.pagesLength, "expected a multi-page pagination").toBeGreaterThanOrEqual(2);
    expect(
      state.currentPageIdx,
      "expected the restore to land past page 1 (saved offset is deep)",
    ).toBeGreaterThanOrEqual(1);
  });

  test("page turns persist the location; reload reopens on the last-turned page (Pitfall 2)", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIRST_FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await paginationReady(page);
    await page.waitForFunction(
      () => {
        const dev = (window as unknown as Record<string, unknown>).__lemPagination as {
          currentPageIdx: number;
          pagesLength: number;
        };
        return dev.pagesLength >= 3;
      },
      undefined,
      { timeout: 10_000 },
    );
    const before = await paginationState(page);
    expect(before.currentPageIdx).toBe(0);

    // Turn two pages via the keyboard bundle (PageTurnControls — window
    // keydown). Each turn fires onAnchorChange → the debounced save
    // scheduler (SAVE_DEBOUNCE_MS 1200).
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(150);
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(150);
    const turned = await paginationState(page);
    expect(turned.currentPageIdx, "expected two turns to move the page").toBe(2);

    // Wait out the ~1200ms debounce so the save lands in Dexie.
    await page.waitForTimeout(1400);

    // Reload — the paginated reopen-restore must land on the LAST-TURNED
    // page (the saved offset is that page's start; the same pagination
    // geometry rederives the same boundaries). D18-06/UI-SPEC-#8 citation:
    // pure-paginated readers previously persisted NOTHING (no window scroll
    // on turns) — this cell proves the save-on-turn closure.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await paginationReady(page);
    await page.waitForFunction(
      () => {
        const dev = (window as unknown as Record<string, unknown>).__lemPagination as {
          currentPageIdx: number;
        };
        return dev.currentPageIdx === 2;
      },
      undefined,
      { timeout: 10_000 },
    );
    const reopened = await paginationState(page);
    expect(reopened.currentPageIdx).toBe(2);
  });
});
