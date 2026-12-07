import { expandSettingsGroup } from "../settings";
// tests/e2e/chrome/custom-theme.spec.ts
// Issues #86/#120/#146/#171 (decision #73, ADR 0022) — named custom themes
// and the side-by-side Light/Dark builder, proven in the real browser
// (jsdom owns no layout/color truth — the Pitfall 2 discipline):
//
//   CT-01 — keyboard-complete: Duplicate is reachable and operable from the
//           keyboard; focus lands in the new theme's name field; the theme
//           radio group (built-ins, then custom themes) moves with arrows;
//           the disclosure toggles; every color picker + hex field in BOTH
//           versions is labeled and focusable; the :focus-visible ring
//           shows. #164 — no numerical readouts, no room terminology.
//   CT-02 — live apply: a hex commit in the shown version writes the
//           resolved palette INLINE on <html> and the computed body paint
//           follows; a non-green accent repaints the band.
//   CT-03 — the contrast guardrail per version (#164 presentation).
//   CT-04 — persistence: BOTH versions edited side by side survive a reload
//           (flipping the appearance paints the other version's edit), and
//           so does the name.
//   CT-05 — the resets: "Reset Light to base colors" restores that version
//           only, staying custom; the panel-wide Reset drops every custom
//           theme.
//   CT-06 — layout + axe: Light and Dark sit side by side on a wide
//           viewport and stack at a narrow one; axe (WCAG 2.2 AA) on the
//           open dialog with the builder live.
//   CT-07 — create / duplicate / rename / delete: a copy of Paper, renamed;
//           a copy of THAT custom theme; deleting the active theme lands on
//           the theme it was duplicated from, then on Paper — the
//           appearance kept throughout.
//   CT-08 — migration: a legacy ONE-slot record (pre-#120) seeded straight
//           into Dexie hydrates as ONE custom theme named "Custom" with the
//           edited Dark version byte-exact and Reading Room's Light.
//   CT-09 — the #146 chrome: a non-green accent renders a matching band in
//           BOTH versions, each in its own light/dark register.
//
// Harness reuse (REUSE-DO-NOT-FORK): BASE + wipeDatabase from
// ../annotations/_fixtures; the axe serious-only gate from a11y.spec.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wipeDatabase, BASE } from "../annotations/_fixtures";

// CT-06 scans the FULL 2.2 AA rule set the header claims: axe's wcag22a/
// wcag22aa tags on top of the 2.0/2.1 set the other specs scan.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"] as const;

/** Open the settings panel on the shell (the a11y.spec entry). */
async function openSettings(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await page.getByRole("button", { name: "Reading settings" }).click();
  await expandSettingsGroup(page, "Appearance");
  await expect(page.locator("dialog.settings-panel")).toBeVisible();
}

/** The theme radios (#169 — scoped: the progress ribbon has its own
 * "Custom" radio). */
function themeRadio(page: Page, name: string) {
  return page.getByRole("group", { name: /^Theme/ }).getByRole("radio", { name, exact: true });
}

/** The Light / Dark / Match system radios (#169). */
function appearanceRadio(page: Page, name: string) {
  return page
    .getByRole("group", { name: /^Light or dark/ })
    .getByRole("radio", { name, exact: true });
}

/** One version's editor (#171 — "Light version" / "Dark version"). */
function version(page: Page, name: "Light" | "Dark") {
  return page.getByRole("group", { name: `${name} version`, exact: true });
}

/** A labeled hex field inside one version (exact — "Text hex value" must
 * not hit "Header text hex value"). */
function hexField(page: Page, which: "Light" | "Dark", label: string) {
  return version(page, which).getByLabel(`${label} hex value`, { exact: true });
}

/** An inline custom property on <html> (the inline writes ARE the theme). */
async function inlineToken(page: Page, prop: string): Promise<string> {
  return page.evaluate((p) => document.documentElement.style.getPropertyValue(p), prop);
}

/** Pick an appearance, duplicate the built-in `source`, and wait for the
 * new theme's editor. */
async function duplicate(
  page: Page,
  source: string,
  appearance: "Light" | "Dark" = "Light",
): Promise<void> {
  await appearanceRadio(page, appearance).check();
  await themeRadio(page, source).check();
  await page.getByRole("button", { name: `Duplicate ${source}`, exact: true }).click();
  await expect(themeRadio(page, `${source} copy`)).toBeChecked();
  await expect(page.locator("details.custom-theme-builder")).toHaveAttribute("open", "");
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme",
    appearance === "Light" ? "custom-light" : "custom-dark",
  );
}

/** WCAG contrast of two inline tokens, computed in-page (the test owns the
 * math; the app owns the tokens). */
