// tests/e2e/chrome/progress-ribbon.spec.ts
// Issue #168 — the reader's progress ribbon settings in a real browser
// (layout truth is Playwright's, never jsdom's):
//   1. 4px is the default, directly under the 48px header.
//   2. Thickness joins the paginated page budget: 6px repaginates the
//      surface 2px shorter WITHOUT moving the reading position.
//   3. Hidden removes the space, not just the paint: the ribbon is gone and
//      the page surface gains its height back — position unchanged again.
//   4. A non-theme color paints the ribbon at ≥ 3:1 against the page —
//      and at ≥ 4.5:1 under High Contrast (issue #170).
//   5. Issue #196 — the thickness slider is keyboard operable and announced
//      with its value; at 32px with Bottom placement and the read-aloud
//      transport showing, the ribbon sits on the very edge below the bar
//      and nothing is covered, in both reading modes.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { showSettingsGroup, openSettingsPanel } from "../settings";
import { installFakeSpeech } from "../readaloud/_speech";
import { clearAllRows, playAndAwaitProbe, READALOUD_ARTICLE_HREF } from "../readaloud/_harness";
import {
  markPaginationEpoch,
  openPaginated,
  readPagination,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "../pagination/_harness";
import { LIBRARY_HEADING } from "../_library";

const FIXTURE = "essay-long-form";
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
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

const ribbon = (page: Page) => page.locator(".progress-hairline-viewport");

async function surfaceHeight(page: Page): Promise<number> {
  return page
    .locator(".article-body.paginated-surface")
    .evaluate((el) => el.getBoundingClientRect().height);
}

/** Open the ribbon controls in the reader's settings panel. */
async function openRibbonSettings(page: Page) {
  const dlg = await openSettingsPanel(page);
  await showSettingsGroup(page, "Pages");
  return dlg;
}

/** Change one ribbon setting, close the panel, and wait for the repagination
 * it causes. */
async function changeAndRepaginate(
  page: Page,
  act: (dlg: ReturnType<Page["locator"]>) => Promise<void>,
) {
  await markPaginationEpoch(page);
  const dlg = await openRibbonSettings(page);
  await act(dlg);
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  return waitForRepagination(page);
}

/** sRGB "rgb(r, g, b)" → WCAG relative luminance. */
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((c) => {
    const v = Number(c) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

test.describe("progress ribbon (issue #168)", () => {
  test.setTimeout(60_000);

  test("4px is the default, directly under the header", async ({ page }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    const header = await page.locator(".reader-bar").boundingBox();
    const track = await ribbon(page).boundingBox();
    expect(track!.height).toBe(4);
    expect(track!.y).toBe(header!.y + header!.height);
    await expect(ribbon(page)).toHaveAttribute("aria-hidden", "true");
  });

  test("thickness and visibility repaginate without moving the reading position", async ({
    page,
  }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    for (let i = 0; i < 2; i++) {
      const before = (await readPagination(page))!;
      await page.keyboard.press("ArrowRight");
      await waitForTurnAcknowledged(page, before, "next");
    }
    const start = (await readPagination(page))!;
    expect(start.anchorOffset).toBeGreaterThan(0);
    const mediumSurface = await surfaceHeight(page);

    // 6px: 2px more ribbon, 2px less page — same passage.
    const bold = await changeAndRepaginate(page, (dlg) =>
      dlg.getByRole("slider", { name: "Ribbon thickness" }).fill("6"),
    );
    expect((await ribbon(page).boundingBox())!.height).toBe(6);
    expect(await surfaceHeight(page)).toBeCloseTo(mediumSurface - 2, 0);
    expect(bold.anchorOffset).toBe(start.anchorOffset);

    // Hidden: the ribbon and its space are gone — same passage.
    const hidden = await changeAndRepaginate(page, (dlg) =>
      dlg.getByRole("checkbox", { name: "Show progress ribbon" }).uncheck(),
    );
    await expect(ribbon(page)).toBeHidden();
    expect(await surfaceHeight(page)).toBeCloseTo(mediumSurface + 4, 0);
    expect(hidden.anchorOffset).toBe(start.anchorOffset);

    // The choice persists as a device setting across a reload.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(ribbon(page)).toBeHidden();
  });

  test("a highlight color paints the ribbon at 3:1 against the page", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const dlg = await openRibbonSettings(page);
    await dlg
      .getByRole("group", { name: "Ribbon color" })
      .getByRole("radio", { name: "Yellow" })
      .check();
    await page.keyboard.press("Escape");
    const fill = await ribbon(page)
      .locator(".progress-hairline-fill")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    const surface = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const [hi, lo] = [luminance(fill), luminance(surface)].sort((a, b) => b - a);
    expect((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(3);
  });

  for (const appearance of ["Light", "Dark"] as const) {
    test(`High Contrast ${appearance} walks a highlight-color ribbon to 4.5:1 (issue #170)`, async ({
      page,
    }) => {
      await page.goto(`${BASE}/#/article/${FIXTURE}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const dlg = await openSettingsPanel(page);
      await showSettingsGroup(page, "Theme");
      await dlg
        .getByRole("group", { name: /^Theme/ })
        .getByRole("radio", { name: "High Contrast", exact: true })
        .check();
      await dlg
        .getByRole("group", { name: /^Light or dark/ })
        .getByRole("radio", { name: appearance, exact: true })
        .check();
      await showSettingsGroup(page, "Pages");
      await dlg
        .getByRole("group", { name: "Ribbon color" })
        .getByRole("radio", { name: "Yellow" })
        .check();
      await page.keyboard.press("Escape");
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        `high-contrast-${appearance.toLowerCase()}`,
      );
      const fill = await ribbon(page)
        .locator(".progress-hairline-fill")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      const surface = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const [hi, lo] = [luminance(fill), luminance(surface)].sort((a, b) => b - a);
      expect((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("the thickness slider is keyboard operable and announced with its value (issue #196)", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const dlg = await openRibbonSettings(page);
    const slider = dlg.getByRole("slider", { name: "Ribbon thickness" });
    await expect(slider).toHaveValue("4");
    await expect(slider).toHaveAttribute("aria-valuetext", "4 px");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveValue("5");
    await expect(slider).toHaveAttribute("aria-valuetext", "5 px");
    await expect(dlg.getByRole("group", { name: /^Ribbon thickness/ })).toContainText("5 px");
    // The live sample paints at the chosen height (preview = render).
    await expect
      .poll(() =>
        dlg
          .locator(".ribbon-thickness-sample .ribbon-swatch-fill")
          .evaluate((el) => el.getBoundingClientRect().height),
      )
      .toBe(5);
    await page.keyboard.press("End");
    await expect(slider).toHaveValue("32");
    await page.keyboard.press("Home");
    await expect(slider).toHaveValue("2");
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    expect((await ribbon(page).boundingBox())!.height).toBe(2);
  });
});

/** Issue #196 acceptance — 32px, Bottom, transport bar showing. A phone
 * (390×844: the transport wraps to its tallest band and the chevrons take
 * the bottom-corner seats) and a desktop window (one-row band, mid-height
 * chevrons). 375×667 is not used: there the wrapped band alone already
 * collapses the page into the scrolling fallback whatever the ribbon. */
const BOTTOM_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
] as const;

for (const viewport of BOTTOM_VIEWPORTS)
  test.describe(`Bottom placement at 32px under the read-aloud transport, ${viewport.width}×${viewport.height} (issue #196)`, () => {
    test.setTimeout(90_000);
    test.use({ viewport });

    async function openWithBottomRibbon(page: Page) {
      await installFakeSpeech(page, "word");
      await page.goto(`${BASE}/`);
      await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible({
        timeout: 10_000,
      });
      await clearAllRows(page);
      await page.goto(`${BASE}/${READALOUD_ARTICLE_HREF}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const dlg = await openRibbonSettings(page);
      await dlg.getByRole("slider", { name: "Ribbon thickness" }).fill("32");
      await dlg
        .getByRole("group", { name: "Ribbon placement" })
        .getByRole("radio", { name: "Bottom" })
        .check();
      await page.keyboard.press("Escape");
      await expect(dlg).toBeHidden();
    }

    /** The ribbon's box must be the viewport's bottom 32px. */
    async function expectRibbonOnBottomEdge(page: Page) {
      const box = (await ribbon(page).boundingBox())!;
      expect(box.height).toBe(32);
      expect(box.y + box.height).toBe(viewport.height);
      return box;
    }

    async function bandTop(page: Page): Promise<number> {
      return page.locator(".readaloud-cluster").evaluate((el) => el.getBoundingClientRect().top);
    }

    async function bandBottom(page: Page): Promise<number> {
      return page.locator(".readaloud-cluster").evaluate((el) => el.getBoundingClientRect().bottom);
    }

    test("paginated: the page, the chevrons and the bar all clear the ribbon", async ({ page }) => {
      await openWithBottomRibbon(page);
      await expect(page.locator("article.paginated-surface")).toBeVisible();
      const idle = await expectRibbonOnBottomEdge(page);

      await playAndAwaitProbe(page);
      // The ribbon never moves when read-aloud starts; the bar sits above it.
      const playing = await expectRibbonOnBottomEdge(page);
      expect(playing.y).toBe(idle.y);
      expect(await bandBottom(page)).toBeLessThanOrEqual(playing.y + 1);

      // The page — its lowest text box too, once the engine repaginates —
      // ends at or above the bar.
      await expect
        .poll(async () => {
          const top = await bandTop(page);
          return page.evaluate((barTop) => {
            const surface = document.querySelector("article.paginated-surface");
            let leaf: number | null = null;
            // The current page's lowest text box (visually hidden status
            // text excluded; no text yet = pagination pending, never a pass).
            for (const el of document.querySelectorAll(".page-fragment *")) {
              if (el.children.length > 0) continue;
              if (el.closest(".visually-hidden") || !(el.textContent ?? "").trim()) continue;
              const b = el.getBoundingClientRect().bottom;
              leaf = leaf === null ? b : Math.max(leaf, b);
            }
            if (!surface || leaf === null) return Number.POSITIVE_INFINITY;
            return Math.max(surface.getBoundingClientRect().bottom, leaf) - barTop;
          }, top);
        })
        .toBeLessThanOrEqual(1);
      // The phone chevrons ride above the ribbon too.
      for (const chevron of await page.locator(".page-turn").all()) {
        if (!(await chevron.isVisible())) continue;
        const box = (await chevron.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(playing.y + 1);
      }

      // ...and it stays put when read-aloud stops.
      await page.locator(".readaloud-bar").getByRole("button", { name: "Stop" }).click();
      await expect(page.locator(".readaloud-bar")).toHaveCount(0);
      expect((await expectRibbonOnBottomEdge(page)).y).toBe(idle.y);
    });

    test("scrolling: the last prose scrolls clear of the bar and the ribbon", async ({ page }) => {
      await openWithBottomRibbon(page);
      await page.getByRole("button", { name: "Paginated reading" }).click();
      await expect(page.locator("#main")).not.toHaveClass(/paginated-main/);
      const idle = await expectRibbonOnBottomEdge(page);

      await playAndAwaitProbe(page);
      const playing = await expectRibbonOnBottomEdge(page);
      expect(playing.y).toBe(idle.y);
      expect(await bandBottom(page)).toBeLessThanOrEqual(playing.y + 1);

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect
        .poll(async () => {
          const top = await bandTop(page);
          return page.evaluate((barTop) => {
            const paragraphs = document.querySelectorAll(".article-body p");
            const last = paragraphs[paragraphs.length - 1];
            return last ? last.getBoundingClientRect().bottom - barTop : Number.POSITIVE_INFINITY;
          }, top);
        })
        .toBeLessThanOrEqual(1);
    });
  });
