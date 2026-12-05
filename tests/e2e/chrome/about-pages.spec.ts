// tests/e2e/chrome/about-pages.spec.ts
// Issue #161 — the about pages (privacy policy, terms of use, support):
//
//   (a) keyboard — from the library, the gear opens Reading settings, the
//       About list's link is reached with Tab and followed with Enter; the
//       panel closes and the page's h1 takes focus (chromium + firefox;
//       webkit skips links in sequential Tab navigation by default — the
//       back-nav.spec.ts precedent — so there the link is focused directly
//       and activated with Enter).
//   (b) 200% zoom — Playwright has no browser-zoom API (high-zoom.spec.ts
//       finding 1), so the load-bearing condition is the CSS viewport a
//       1280px window has at 200%: 640px. Every about page keeps its h1 and
//       sections visible with no horizontal overflow, and still does at the
//       320px reflow target.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";

const PAGES = [
  { link: "Privacy", hash: "#/privacy", title: "Privacy policy" },
  { link: "Terms", hash: "#/terms", title: "Terms of use" },
  { link: "Support", hash: "#/support", title: "Support" },
] as const;

async function openSettingsByKeyboard(page: Page) {
  const gear = page.getByRole("button", { name: "Reading settings" });
  await gear.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog.settings-panel")).toBeVisible();
}

for (const target of PAGES) {
  test(`${target.link} is reachable by keyboard from Reading settings (#161)`, async ({
    page,
    browserName,
  }) => {
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: "Saved articles" })).toBeVisible();
    await openSettingsByKeyboard(page);

    const link = page
      .getByRole("navigation", { name: "About Keepbook" })
      .getByRole("link", { name: target.link, exact: true });
    if (browserName === "webkit") {
      await link.focus();
    } else {
      // Bounded Tab walk through the panel to the link.
      for (let i = 0; i < 200; i += 1) {
        if (await link.evaluate((el) => el === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
    }
    await expect(link).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(new RegExp(`${target.hash}$`));
    await expect(page.locator("dialog.settings-panel")).not.toBeVisible();
    const h1 = page.getByRole("heading", { level: 1, name: target.title });
    await expect(h1).toBeFocused();
    await expect(page).toHaveTitle(`${target.title} — Keepbook`);
  });
}

for (const width of [640, 320]) {
  test(`about pages read without horizontal overflow at ${width}px (#161)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const target of PAGES) {
      await page.goto(`${BASE}/${target.hash}`);
      await expect(page.getByRole("heading", { level: 1, name: target.title })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${target.hash} overflows horizontally at ${width}px`).toBeLessThanOrEqual(
        0,
      );
      await expect(page.getByRole("link", { name: "Back to library" })).toBeVisible();
    }
  });
}
