// tests/e2e/chrome/progress-ribbon.spec.ts
// Issue #168 — the reader's progress ribbon settings in a real browser
// (layout truth is Playwright's, never jsdom's):
//   1. Medium (4px) is the default, directly under the 48px header.
//   2. Thickness joins the paginated page budget: Bold repaginates the
//      surface 2px shorter WITHOUT moving the reading position.
//   3. Hidden removes the space, not just the paint: the ribbon is gone and
//      the page surface gains its height back — position unchanged again.
//   4. A non-theme color paints the ribbon at ≥ 3:1 against the page —
//      and at ≥ 4.5:1 under High Contrast (issue #170).
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { expandSettingsGroup, openSettingsPanel } from "../settings";
import {
  markPaginationEpoch,
  openPaginated,
  readPagination,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "../pagination/_harness";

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
  await expandSettingsGroup(page, "Appearance");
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

  test("Medium is the default, directly under the header", async ({ page }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    const header = await page.locator(".app-header").boundingBox();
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

    // Bold: 2px more ribbon, 2px less page — same passage.
    const bold = await changeAndRepaginate(page, (dlg) =>
      dlg.getByRole("radio", { name: "Bold" }).check(),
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
      const dlg = await openRibbonSettings(page);
      await dlg
        .getByRole("group", { name: /^Theme/ })
        .getByRole("radio", { name: "High Contrast", exact: true })
        .check();
      await dlg
        .getByRole("group", { name: /^Light or dark/ })
        .getByRole("radio", { name: appearance, exact: true })
        .check();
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
});