async function inlineRatio(page: Page, a: string, b: string): Promise<number> {
  return page.evaluate(
    ([pa, pb]) => {
      const lin = (c: number): number => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      const lum = (hex: string): number => {
        const n = parseInt(hex.slice(1), 16);
        return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
      };
      const style = document.documentElement.style;
      const la = lum(style.getPropertyValue(pa as string));
      const lb = lum(style.getPropertyValue(pb as string));
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    },
    [a, b],
  );
}

/** Seed a pre-#120 reader-prefs row directly into Dexie (raw IndexedDB —
 * the seedHighlightRecord discipline in ../annotations/_fixtures.ts). The
 * record carries ONE deliberately uppercase edited token so the byte-exact
 * migration (storage-layer case preservation) is visible. After wipeDatabase,
 * hash-only navigation can leave the old Library DOM mounted with its Dexie
 * connection closed. Reload to re-declare the schema, then await a completed
 * repository read BEFORE raw open: polling indexedDB.open can itself create
 * an empty database rather than observe app readiness (the collections and
 * a11y seeded-panel setup precedent). */
async function seedLegacyCustomRow(page: Page): Promise<void> {
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Getting started with Keepbook", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const legacyRow = {
      key: "reader-prefs",
      value: {
        schemaVersion: 4,
        font: "serif",
        size: 18,
        measure: 64,
        spacing: "comfortable",
        theme: "custom",
        customTheme: {
          baseTheme: "dark",
          tokens: {
            surface: "#1b1814",
            surfaceRaised: "#26221c",
            ink: "#EDE6D9",
            accent: "#c49a6c",
            hairline: "#3a3328",
          },
        },
        animatePageTurns: false,
        readingMode: "paginated",
        rate: 1,
        librarySort: "recently-added",
      },
    };
    const tx = db.transaction("settings", "readwrite");
    tx.objectStore("settings").put(legacyRow);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    // A stale mirror must not outshout the seeded Dexie truth.
    localStorage.removeItem("lem-settings-mirror-v1");
  });
}

