// tests/e2e/chrome/theme-appearance.spec.ts
// Issue #169 (ADR 0022) — a Theme is a family with a Light and a Dark
// version; Appearance (Light / Dark / Match system) picks which shows. Proven
// in the real browser (jsdom owns no layout/color truth):
//
//   TA-01 — switching: theme and appearance are independent radio groups;
//           each (theme, appearance) pick writes its palette to data-theme,
//           Paper + Dark borrows Reading Room Dark (until #170).
//   TA-02 — Match system follows prefers-color-scheme LIVE
//           (page.emulateMedia); a pinned Light/Dark ignores the system.
//   TA-03 — the D shortcut flips the version from the reader without moving
//           the reading position; under reduced motion nothing animates.
//   TA-04 — retired themes: a stored Bi pride row lands on Reading Room
//           Dark with a one-time calm notice; Dismiss persists.
//   TA-05 — pre-paint: the index.html mirror hint resolves (theme,
//           appearance) — including Match system — before React mounts.
//   TA-06 — Marxism (ADR 0007) keeps its banner wash in both versions, and
//           the wash never leaks into the flat themes.
//
// Harness reuse (REUSE-DO-NOT-FORK): BASE + wipeDatabase from
// ../annotations/_fixtures; the pagination DEV-hook readers from
// ../pagination/_harness.
import { test, expect, type Page } from "@playwright/test";
import { expandSettingsGroup } from "../settings";
import { wipeDatabase, BASE } from "../annotations/_fixtures";
import {
  openPaginated,
  readPagination,
  waitForTurnAcknowledged,
  type PaginationDev,
} from "../pagination/_harness";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";

const MIRROR_KEY = "lem-settings-mirror-v1";

/** Open the settings panel on the shell (the custom-theme.spec entry). */
async function openSettings(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await page.getByRole("button", { name: "Reading settings" }).click();
  await expandSettingsGroup(page, "Appearance");
  await expect(page.locator("dialog.settings-panel")).toBeVisible();
}

function themeRadio(page: Page, name: string) {
  return page.getByRole("group", { name: /^Theme/ }).getByRole("radio", { name, exact: true });
}

function appearanceRadio(page: Page, name: string) {
  return page
    .getByRole("group", { name: /^Light or dark/ })
    .getByRole("radio", { name, exact: true });
}

async function pick(page: Page, theme: string, appearance: string): Promise<void> {
  await themeRadio(page, theme).click();
  await appearanceRadio(page, appearance).click();
}

const html = (page: Page) => page.locator("html");

/** The reader's viewport hairline fill (the banner-wash host). */
function viewportFill(page: Page) {
  return page.locator(".progress-hairline-viewport .progress-hairline-fill");
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await wipeDatabase(page);
});

