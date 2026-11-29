// tests/e2e/channel-identity.spec.ts
// Issue #45 — the channel identity in the shell. The local host is always
// Production by the hostname rule (unit-tested in tests/unit/channel), so the
// Next cases force the channel through the DEV-only `__lemChannelOverride`
// seam (src/channel/channel.ts currentChannel()).
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { bundledFixtures } from "../../src/fixtures";
import { openArticle, wipeDatabase } from "./annotations/_fixtures";
import { focusWalkStart } from "./_keyboard";
import { BASE } from "./_base";

const VERSION = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf-8")) as {
    version: string;
  }
).version;
const ARTICLE_ID = bundledFixtures[0]!.id;
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function forceNext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __lemChannelOverride: string }).__lemChannelOverride = "next";
  });
  // The init script runs on the next document load; a hash-only hop from the
  // beforeEach's page would stay in the old (Production) document.
  await page.goto("about:blank");
}

async function settingsVersionLine(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Reading settings" }).click();
  const line = page.locator("dialog.settings-panel .settings-version");
  await expect(line).toBeVisible();
  return (await line.textContent()) ?? "";
}

/** Every element Tab lands on while focus stays inside the header. */
async function headerTabStops(page: Page): Promise<string[]> {
  const header = page.locator(".app-header");
  await focusWalkStart(page, header.locator("a, button").first(), "first header control");
  const stops: string[] = [];
  for (let i = 0; i < 20; i++) {
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || !el.closest(".app-header")) return null;
      return `${el.tagName.toLowerCase()}.${el.className}`;
    });
    if (stop === null) break;
    stops.push(stop);
    await page.keyboard.press("Tab");
  }
  return stops;
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test("Production: no marker in the header; Settings shows the version alone", async ({ page }) => {
  await page.goto(`${BASE}/`);
  await expect(page.locator(".app-header .shell-nav")).toBeVisible();
  await expect(page.locator(".channel-marker")).toHaveCount(0);
  await expect(page.locator(".app-header")).not.toContainText("Next");
  expect(await settingsVersionLine(page)).toBe(VERSION);
});

