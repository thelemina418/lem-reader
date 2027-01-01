// tests/e2e/chrome/theme-appearance.spec.ts
// Issue #169 (ADR 0022) — a Theme is a family with a Light and a Dark
// version; Appearance (Light / Dark / Match system) picks which shows. Proven
// in the real browser (jsdom owns no layout/color truth):
//
//   TA-01 — switching: theme and appearance are independent radio groups;
//           each (theme, appearance) pick writes its palette to data-theme;
//           Paper + Dark paints Paper's own Dark version (#170).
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
//   TA-07 — issue #170: Paper Dark and High Contrast (Light + Dark) apply,
//           and their COMPUTED colors hold the policed contrast in-browser
//           (High Contrast: text ≥ 7:1, focus ring / hairline / ribbon
//           ≥ 4.5:1; the custom-ribbon walk is progress-ribbon.spec's).
//
// Harness reuse (REUSE-DO-NOT-FORK): BASE + wipeDatabase from
// ../annotations/_fixtures; the pagination DEV-hook readers from
// ../pagination/_harness.
import { test, expect, type Page } from "@playwright/test";
import { showSettingsGroup } from "../settings";
import { wipeDatabase, BASE } from "../annotations/_fixtures";
import {
  openPaginated,
  readPagination,
  waitForTurnAcknowledged,
  type PaginationDev,
} from "../pagination/_harness";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { gotoThenReload } from "../_navigation";

const MIRROR_KEY = "lem-settings-mirror-v1";

/** Open the settings panel on the shell (the custom-theme.spec entry). */
async function openSettings(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await page.getByRole("button", { name: "Reading settings" }).click();
  await showSettingsGroup(page, "Theme");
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
  // Issue #171 — a custom theme is made by duplicating one; it is listed
  // after the built-ins and follows the appearance like every theme.
  await page.getByRole("button", { name: "Duplicate Reading Room", exact: true }).click();
  await expect(themeRadio(page, "Reading Room copy")).toBeChecked();
  // Its editor loads, then takes focus and scrolls the panel: pick after that.
  await expect(page.getByLabel("Theme name", { exact: true })).toBeFocused();

  for (const { theme, appearance, palette } of [
    { theme: "Reading Room", appearance: "Dark", palette: "dark" },
    { theme: "Marxism", appearance: "Dark", palette: "marxism-dark" },
    { theme: "Marxism", appearance: "Light", palette: "marxism-light" },
    { theme: "Paper", appearance: "Light", palette: "sepia" },
    { theme: "Paper", appearance: "Dark", palette: "paper-dark" },
    { theme: "High Contrast", appearance: "Light", palette: "high-contrast-light" },
    { theme: "High Contrast", appearance: "Dark", palette: "high-contrast-dark" },
    { theme: "Reading Room copy", appearance: "Light", palette: "custom-light" },
    { theme: "Reading Room copy", appearance: "Dark", palette: "custom-dark" },
  ]) {
    await pick(page, theme, appearance);
    await expect(html(page), `${theme} ${appearance}`).toHaveAttribute("data-theme", palette);
    await expect(html(page)).toHaveAttribute("data-appearance", appearance.toLowerCase());
    // Choosing one never moves the other.
    await expect(themeRadio(page, theme)).toBeChecked();
    await expect(appearanceRadio(page, appearance)).toBeChecked();
  }
  // Every theme ships its own Dark version — no borrowed-version note.
  await pick(page, "Paper", "Dark");
  await expect(page.getByText(/still being made/)).toHaveCount(0);
  // The retired pride themes are not offered.
  await expect(page.getByRole("radio", { name: /pride/i })).toHaveCount(0);
});

