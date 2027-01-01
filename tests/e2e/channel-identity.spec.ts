// tests/e2e/channel-identity.spec.ts
// Issue #45 — the channel identity in the shell. The local host is always
// Production by the hostname rule (unit-tested in tests/unit/channel), so the
// Next cases force the channel through the DEV-only `__lemChannelOverride`
// seam (src/channel/channel.ts currentChannel()). Next is marked by a brass
// sash across the band's top-left corner and by its own favicon.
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

/**
 * How many CSS pixels of `target`'s box the visible (clipped) sash ribbon
 * covers. Geometry, not hit-testing: the sash is pointer-transparent, so
 * elementFromPoint never reports it. Every whole pixel centre in the target
 * box is mapped back through the ribbon's transform and kept when it falls
 * inside both the ribbon and the sash's clip box.
 */
async function sashCoverage(page: Page, target: string): Promise<number> {
  return page.evaluate((selector) => {
    const sash = document.querySelector(".channel-sash") as HTMLElement;
    const ribbon = sash.querySelector(".channel-sash-ribbon") as HTMLElement;
    const clip = sash.getBoundingClientRect();
    const t = document.querySelector(selector)!.getBoundingClientRect();
    const w = ribbon.offsetWidth;
    const h = ribbon.offsetHeight;
    // The untransformed ribbon's origin in the viewport, then its transform
    // about its centre (the default transform-origin).
    const ox = clip.left + ribbon.offsetLeft;
    const oy = clip.top + ribbon.offsetTop;
    const inverse = new DOMMatrix(getComputedStyle(ribbon).transform).inverse();
    let covered = 0;
    for (let y = Math.floor(t.top) + 0.5; y < t.bottom; y++) {
      for (let x = Math.floor(t.left) + 0.5; x < t.right; x++) {
        if (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) continue;
        const p = inverse.transformPoint(new DOMPoint(x - ox - w / 2, y - oy - h / 2));
        if (Math.abs(p.x) <= w / 2 && Math.abs(p.y) <= h / 2) covered++;
      }
    }
    return covered;
  }, target);
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test("Production: no sash in the header, the plain favicon; Settings names the product and version", async ({
  page,
}) => {
  await page.goto(`${BASE}/`);
  await expect(page.locator(".app-header .shell-nav")).toBeVisible();
  await expect(page.locator(".channel-sash")).toHaveCount(0);
  await expect(page.locator(".app-header")).not.toContainText("Next");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
  expect(await settingsVersionLine(page)).toBe(`Keepbook ${VERSION}`);
});

test.describe("Next (forced through the test seam)", () => {
  test.beforeEach(async ({ page }) => {
    await forceNext(page);
  });

  test("the sash announces 'Next channel' as static, unfocusable, pointer-transparent text", async ({
    page,
  }) => {
    await page.goto(`${BASE}/`);
    const sash = page.locator(".app-header .channel-sash");
    await expect(sash).toBeVisible();
    await expect(sash).toHaveText("Next channel");
    // Visible text is "Next"; " channel" is visually hidden (1px clip —
    // its box reads √2 wide because the ribbon is rotated 45°).
    const hidden = sash.locator(".visually-hidden");
    await expect(hidden).toHaveText(" channel");
    const hiddenBox = await hidden.boundingBox();
    expect(hiddenBox?.width ?? 0).toBeLessThanOrEqual(Math.SQRT2 + 0.01);
    // Announced before the brand link: it is the header's first content.
    expect(
      await page
        .locator(".app-header")
        .evaluate((h) => h.firstElementChild?.classList.contains("channel-sash")),
    ).toBe(true);
    // Plain text: no role, no live region, no focus stop.
    expect(await sash.getAttribute("role")).toBeNull();
    expect(await sash.getAttribute("aria-live")).toBeNull();
    expect(await sash.getAttribute("tabindex")).toBeNull();
    // Engine-independent: focus() cannot land on it.
    expect(
      await sash.evaluate((el) => {
        (el as HTMLElement).focus();
        return document.activeElement === el;
      }),
    ).toBe(false);
    const stops = await headerTabStops(page);
    expect(stops.some((s) => s.includes("channel-sash"))).toBe(false);
    // WebKit's sequential navigation skips links (the a11y.spec.ts engine-
    // honest precedent), so Tab leaves the header from the brand link there;
    // the multi-stop walk is asserted where links are in the Tab ring.
    if (test.info().project.name !== "webkit") expect(stops.length).toBeGreaterThan(1);
    // Never a pointer target, painted beneath the band's controls, no motion.
    const style = await sash.evaluate((el) => {
      const ribbon = getComputedStyle(el.firstElementChild!);
      const own = getComputedStyle(el);
      return {
        pointerEvents: own.pointerEvents,
        zIndex: own.zIndex,
        animation: ribbon.animationName,
        transition: ribbon.transitionDuration,
      };
    });
    expect(style).toEqual({
      pointerEvents: "none",
      zIndex: "-1",
      animation: "none",
      transition: "0s",
    });
  });

  test("the favicon is the Next icon", async ({ page }) => {
    await page.goto(`${BASE}/`);
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon-next.svg");
  });

  test("Settings shows channel · version · commit", async ({ page }) => {
    await page.goto(`${BASE}/`);
    const line = await settingsVersionLine(page);
    const escaped = VERSION.replace(/\./g, "\\.");
    expect(line).toMatch(new RegExp(`^Keepbook Next · ${escaped} · ([0-9a-f]{7}|dev)$`));
  });

  test("the sash keeps the 48px row and is axe-clean on Library and Reader", async ({ page }) => {
    for (const path of ["/", `/#/article/${ARTICLE_ID}`]) {
      if (path === "/") await page.goto(`${BASE}/`);
      else await openArticle(page, ARTICLE_ID);
      await expect(page.locator(".channel-sash")).toBeVisible();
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

  // The sash clears the row's first item wherever the padding fits: the
  // logo from 640px up, the Menu button on phones from 392px up. Checked
  // where the Production row itself fits: Library at 640px, the full Reader
  // row at 1024px. (The Reader row's 640–~763px overlap is gone since #167
  // moved the inline destinations behind the Menu below 800px; that row is
  // pinned by chrome/horizontal-overflow.spec.ts.)
  for (const { width, where, first } of [
    { width: 1280, where: "library", first: ".app-logo" },
    { width: 1024, where: "reader", first: ".app-logo" },
    { width: 640, where: "library", first: ".app-logo" },
    { width: 430, where: "reader", first: ".shell-nav-toggle" },
    { width: 392, where: "reader", first: ".shell-nav-toggle" },
  ] as const) {
    test(`at ${width}px the sash clears ${first} and the ${where} row stays whole`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      if (where === "library") await page.goto(`${BASE}/`);
      else await openArticle(page, ARTICLE_ID);
      await expect(page.locator(".app-header .channel-sash")).toBeVisible();
      expect(await sashCoverage(page, first)).toBe(0);
      const row = await page.locator(".app-header").evaluate((header) => {
        const items = [
          ...header.querySelectorAll(
            ".app-logo, .shell-nav-toggle, .shell-nav-list a, .header-controls > :not(.visually-hidden)",
          ),
        ]
          // Below 640px the wordmark is clipped to 1px; its logo is not in the row.
          .filter(
            (el) =>
              !el.classList.contains("app-logo") ||
              el.parentElement!.getBoundingClientRect().width > 1,
          )
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 1 && r.height > 1);
        const hits = (a: DOMRect, b: DOMRect) =>
          a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom && b.top < a.bottom;
        return {
          height: header.getBoundingClientRect().height,
          overflow: header.scrollWidth - header.clientWidth,
          overlaps: items.some((a, i) => items.some((b, j) => i < j && hits(a, b))),
        };
      });
      expect(row).toEqual({ height: 48, overflow: 0, overlaps: false });
    });
  }

  // Below 392px the Reader row has no 36px to give (measured: 360–391px
  // spreads its controls into the slack), so the row stays Production's.
  for (const width of [320, 360, 390]) {
    test(`at ${width}px the row is Production's and the sash sits beneath a working Menu button`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      await openArticle(page, ARTICLE_ID);
      await expect(page.locator(".app-header .channel-sash")).toBeVisible();
      const row = await page.locator(".app-header").evaluate((header) => ({
        height: header.getBoundingClientRect().height,
        overflow: header.scrollWidth - header.clientWidth,
        paddingStart: getComputedStyle(header).paddingInlineStart,
      }));
      expect(row).toEqual({ height: 48, overflow: 0, paddingStart: "4px" });
      // The Reader's band is the same as every destination's (the name
      // shows beside the Menu), so the sash crosses the brand link's empty
      // corner beneath it, and the Menu still works.
      expect(await sashCoverage(page, ".app-wordmark")).toBeGreaterThan(0);
      await page.getByRole("button", { name: "Menu" }).click();
      await expect(page.locator(".shell-nav-list")).toBeVisible();
    });
  }
});