test.describe("Next (forced through the test seam)", () => {
  test.beforeEach(async ({ page }) => {
    await forceNext(page);
  });

  test("the header announces 'Next channel' as static, unfocusable text", async ({ page }) => {
    await page.goto(`${BASE}/`);
    const marker = page.locator(".app-header .channel-marker");
    await expect(marker).toBeVisible();
    await expect(marker).toHaveText("Next channel");
    // Visible text is "Next"; " channel" is visually hidden (1px clip).
    const hidden = marker.locator(".visually-hidden");
    await expect(hidden).toHaveText(" channel");
    const hiddenBox = await hidden.boundingBox();
    expect(hiddenBox?.width ?? 0).toBeLessThanOrEqual(1);
    // Plain text: no role, no live region, no focus stop.
    expect(await marker.getAttribute("role")).toBeNull();
    expect(await marker.getAttribute("aria-live")).toBeNull();
    expect(await marker.getAttribute("tabindex")).toBeNull();
    // Engine-independent: focus() cannot land on it.
    expect(
      await marker.evaluate((el) => {
        (el as HTMLElement).focus();
        return document.activeElement === el;
      }),
    ).toBe(false);
    const stops = await headerTabStops(page);
    expect(stops.some((s) => s.includes("channel-marker"))).toBe(false);
    // WebKit's sequential navigation skips links (the a11y.spec.ts engine-
    // honest precedent), so Tab leaves the header from the brand link there;
    // the multi-stop walk is asserted where links are in the Tab ring.
    if (test.info().project.name !== "webkit") expect(stops.length).toBeGreaterThan(1);
    // No motion: nothing for reduced motion to gate.
    const motion = await marker.evaluate((el) => {
      const style = getComputedStyle(el);
      return { animation: style.animationName, transition: style.transitionDuration };
    });
    expect(motion).toEqual({ animation: "none", transition: "0s" });
  });

  test("Settings shows channel · version · commit", async ({ page }) => {
    await page.goto(`${BASE}/`);
    const line = await settingsVersionLine(page);
    const escaped = VERSION.replace(/\./g, "\\.");
    expect(line).toMatch(new RegExp(`^Next · ${escaped} · ([0-9a-f]{7}|dev)$`));
  });

  test("the marker keeps the 48px row and is axe-clean on Library and Reader", async ({ page }) => {
    for (const path of ["/", `/#/article/${ARTICLE_ID}`]) {
      if (path === "/") await page.goto(`${BASE}/`);
      else await openArticle(page, ARTICLE_ID);
      await expect(page.locator(".channel-marker")).toBeVisible();
      const height = await page
        .locator(".app-header")
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(height).toBe(48);
      const results = await new AxeBuilder({ page })
        .withTags(WCAG_TAGS)
        .include(".app-header")
        .analyze();
      const serious = results.violations.filter((v) =>
        ["serious", "critical"].includes(v.impact ?? ""),
      );
      expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
    }
  });

  test("at 320px the marker hangs under the band's inline end, clear of the row, hairline and Menu panel", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openArticle(page, ARTICLE_ID);
    const marker = page.locator(".app-header .channel-marker");
    await expect(marker).toBeVisible();
    const geometry = () =>
      page.locator(".app-header").evaluate((header) => {
        const box = (el: Element) => el.getBoundingClientRect();
        const hits = (a: DOMRect, b: DOMRect) =>
          a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const m = box(header.querySelector(".channel-marker")!);
        const controls = [
          ...header.querySelectorAll(
            ".shell-nav-toggle, .header-controls > :not(.visually-hidden)",
          ),
        ].map(box);
        const panel = header.querySelector(".shell-nav-list")!;
        return {
          height: box(header).height,
          overflow: header.scrollWidth - header.clientWidth,
          markerTop: m.top,
          markerRight: m.right,
          markerHitsControl: controls.some((c) => hits(m, c)),
          markerHitsPanel: getComputedStyle(panel).display !== "none" && hits(m, box(panel)),
        };
      });
    const closed = await geometry();
    expect(closed.height).toBe(48);
    expect(closed.overflow).toBe(0);
    // Below the band (48px) AND the 2px progress hairline fixed under it.
    expect(closed.markerTop).toBeGreaterThanOrEqual(50);
    expect(closed.markerRight).toBeLessThanOrEqual(320);
    expect(closed.markerHitsControl).toBe(false);
    // The narrow nav menu in use: the marker stays visible beside its panel.
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(page.locator(".shell-nav-list")).toBeVisible();
    await expect(marker).toBeVisible();
    expect((await geometry()).markerHitsPanel).toBe(false);
  });

  // ≥640px the marker sits inline. Checked where the Production row itself
  // fits: Library at 640px, the full Reader row at 1024px. (The Reader row's
  // own 640–~763px overlap predates the marker — not this spec's concern.)
  for (const { width, where } of [
    { width: 640, where: "library" },
    { width: 1024, where: "reader" },
  ] as const) {
    test(`at ${width}px the inline marker overlaps nothing in the ${where} row`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      if (where === "library") await page.goto(`${BASE}/`);
      else await openArticle(page, ARTICLE_ID);
      await expect(page.locator(".app-header .channel-marker")).toBeVisible();
      const row = await page.locator(".app-header").evaluate((header) => {
        const items = [
          ...header.querySelectorAll(
            ".channel-marker, .shell-nav-list a, .header-controls > :not(.visually-hidden)",
          ),
        ].map((el) => el.getBoundingClientRect());
        const hits = (a: DOMRect, b: DOMRect) =>
          a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom && b.top < a.bottom;
        return {
          height: header.getBoundingClientRect().height,
          overlaps: items.some((a, i) => items.some((b, j) => i < j && hits(a, b))),
        };
      });
      expect(row).toEqual({ height: 48, overlaps: false });
    });
  }
});