test("TA-01 theme and appearance are independent choices", async ({ page }) => {
  await openSettings(page);
  // A new reader: Reading Room, Match system (light context → Light).
  await expect(themeRadio(page, "Reading Room")).toBeChecked();
  await expect(appearanceRadio(page, "Match system")).toBeChecked();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await expect(html(page)).toHaveAttribute("data-appearance", "light");

  for (const { theme, appearance, palette } of [
    { theme: "Reading Room", appearance: "Dark", palette: "dark" },
    { theme: "Marxism", appearance: "Dark", palette: "marxism-dark" },
    { theme: "Marxism", appearance: "Light", palette: "marxism-light" },
    { theme: "Paper", appearance: "Light", palette: "sepia" },
    // Paper has no Dark version yet (#170) — it borrows Reading Room Dark,
    // and the panel says so plainly.
    { theme: "Paper", appearance: "Dark", palette: "dark" },
    { theme: "Custom", appearance: "Light", palette: "custom-light" },
    { theme: "Custom", appearance: "Dark", palette: "custom-dark" },
  ]) {
    await pick(page, theme, appearance);
    await expect(html(page), `${theme} ${appearance}`).toHaveAttribute("data-theme", palette);
    await expect(html(page)).toHaveAttribute("data-appearance", appearance.toLowerCase());
    // Choosing one never moves the other.
    await expect(themeRadio(page, theme)).toBeChecked();
    await expect(appearanceRadio(page, appearance)).toBeChecked();
  }
  await pick(page, "Paper", "Dark");
  await expect(page.getByText(/Paper's Dark version is still being made/)).toBeVisible();
  // The retired pride themes are not offered.
  await expect(page.getByRole("radio", { name: /pride/i })).toHaveCount(0);
});

test("TA-02 Match system follows prefers-color-scheme live; a pinned version does not", async ({
  page,
}) => {
  await openSettings(page);
  await themeRadio(page, "Marxism").click();
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-light");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-dark");
  await expect(html(page)).toHaveAttribute("data-appearance", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-light");

  // Pinned Light ignores a dark system.
  await appearanceRadio(page, "Light").click();
  await page.emulateMedia({ colorScheme: "dark" });
  // Give the media-change listener a frame to (wrongly) react.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-light");

  // Back to Match system under the dark system → the Dark version.
  await appearanceRadio(page, "Match system").click();
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-dark");
});

test("TA-03 the D shortcut swaps colors without moving the reading position", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await openPaginated(page, "essay-long-form");
  const start = (await readPagination(page)) as PaginationDev;
  await page.keyboard.press("ArrowRight");
  const turned = await waitForTurnAcknowledged(page, start, "next");
  expect(turned.currentPageIdx).toBeGreaterThan(0);
  await expect(html(page)).toHaveAttribute("data-theme", "light");

  await page.keyboard.press("d");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(page.getByText("Dark appearance.")).toBeAttached();
  // Two frames: any (wrong) repagination would have published by now.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  const afterDark = (await readPagination(page)) as PaginationDev;
  expect(afterDark.currentPageIdx).toBe(turned.currentPageIdx);
  expect(afterDark.anchorOffset).toBe(turned.anchorOffset);

  // Reduced motion: the swap is instant — no color transition anywhere on
  // the page frame.
  for (const selector of ["html", "body", ".app-header", ".page-fragment"]) {
    const durations = await page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(
      durations.split(",").every((d) => parseFloat(d) === 0),
      `${selector} transition`,
    ).toBe(true);
  }

  // D again: back to Light, still the same page. The flip PINNED the
  // appearance — the system no longer drives it.
  await page.keyboard.press("D");
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  const afterLight = (await readPagination(page)) as PaginationDev;
  expect(afterLight.currentPageIdx).toBe(turned.currentPageIdx);
  expect(afterLight.anchorOffset).toBe(turned.anchorOffset);
});

/** Write a pre-#169 reader-prefs row straight into Dexie (the
 * custom-theme.spec seedLegacyCustomRow discipline). */
async function seedLegacyThemeRow(page: Page, theme: string): Promise<void> {
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Getting started with Keepbook", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  const { appearance: _appearance, ...rest } = DEFAULT_SETTINGS;
  const value = { ...rest, schemaVersion: 9, theme };
  await page.evaluate(async (value) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("settings", "readwrite");
    tx.objectStore("settings").put({ key: "reader-prefs", value });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    localStorage.removeItem("lem-settings-mirror-v1");
  }, value);
}

