// tests/e2e/chrome/shortcuts-dialog.spec.ts
// Issue #323 — Keyboard shortcuts (CONTEXT.md): ? opens one modal dialog
// listing the keys that work on what is up now; Escape closes it and focus
// goes back. It never opens from a field, the page's keys stand down while
// it is open, it is the topmost Escape rung (full-page reading stays on),
// and Settings → Keyboard opens it without a keyboard.
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { openPaginated } from "../pagination/_harness";
import { modeToggle, switchMode, waitForReadingSurface } from "../annotations/_fixtures";
import { openSettingsPanel, showSettingsGroup } from "../settings";

const FIXTURE = "essay-long-form";
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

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
    try {
      localStorage.removeItem("lem-settings-mirror-v1");
    } catch {
      // No storage: nothing mirrored either.
    }
  });
});

const dialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });
const group = (page: Page, name: string) => dialog(page).getByRole("region", { name });

test.describe("Keyboard shortcuts dialog (issue #323)", () => {
  test.setTimeout(60_000);

  test("paged: ? opens it over the reading; the page's keys stand down; Escape closes and focus returns", async ({
    page,
  }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    const contents = page.getByRole("button", { name: "Contents" });
    await contents.focus();

    await page.keyboard.press("?");
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("heading", { level: 2 })).toHaveText("Keyboard shortcuts");
    await expect(dialog(page).getByRole("button", { name: "Close" })).toBeFocused();
    await expect(group(page, "Turning pages")).toBeVisible();
    await expect(group(page, "Reading")).toContainText("Switch between pages and scrolling");
    await expect(group(page, "Highlights and notes")).toBeVisible();

    // The page's keys are the dialog's while it is open: M doesn't switch.
    const pressed = await modeToggle(page).getAttribute("aria-pressed");
    await page.keyboard.press("m");
    await expect(modeToggle(page)).toHaveAttribute("aria-pressed", pressed ?? "");

    const results = await new AxeBuilder({ page })
      .include("dialog.keyboard-shortcuts")
      .withTags(WCAG_TAGS)
      .analyze();
    expect(results.violations).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(contents).toBeFocused();

    // The close button closes it too.
    await page.keyboard.press("?");
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toBeHidden();
  });

  test("scrolling: no page keys listed", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("?");
    await expect(dialog(page)).toBeVisible();
    await expect(group(page, "Reading")).toBeVisible();
    await expect(group(page, "Turning pages")).toHaveCount(0);
  });

  test("Correction view: it shows the view's own keys", async ({ page }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await page.keyboard.press("c");
    await expect(page.getByRole("heading", { name: "Correction view" })).toBeVisible();
    await page.keyboard.press("?");
    await expect(dialog(page)).toBeVisible();
    await expect(group(page, "Correction view")).toContainText("Leave the Correction view");
    await expect(group(page, "Reading")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole("heading", { name: "Correction view" })).toBeVisible();
  });

  test("full page: the dialog is the topmost Escape rung; the mode stays on under it", async ({
    page,
  }) => {
    // Real browser fullscreen keeps the first Escape for itself (Firefox
    // headless grants it); the ladder is the page's own ordering, so the
    // Fullscreen API is reported unavailable here (in the live document:
    // the article opens by a hash change, so no init script would run).
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await page.evaluate(() => {
      Object.defineProperty(Document.prototype, "fullscreenEnabled", {
        configurable: true,
        get: () => false,
      });
    });
    const fullPageOn = () =>
      page.evaluate(() => document.documentElement.hasAttribute("data-full-page"));
    await page.keyboard.press("f");
    await expect.poll(fullPageOn).toBe(true);
    await page.keyboard.press("?");
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    // Past the ladder's deferred last rung: still on.
    await page.waitForTimeout(100);
    expect(await fullPageOn()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(fullPageOn).toBe(false);
  });

  test("never from a field; Settings → Keyboard opens it without a keyboard", async ({ page }) => {
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    const panel = await openSettingsPanel(page);
    // ? typed into the search field is a character, not the shortcut.
    const search = panel.getByRole("searchbox");
    await search.fill("");
    await search.press("?");
    await expect(search).toHaveValue("?");
    await expect(dialog(page)).toBeHidden();
    await search.fill("");

    await showSettingsGroup(page, "Keyboard");
    await panel.getByRole("button", { name: "Show keyboard shortcuts" }).click();
    await expect(panel).toBeHidden();
    await expect(dialog(page)).toBeVisible();
    await expect(group(page, "Reading")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "Reading settings" })).toBeFocused();
  });

  test("Settings offers it only while a reading is open", async ({ page }) => {
    await page.goto(`${BASE}/`);
    const panel = await openSettingsPanel(page);
    await showSettingsGroup(page, "Keyboard");
    await expect(panel.getByRole("button", { name: "Show keyboard shortcuts" })).toHaveCount(0);
  });
});
