// tests/e2e/chrome/reader-bar.spec.ts
// Issue #212 — the reader bar (CONTEXT.md "Reader bar"): the band at the top
// of the reading view holding the way back, the reading's title with
// Reading details beside it (the pencil), and the reading tools. The app
// header keeps only the app's destinations.
//
// CONTRACT CLAUSES:
//   1. Wide (1280×800), both reading modes: every reading tool is in the
//      reader bar and none is in the app header; the bar is one 48px row
//      directly under the header, and the progress ribbon sits directly
//      under the bar.
//   2. The pencil ("Edit reading details") opens Reading details and focus
//      returns to it on close.
//   3. Narrow (375×667): the bar keeps the back arrow (a real 44px target
//      still named "Back to library"), the pencil, Contents, Highlights and
//      notes, the reading mode and Settings in the row (the title steps out
//      below 480px and returns once there is room); read aloud, the
//      Correction view and Full page fold behind "More reading tools".
//   4. axe (WCAG tags) is clean on the reader in both modes.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { BASE } from "../_base";

const FIXTURE = "essay-long-form";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const READING_TOOLS = [
  "Table of contents",
  "Highlights and notes",
  "Paginated reading",
  "Full page",
  "Reading settings",
] as const;

async function openReader(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.goto(`${BASE}/`);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("lem-reader");
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
  await page.goto(`${BASE}/#/article/${FIXTURE}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".reader-bar")).toBeVisible();
}

const bar = (page: Page) => page.getByRole("region", { name: "Reader bar" });
const appHeader = (page: Page) => page.locator(".app-header");

async function switchToScrolling(page: Page) {
  const toggle = bar(page).getByRole("button", { name: "Paginated reading", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".page-viewport")).toHaveCount(0);
}

test.describe("Reader bar (issue #212)", () => {
  test.setTimeout(60_000);

  for (const mode of ["paginated", "scrolling"] as const) {
    test(`${mode}: the reading tools live in the reader bar, not the app header`, async ({
      page,
    }) => {
      await openReader(page, { width: 1280, height: 800 });
      if (mode === "scrolling") await switchToScrolling(page);

      for (const name of READING_TOOLS) {
        await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
        await expect(appHeader(page).getByRole("button", { name, exact: true })).toHaveCount(0);
      }
      await expect(
        bar(page).getByRole("button", { name: "Edit reading details", exact: true }),
      ).toBeVisible();
      await expect(
        bar(page).getByRole("button", { name: "Back to library", exact: true }),
      ).toBeVisible();
      // The app header holds the app's destinations only.
      await expect(appHeader(page).getByRole("navigation", { name: "Primary" })).toBeVisible();
      await expect(appHeader(page).getByRole("button")).toHaveCount(
        await appHeader(page).getByRole("button", { name: "Menu" }).count(),
      );
      // The title shows in the bar; the h1 stays the one heading.
      const h1 = (await page.getByRole("heading", { level: 1 }).textContent())!.trim();
      await expect(page.locator(".reader-bar-title")).toHaveText(h1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);

      // Geometry: one 48px row under the 48px header; the top ribbon under it.
      const header = (await appHeader(page).boundingBox())!;
      const band = (await bar(page).boundingBox())!;
      const ribbon = (await page.locator(".progress-hairline-viewport").boundingBox())!;
      expect(band.height).toBe(48);
      expect(band.y).toBe(header.y + header.height);
      expect(ribbon.y).toBe(band.y + band.height);
    });
  }

  test("scrolling: the bar stays put while the page scrolls", async ({ page }) => {
    await openReader(page, { width: 1280, height: 800 });
    await switchToScrolling(page);
    const before = (await bar(page).boundingBox())!;
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const after = (await bar(page).boundingBox())!;
    expect(after.y).toBe(before.y);
  });

  test("the pencil opens Reading details and focus returns to it", async ({ page }, testInfo) => {
    await openReader(page, { width: 1280, height: 800 });
    const pencil = bar(page).getByRole("button", { name: "Edit reading details", exact: true });
    await expect(pencil).toHaveAttribute("aria-haspopup", "dialog");
    await expect(pencil).toHaveAttribute("aria-expanded", "false");
    await pencil.click();
    const dialog = page.getByRole("dialog", { name: "Reading details" });
    await expect(dialog).toBeVisible();
    await expect(pencil).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(pencil).toHaveAttribute("aria-expanded", "false");
    if (testInfo.project.name !== "webkit") await expect(pencil).toBeFocused();
  });

  test("narrow: the row keeps the essentials and the rest fold behind More reading tools", async ({
    page,
  }) => {
    await openReader(page, { width: 375, height: 667 });
    const back = bar(page).getByRole("button", { name: "Back to library", exact: true });
    await expect(back).toBeVisible();
    const backBox = (await back.boundingBox())!;
    expect(backBox.width).toBeGreaterThanOrEqual(44);
    expect(backBox.height).toBeGreaterThanOrEqual(44);
    for (const name of [
      "Edit reading details",
      "Table of contents",
      "Highlights and notes",
      "Paginated reading",
      "Reading settings",
    ]) {
      await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
    }
    // Below 480px the title steps out; the pencil still names what it edits.
    await expect(bar(page).locator(".reader-bar-title")).toBeHidden();
    const more = bar(page).getByRole("button", { name: "More reading tools" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(bar(page).getByRole("button", { name: "Full page", exact: true })).toBeHidden();
    // One 48px row; nothing overflows the window.
    const geom = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".reader-bar")!;
      return {
        height: el.getBoundingClientRect().height,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(geom.height).toBe(48);
    expect(geom.scrollWidth).toBeLessThanOrEqual(geom.clientWidth + 1);
    expect(geom.docOverflow).toBeLessThanOrEqual(0);

    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(bar(page).getByRole("button", { name: "Full page", exact: true })).toBeVisible();
    // Escape closes the panel and returns focus to the disclosure.
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toBeFocused();
  });

  test("the title shows beside the pencil once the row has room for it", async ({ page }) => {
    await openReader(page, { width: 560, height: 800 });
    const title = bar(page).locator(".reader-bar-title");
    await expect(title).toBeVisible();
    expect((await title.boundingBox())!.width).toBeGreaterThan(40);
  });

  for (const mode of ["paginated", "scrolling"] as const) {
    test(`axe: the reader is clean in ${mode} mode`, async ({ page }) => {
      await openReader(page, { width: 1280, height: 800 });
      if (mode === "scrolling") await switchToScrolling(page);
      // #205: the open's loading cover (its card fades in) is not the reader.
      await expect(page.locator(".reader-cover, .reader-loading-card")).toHaveCount(0);
      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([]);
    });
  }
});