test("TA-04 a retired Bi pride reader lands on Reading Room Dark with a one-time notice", async ({
  page,
}) => {
  await seedLegacyThemeRow(page, "bi-dark");
  await page.reload();
  const notice = page.getByRole("region", { name: "The Bi pride theme is resting for now" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Reading Room, Dark");
  // Calm: a static region, never an alert or a live announcement.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");

  // The migrated reader's appearance is PINNED (never Match system): a light
  // system keeps the Dark version.
  await page.getByRole("button", { name: "Reading settings" }).click();
  await expandSettingsGroup(page, "Appearance");
  await expect(themeRadio(page, "Reading Room")).toBeChecked();
  await expect(appearanceRadio(page, "Dark")).toBeChecked();
  await page.keyboard.press("Escape");

  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();

  // Persisted: the notice never returns.
  await page.waitForTimeout(700); // the ~400ms settings debounce
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Getting started with Keepbook", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/theme is resting for now/)).toHaveCount(0);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
});

test("TA-05 the pre-paint hint resolves theme × appearance before React mounts", async ({
  page,
}) => {
  // Block the app bundle so ONLY the index.html script runs.
  await page.route(/\/src\/main\.tsx/, (route) => route.abort());
  const cases = [
    { mirror: { theme: "marxism", appearance: "system" }, scheme: "dark", palette: "marxism-dark" },
    {
      mirror: { theme: "marxism", appearance: "system" },
      scheme: "light",
      palette: "marxism-light",
    },
    { mirror: { theme: "paper", appearance: "dark" }, scheme: "light", palette: "dark" },
    { mirror: { theme: "reading-room", appearance: "light" }, scheme: "dark", palette: "light" },
    // A pre-#169 mirror (first load after upgrading) paints its old palette;
    // a retired pride mirror paints the Reading Room version it lands on.
    { mirror: { theme: "sepia" }, scheme: "dark", palette: "sepia" },
    { mirror: { theme: "bi-dark" }, scheme: "light", palette: "dark" },
  ] as const;
  for (const { mirror, scheme, palette } of cases) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
      MIRROR_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, ...mirror }),
    ] as const);
    await page.goto(`${BASE}/`);
    await page.reload();
    await expect(html(page), JSON.stringify(mirror)).toHaveAttribute("data-theme", palette);
  }
});

const MARXISM = [
  {
    appearance: "Light",
    literal: "marxism-light",
    band: "rgb(63, 20, 27)", // #3f141b — the deep oxblood enamel (ADR 0007)
    ribbonLead: "rgb(143, 20, 32)", // #8f1420 — the banner wash's leading edge
  },
  {
    appearance: "Dark",
    literal: "marxism-dark",
    band: "rgb(11, 1, 3)", // #0b0103 — the deep-red enamel (ADR 0007)
    ribbonLead: "rgb(192, 32, 46)", // #c0202e — the dark banner wash's leading edge
  },
] as const;

for (const version of MARXISM) {
  test(`TA-06 Marxism ${version.appearance}: the banner wash applies and survives a reload`, async ({
    page,
  }) => {
    await openSettings(page);
    await pick(page, "Marxism", version.appearance);
    await expect(html(page)).toHaveAttribute("data-theme", version.literal);
    await expect(page.locator(".app-header")).toHaveCSS("background-color", version.band);

    await page.keyboard.press("Escape");
    await page.goto(`${BASE}/#/article/getting-started`);
    // At progress 0 the fill is a zero-width box — computed style, not visibility.
    const image = await viewportFill(page).evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(image).toContain("linear-gradient");
    expect(image).toContain(version.ribbonLead);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(html(page)).toHaveAttribute("data-theme", version.literal);
    await expect(page.locator(".app-header")).toHaveCSS("background-color", version.band);
  });
}

test("TA-06 leaving Marxism restores the flat enamel (no wash leak)", async ({ page }) => {
  await openSettings(page);
  await pick(page, "Marxism", "Dark");
  await expect(html(page)).toHaveAttribute("data-theme", "marxism-dark");
  await pick(page, "Reading Room", "Light");
  await expect(html(page)).toHaveAttribute("data-theme", "light");

  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/#/article/getting-started`);
  expect(await viewportFill(page).evaluate((el) => getComputedStyle(el).backgroundImage)).toBe(
    "none",
  );
  expect(await viewportFill(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    "rgb(34, 96, 74)", // #22604a — the Reading Room Light bottle green
  );
});