// Issue #296 — a new theme's editor loads on its own time. Its arrival used to
// widen the panel (rewrapping the help text above the themes) and then scroll
// to its name field; between a press and its release, either one slid the
// theme out from under the pointer and the choice was lost. The editor's
// module is held here so it lands exactly mid-press.
test("a new theme's editor arriving mid-press does not undo the theme being chosen", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/CustomThemeBuilder/, async (route) => {
    await held;
    await route.continue();
  });
  await openSettings(page);
  await page.getByRole("button", { name: "Duplicate Reading Room", exact: true }).click();
  await expect(themeRadio(page, "Reading Room copy")).toBeChecked();

  const target = themeRadio(page, "Reading Room");
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  release();
  await expect(page.getByLabel("Theme name", { exact: true })).toBeVisible();
  await page.mouse.up();

  await expect(target).toBeChecked();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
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
  await showSettingsGroup(page, "Theme");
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
  // Block every script file so ONLY the inline index.html script runs. The
  // count proves the app was blocked, whatever its files are called.
  let blocked = 0;
  await page.route("**/*", (route) => {
    if (route.request().resourceType() !== "script") return route.fallback();
    blocked++;
    return route.abort();
  });
  // Leave the app beforeEach started: it is still running, and when its
  // settings load finishes it rewrites the mirror over the one planted below
  // (issue #296).
  await page.goto(`${BASE}/`);
  expect(blocked, "the app's scripts must be blocked").toBeGreaterThan(0);
  const cases = [
    { mirror: { theme: "marxism", appearance: "system" }, scheme: "dark", palette: "marxism-dark" },
    {
      mirror: { theme: "marxism", appearance: "system" },
      scheme: "light",
      palette: "marxism-light",
    },
    { mirror: { theme: "paper", appearance: "dark" }, scheme: "light", palette: "paper-dark" },
    {
      mirror: { theme: "high-contrast", appearance: "system" },
      scheme: "dark",
      palette: "high-contrast-dark",
    },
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
    await gotoThenReload(page, `${BASE}/`);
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

/** WCAG 2.x contrast between two computed `rgb(r, g, b)` colors. */
function contrastOf(a: string, b: string): number {
  const lum = (rgb: string) => {
    const [r, g, bl] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((c) => {
      const v = Number(c) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The palette's computed tokens, read off the document root as the
 * engine resolves them (custom properties → a probe's computed color). */
async function computedTokens(page: Page, props: readonly string[]) {
  return page.evaluate((props) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const out: Record<string, string> = {};
    for (const prop of props) {
      probe.style.color = `var(${prop})`;
      out[prop] = getComputedStyle(probe).color;
    }
    probe.remove();
    return out;
  }, props);
}

const NEW_VERSIONS = [
  { theme: "Paper", appearance: "Dark", palette: "paper-dark", text: 4.5, nonText: 3 },
  {
    theme: "High Contrast",
    appearance: "Light",
    palette: "high-contrast-light",
    text: 7,
    nonText: 4.5,
  },
  {
    theme: "High Contrast",
    appearance: "Dark",
    palette: "high-contrast-dark",
    text: 7,
    nonText: 4.5,
  },
] as const;

for (const version of NEW_VERSIONS) {
  test(`TA-07 ${version.theme} ${version.appearance} applies and holds its contrast in-browser`, async ({
    page,
  }) => {
    await openSettings(page);
    await pick(page, version.theme, version.appearance);
    await expect(html(page)).toHaveAttribute("data-theme", version.palette);
    await page.keyboard.press("Escape");
    await page.goto(`${BASE}/#/article/getting-started`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const t = await computedTokens(page, [
      "--surface",
      "--surface-raised",
      "--ink",
      "--ink-soft",
      "--accent",
      "--board",
      "--board-text",
      "--focus-ring",
      "--hairline",
      "--highlight",
    ]);
    // The painted page really is the palette (not a stale :root default).
    const body = await page.locator("body").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, fg: cs.color };
    });
    expect(body.bg).toBe(t["--surface"]);
    expect(body.fg).toBe(t["--ink"]);

    for (const [fg, bg] of [
      ["--ink", "--surface"],
      ["--ink", "--surface-raised"],
      ["--ink-soft", "--surface"],
      ["--accent", "--surface"],
      ["--board-text", "--board"],
      ["--ink", "--highlight"],
    ] as const) {
      expect(contrastOf(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(version.text);
    }
    for (const [fg, bg] of [
      ["--focus-ring", "--surface"],
      ["--accent", "--surface"], // the theme ribbon fill
    ] as const) {
      expect(contrastOf(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(version.nonText);
    }
    if (version.nonText > 3) {
      expect(
        contrastOf(t["--hairline"]!, t["--surface"]!),
        "hairline border",
      ).toBeGreaterThanOrEqual(version.nonText);
    }

    // The ribbon fill the reader sees on the page.
    const ribbon = await viewportFill(page).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(contrastOf(ribbon, t["--surface"]!), "theme ribbon").toBeGreaterThanOrEqual(
      version.nonText,
    );
  });
}