test.describe("Named custom themes (#171) — side-by-side Light/Dark builder", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  test("keyboard-complete: Duplicate, name focus, radio arrows, both versions labeled, visible focus (CT-01)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openSettings(page);
    await appearanceRadio(page, "Light").check();

    // Duplicate is a native button reached and pressed from the keyboard.
    const dup = page.getByRole("button", { name: "Duplicate Reading Room", exact: true });
    await dup.focus();
    await page.keyboard.press("Enter");
    await expect(themeRadio(page, "Reading Room copy")).toBeChecked();
    // Focus moves into the new theme's name field; typing renames it.
    const name = page.getByLabel("Theme name", { exact: true });
    await expect(name).toBeFocused();
    await page.keyboard.type("Lamplight");
    await expect(themeRadio(page, "Lamplight")).toBeChecked();

    // The picker lists the built-ins then the custom theme, one radio
    // group; arrows move between them natively.
    await expect(page.getByRole("group", { name: /^Theme/ }).getByRole("radio")).toHaveCount(5);
    await themeRadio(page, "Lamplight").focus();
    await page.keyboard.press("ArrowUp");
    await expect(themeRadio(page, "High Contrast")).toBeChecked();
    await expect(page.locator("details.custom-theme-builder")).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(themeRadio(page, "Lamplight")).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-light");

    // The disclosure toggles from the keyboard (native <details>).
    const builder = page.locator("details.custom-theme-builder");
    const summary = builder.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(version(page, "Light")).toBeVisible();
    const ring = await summary.evaluate((el) => {
      const st = getComputedStyle(el);
      return { style: st.outlineStyle, width: st.outlineWidth };
    });
    expect(ring.style).not.toBe("none");
    expect(parseInt(ring.width, 10)).toBeGreaterThanOrEqual(2);

    // Every color picker + hex field in BOTH versions is labeled and
    // focusable.
    for (const which of ["Light", "Dark"] as const) {
      for (const label of [
        "Surface",
        "Raised surface",
        "Text",
        "Accent",
        "Hairline",
        "Header background",
        "Header text",
        "Selected background",
        "Borders and focus",
      ]) {
        const swatch = version(page, which).getByLabel(`${label} color`, { exact: true });
        const hex = hexField(page, which, label);
        await expect(swatch).toBeVisible();
        await swatch.focus();
        await expect(swatch).toBeFocused();
        await hex.focus();
        await expect(hex).toBeFocused();
      }
    }

    // #164 — no room terminology, no numerical readouts, silence while the
    // colors are fine.
    const panelText = await page.locator("dialog.settings-panel").textContent();
    expect(panelText).not.toMatch(/(?<!reading )room|lit board|brass|\bband\b/i);
    expect(panelText).not.toMatch(/\d:\d/);
    await expect(page.locator(".custom-theme-warning")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Improve readability/ })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: /pride/i })).toHaveCount(0);
  });

  test("a hex commit in the shown version applies inline and recomputes the paint (CT-02)", async ({
    page,
  }) => {
    await openSettings(page);
    await duplicate(page, "Reading Room", "Light");

    await hexField(page, "Light", "Surface").fill("#123456");
    expect(await inlineToken(page, "--surface")).toBe("#123456");
    expect(await inlineToken(page, "--ink")).toBe("#1c1f1d");
    expect(await inlineToken(page, "--highlight")).toMatch(/^#[0-9a-f]{6}$/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      "rgb(18, 52, 86)",
    );

    // An edit to the Dark version (not shown) leaves the document alone.
    await hexField(page, "Dark", "Surface").fill("#0a0b0c");
    expect(await inlineToken(page, "--surface")).toBe("#123456");

    // #146 — the band follows a crimson accent (never the preset enamel).
    const bandBefore = await inlineToken(page, "--board");
    await hexField(page, "Light", "Accent").fill("#a12345");
    const board = await inlineToken(page, "--board");
    expect(board).toMatch(/^#[0-9a-f]{6}$/);
    expect(board).not.toBe(bandBefore);
    expect(board).not.toBe("#1d3128");
  });

  test("a hard-to-read pair warns in ITS version; Improve readability fixes that pair only (CT-03)", async ({
    page,
  }) => {
    await openSettings(page);
    await duplicate(page, "Reading Room", "Light");
    await hexField(page, "Light", "Text").fill("#f7f7f5");
    await expect(version(page, "Light").locator(".custom-theme-warning")).toBeVisible();
    await expect(version(page, "Dark").locator(".custom-theme-warning")).toHaveCount(0);
    await version(page, "Light")
      .getByRole("button", { name: "Improve readability (Light)" })
      .click();
    await expect(page.locator(".custom-theme-warning")).toHaveCount(0);
    expect(await inlineRatio(page, "--ink", "--surface")).toBeGreaterThanOrEqual(4.5);
    expect(await inlineToken(page, "--surface")).toBe("#f7f7f5");
    expect(await inlineToken(page, "--accent")).toBe("#22604a");

    // #146 — a chrome pair: the band moves, the band text stays derived.
    await hexField(page, "Light", "Header background").fill("#f5f5f0");
    await expect(version(page, "Light").locator(".custom-theme-warning")).toBeVisible();
    await version(page, "Light")
      .getByRole("button", { name: "Improve readability (Light)" })
      .click();
    await expect(page.locator(".custom-theme-warning")).toHaveCount(0);
    expect(await inlineRatio(page, "--board-text", "--board")).toBeGreaterThanOrEqual(4.5);
    expect(await inlineToken(page, "--board")).not.toBe("#f5f5f0");
  });

  test("both versions edited side by side survive a reload, with the name (CT-04)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openSettings(page);
    await duplicate(page, "Paper", "Light");
    await page.getByLabel("Theme name", { exact: true }).fill("Evening");
    await hexField(page, "Light", "Text").fill("#123456");
    await hexField(page, "Dark", "Surface").fill("#223344");
    // Let the debounced save land before tearing the page down.
    await page.waitForTimeout(700);

    await page.reload();
    await expect(page.getByRole("button", { name: "Reading settings" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-light");
    expect(await inlineToken(page, "--ink")).toBe("#123456");
    expect(await inlineToken(page, "--surface")).toBe("#f0e8d5"); // Paper Light's seed

    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    await expect(themeRadio(page, "Evening")).toBeChecked();
    await appearanceRadio(page, "Dark").check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-dark");
    expect(await inlineToken(page, "--surface")).toBe("#223344");
    expect(await inlineToken(page, "--ink")).toBe("#ebe2cf"); // Paper Dark's seed
  });

  test("Reset Light to base keeps the Dark edit; the panel Reset drops every custom theme (CT-05)", async ({
    page,
  }) => {
    await openSettings(page);
    await duplicate(page, "Reading Room", "Light");
    await hexField(page, "Light", "Text").fill("#123456");
    await hexField(page, "Dark", "Text").fill("#654321");

    await page.getByRole("button", { name: "Reset Light to base colors" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-light");
    expect(await inlineToken(page, "--ink")).toBe("#1c1f1d");
    await expect(hexField(page, "Dark", "Text")).toHaveValue("#654321");

    await page.getByRole("button", { name: "Reset to defaults" }).click();
    await expect(page.locator("details.custom-theme-builder")).toHaveCount(0);
    await expect(themeRadio(page, "Reading Room copy")).toHaveCount(0);
    await expect(page.getByRole("group", { name: /^Theme/ }).getByRole("radio")).toHaveCount(4);
  });

  test("Light and Dark sit side by side when wide, stack when narrow; axe clean (CT-06)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openSettings(page);
    await duplicate(page, "Reading Room", "Dark");
    const light = await version(page, "Light").boundingBox();
    const dark = await version(page, "Dark").boundingBox();
    expect(light && dark).toBeTruthy();
    expect(Math.abs(light!.y - dark!.y)).toBeLessThan(2);
    expect(dark!.x).toBeGreaterThan(light!.x + light!.width - 1);
    // Each version shows its own live preview.
    await expect(version(page, "Light").locator(".custom-theme-preview")).toBeVisible();
    await expect(version(page, "Dark").locator(".custom-theme-preview")).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags([...WCAG_TAGS])
      .include("dialog.settings-panel")
      .analyze();
    const serious = results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

    // Narrow: stacked, Light first, and no horizontal overflow in the sheet.
    await page.setViewportSize({ width: 600, height: 900 });
    const lightN = await version(page, "Light").boundingBox();
    const darkN = await version(page, "Dark").boundingBox();
    expect(darkN!.y).toBeGreaterThanOrEqual(lightN!.y + lightN!.height - 1);
    const overflow = await page
      .locator("dialog.settings-panel")
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("create, duplicate, rename, delete — deleting the active theme lands on its source (CT-07)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openSettings(page);
    await duplicate(page, "Paper", "Dark");
    const name = page.getByLabel("Theme name", { exact: true });
    await name.fill("Evening");
    await expect(themeRadio(page, "Evening")).toBeChecked();

    // Duplicate the custom theme itself: both its versions are copied.
    await hexField(page, "Dark", "Text").fill("#654321");
    await page.getByRole("button", { name: "Duplicate Evening", exact: true }).click();
    await expect(themeRadio(page, "Evening copy")).toBeChecked();
    await expect(hexField(page, "Dark", "Text")).toHaveValue("#654321");
    await expect(page.getByRole("group", { name: /^Theme/ }).getByRole("radio")).toHaveCount(6);

    // Delete the active copy: asks first, then lands on Evening.
    await page.getByRole("button", { name: "Delete theme" }).click();
    await expect(
      page.getByText("Delete “Evening copy”? This device switches to Evening."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Keep theme" })).toBeFocused();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(themeRadio(page, "Evening")).toBeChecked();
    await expect(themeRadio(page, "Evening copy")).toHaveCount(0);
    await expect(appearanceRadio(page, "Dark")).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-dark");

    // Delete Evening (its editor starts collapsed — only a fresh duplicate
    // opens itself): lands on Paper (its source), Dark kept, focus on it.
    await page.locator("details.custom-theme-builder summary").click();
    await page.getByRole("button", { name: "Delete theme" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(themeRadio(page, "Paper")).toBeChecked();
    await expect(themeRadio(page, "Paper")).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "paper-dark");
    await expect(page.locator("details.custom-theme-builder")).toHaveCount(0);
  });

  test("a pre-#120 one-slot record migrates into ONE theme named Custom (CT-08)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto(`${BASE}/#/`);
    await expect(page.getByRole("button", { name: "Reading settings" })).toBeVisible();
    await seedLegacyCustomRow(page);
    await page.reload();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-dark");
    expect(await inlineToken(page, "--ink")).toBe("#ede6d9");
    expect(await inlineToken(page, "--surface")).toBe("#1b1814");

    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    await expect(themeRadio(page, "Custom")).toBeChecked();
    await expect(page.getByRole("group", { name: /^Theme/ }).getByRole("radio")).toHaveCount(5);
    await page.locator("details.custom-theme-builder summary").click();
    // The stored record keeps its seeded uppercase case (never coerced).
    await expect(hexField(page, "Dark", "Text")).toHaveValue("#EDE6D9");
    // The missing Light version came from Reading Room's Light.
    await expect(hexField(page, "Light", "Surface")).toHaveValue("#f7f7f5");
    await expect(hexField(page, "Light", "Text")).toHaveValue("#1c1f1d");
  });

  test("a non-green accent renders a matching band in BOTH versions, register-aware (CT-09)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openSettings(page);
    await duplicate(page, "Reading Room", "Light");
    await hexField(page, "Light", "Accent").fill("#a12345");
    await hexField(page, "Dark", "Accent").fill("#a12345");
    const lightBoard = await inlineToken(page, "--board");
    const lightBrass = await inlineToken(page, "--brass");
    expect(lightBoard).not.toBe("#1d3128");
    expect(lightBrass).not.toBe("#8a6a24");

    await appearanceRadio(page, "Dark").check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-dark");
    const darkBoard = await inlineToken(page, "--board");
    const darkBrass = await inlineToken(page, "--brass");
    expect(darkBoard).not.toBe("#1d3128");
    expect(darkBoard).not.toBe(lightBoard);
    expect(darkBrass).not.toBe(lightBrass);
  });
});
