// tests/e2e/annotations/highlight-colors.spec.ts
// Issue #118 + #175 — named highlight colors in the reader; issue #222 — the
// five slot pills are THE color controls of the annotation panel (the
// named-color radio picker is gone). The pills are exposed DIRECTLY in the
// lightweight highlight controls (mark activation); applying a slot recolors
// the mark in BOTH reading modes; the choice persists; every pill carries its
// text label. Cells:
//   1. Create (Default) → apply slot 3 (Green) in the controls → the Dexie
//      row carries "green", the mark renders .color-green in paginated AND
//      scrolling modes, and the full reload re-renders it from the persisted
//      record (AC: creation, editing, both reading modes, persistence).
//   2. Keyboard/screen-reader path: the focused mark + Enter exposes the
//      CONTROLS (focus moves into them); the slot pills are native buttons
//      (keyboard-operable); the mark's aria-label announces the named color
//      (AC: keyboard + screen-reader access; color never the sole identifier).
//   3. An older (pre-#118) highlight — the row's color field stripped via
//      raw IndexedDB — renders the Default fill until the reader changes
//      it (AC: older highlights use Default until explicitly changed).
//   4. Theme contrast: with the Night preset AND a Custom theme active, the
//      mark's computed fill equals the theme's --highlight-green token (the
//      unit suite pins ink-on-fill ≥ 4.5:1 for every theme; this cell
//      proves the token swap reaches the mark).
//   5. Zoom/reflow (the high-zoom.spec discipline): at the WCAG 1.4.10
//      320px reflow target the colored mark + the pill row survive (class +
//      labels + operability), and the 400% CSS-zoom secondary pass asserts
//      survival only.
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expandSettingsGroup } from "../settings";
import {
  BASE,
  FIXTURES,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  switchMode,
  openHighlightControls,
  highlightControls,
} from "./_fixtures";
// Issue #185 round 5 — the verified-quiet scroll settle (the 250ms guess
// this spec's zoom cell rode was exposed by the 5-worker quiet gate).
import { settledScrollY } from "../location-readiness";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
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

/** Read the first highlight row straight from Dexie (raw IndexedDB). */
async function readFirstHighlightRow(page: Page): Promise<{
  id: string;
  color?: string;
} | null> {
  return await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("highlights", "readonly");
          const cursor = tx.objectStore("highlights").openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            resolve(c ? (c.value as { id: string; color?: string }) : null);
            db.close();
          };
          cursor.onerror = () => reject(cursor.error);
        };
        req.onerror = () => reject(req.error);
      }),
    undefined,
  );
}

/** Strip the color field off every highlight row (the pre-#118 row shape). */
async function stripColorFields(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("highlights", "readwrite");
    const store = tx.objectStore("highlights");
    const rows = store.getAll();
    rows.onsuccess = () => {
      for (const row of rows.result as Record<string, unknown>[]) {
        delete row.color;
        store.put(row);
      }
    };
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

/** Create one highlight from the first text-bearing block + close the
 * writing-only editor (the N shortcut path). */
async function createHighlight(page: Page) {
  const blockIdx = await findFirstBlockWithText(page, 24);
  expect(blockIdx).not.toBe(-1);
  await selectRangeInBlock(page, blockIdx, 0, 18);
  await page.keyboard.press("n");
  const editor = page.locator("#highlight-popover");
  await expect(editor).toBeVisible();
  await editor.locator(".highlight-popover-done").click();
  await expect(editor).not.toBeVisible();
}

/** Dismiss the lightweight controls with Escape from INSIDE them (focus is
 * on a control after a pill activation) — focus returns to the <mark>. */
async function dismissControls(page: Page) {
  await page.keyboard.press("Escape");
  await expect(highlightControls(page)).not.toBeVisible();
}

test.describe("highlight colors in the reader (issue #118 + #175; #222 slot pills)", () => {
  test("create default → apply slot 3 (Green) in the controls → persists, renders in both modes, announces in the label", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await createHighlight(page);
    const controls = await openHighlightControls(page);

    // The panel's ONE color control: five slot pills, each an action button
    // carrying its VISIBLE text label (color never the sole identifier).
    for (const name of [
      "Apply slot 1: Default",
      "Apply slot 2: Yellow",
      "Apply slot 3: Green",
      "Apply slot 4: Blue",
      "Apply slot 5: Pink",
    ]) {
      await expect(
        controls.getByRole("button", { name }),
        `the pill ${name} is a labelled action button`,
      ).toBeVisible();
    }
    // Action buttons, not radios — no checked/current state to read.
    await expect(controls.getByRole("radio")).toHaveCount(0);

    // Pagination geometry baseline: the apply below must not reflow the
    // article (the color fill swap touches no layout property), so the
    // page indicator's "N of M" text is byte-identical across the apply.
    // The load-bearing invariant is the TOTAL M — compared across the apply
    // AND across the reload below.
    const indicator = page.locator(".page-indicator");
    const indicatorBefore = await indicator.textContent();
    const totalBefore = indicatorBefore?.match(/of (.+)$/)?.[1];

    await controls.getByRole("button", { name: "Apply slot 3: Green" }).click();
    await dismissControls(page);

    // The Dexie row carries the named color.
    await expect.poll(async () => (await readFirstHighlightRow(page))?.color).toBe("green");

    // Geometry invariance: same page count after the apply (AC: the color
    // changes no anchors, no reading order, no fragmentation).
    await expect(indicator).toHaveText(indicatorBefore ?? "");

    // Paginated mode: the mark renders the modifier + the announced name.
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toHaveClass(/color-green/);
    await expect(mark).toHaveAttribute("aria-label", /^Green highlight/);

    // Scrolling mode: SAME mark, SAME color, SAME anchor identity.
    await switchMode(page);
    const scrollingMark = page
      .locator(".article-body:not(.article-body-measurement) mark.highlight")
      .first();
    await expect(scrollingMark).toBeVisible();
    await expect(scrollingMark).toHaveClass(/color-green/);
    await expect(scrollingMark).toHaveAttribute("aria-label", /^Green highlight/);

    // Full reload → the persisted record re-renders the color (the reload
    // restores the last-saved mode — possibly scrolling — so return to
    // paginated if needed before reading the indicator).
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const reloaded = page.locator("mark.highlight").first();
    await expect(reloaded).toBeVisible();
    await expect(reloaded).toHaveClass(/color-green/);
    await expect(reloaded).toHaveAttribute("aria-label", /^Green highlight/);
    if (!(await indicator.isVisible())) {
      await switchMode(page);
    }
    // Geometry invariance across the apply AND the reload: same page count.
    await expect(indicator).toContainText(`of ${totalBefore}`);
  });

  test("keyboard path: focused mark + Enter exposes the controls; the slot pills are native keyboard buttons", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await createHighlight(page);

    // Keyboard activation: the mark is tabindex=0; Enter exposes the
    // lightweight controls AND moves focus into them (issue #175).
    const mark = page.locator("mark.highlight").first();
    await mark.focus();
    await expect(mark).toBeFocused();
    await page.keyboard.press("Enter");
    const controls = highlightControls(page);
    await expect(controls).toBeVisible();
    await expect(controls.getByRole("button", { name: "Add note" })).toBeFocused();

    // The pills are native buttons: focusing one and pressing Enter applies
    // the slot (keyboard operability — no pointer).
    const green = controls.getByRole("button", { name: "Apply slot 3: Green" });
    await green.focus();
    await expect(green).toBeFocused();
    await page.keyboard.press("Enter");
    await dismissControls(page);

    await expect.poll(async () => (await readFirstHighlightRow(page))?.color).toBe("green");
    await expect(page.locator("mark.highlight").first()).toHaveClass(/color-green/);
    // The screen-reader label announces the named color (not color alone).
    await expect(page.locator("mark.highlight").first()).toHaveAttribute(
      "aria-label",
      /^Green highlight/,
    );
  });

  test("an older highlight without a color field renders Default until changed", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await createHighlight(page);

    // Rewrite the row into the pre-#118 shape (no color key), then reload.
    await stripColorFields(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    // Default fill — NO color modifier class; the calm unprefixed label.
    await expect(mark).not.toHaveClass(/color-/);
    await expect(mark).toHaveAttribute("aria-label", /^Highlight/);

    // …until the reader explicitly applies a slot.
    const controls = await openHighlightControls(page);
    await controls.getByRole("button", { name: "Apply slot 4: Blue" }).click();
    await dismissControls(page);
    await expect.poll(async () => (await readFirstHighlightRow(page))?.color).toBe("blue");
    await expect(page.locator("mark.highlight").first()).toHaveClass(/color-blue/);
  });

  test("theme contrast: the mark's fill follows the theme token (Night preset + Custom)", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await createHighlight(page);
    const controls = await openHighlightControls(page);
    await controls.getByRole("button", { name: "Apply slot 3: Green" }).click();
    await dismissControls(page);
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toHaveClass(/color-green/);

    /** The mark's computed fill must equal the live --highlight-green token. */
    const assertFillMatchesToken = async () => {
      const matches = await page.evaluate(() => {
        const markEl = document.querySelector("mark.highlight.color-green");
        if (!markEl) return false;
        const root = getComputedStyle(document.documentElement);
        const token = root.getPropertyValue("--highlight-green").trim();
        if (!/^#[0-9a-fA-F]{6}$/.test(token)) return false;
        const n = Number.parseInt(token.slice(1), 16);
        const [r, g, b] = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
        return getComputedStyle(markEl).backgroundColor === `rgb(${r}, ${g}, ${b})`;
      });
      expect(matches, "mark fill === the theme's --highlight-green token").toBe(true);
    };

    // Reading Room Dark via the REAL settings dialog (the radios drive
    // applyTheme; #169 — Dark is the appearance, the theme stays Reading Room).
    await page.getByRole("button", { name: "Reading settings" }).click();
    await expandSettingsGroup(page, "Appearance");
    const settings = page.locator("dialog.settings-panel");
    await expect(settings).toBeVisible();
    await settings.getByRole("radio", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await assertFillMatchesToken();

    // A custom theme's Dark version (issues #120/#171): the derived
    // palette's inline writes own the tokens. #171 — custom themes are named
    // copies; duplicating the showing theme selects the copy.
    await settings.getByRole("button", { name: "Duplicate Reading Room", exact: true }).click();
    await expect(
      settings
        .getByRole("group", { name: /^Theme/ })
        .getByRole("radio", { name: "Reading Room copy", exact: true }),
    ).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "custom-dark");
    await assertFillMatchesToken();
  });

  test("zoom/reflow: the colored mark + the pill row survive 320px reflow and 400% zoom", async ({
    page,
  }) => {
    // The WCAG 1.4.10 reflow target (the high-zoom.spec load-bearing bar).
    await page.setViewportSize({ width: 320, height: 800 });
    await openArticle(page, FIXTURE);
    await createHighlight(page);
    const controls = await openHighlightControls(page);
    await controls.getByRole("button", { name: "Apply slot 5: Pink" }).click();
    await dismissControls(page);

    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    await expect(mark).toHaveClass(/color-pink/);

    // The 400% CSS-zoom SECONDARY pass — survival only (engine-variable;
    // setViewportSize above is the load-bearing reflow assertion).
    await page.evaluate(() => {
      (document.body.style as unknown as { zoom: string }).zoom = "4";
    });
    await page.waitForTimeout(500);
    await expect(mark).toBeVisible();
    await expect(mark).toHaveClass(/color-pink/);
    await expect(mark).toContainText(/./);

    // The pill row stays operable under zoom: re-exposing the controls offers
    // every labelled slot (no content lost). At 400% body zoom the surface
    // exceeds the 320px viewport's fold — a viewport-anchored surface
    // legitimately dismisses when scrolling it into view (the anchor would
    // go stale), and visibility under zoom is engine-variable — the same
    // "survival only" register as the zoom pass above. Attachment proves the
    // pills exist and stay addressable; the load-bearing reflow assertions
    // (320px setViewportSize, before the zoom) ran above.
    await mark.evaluate((el) => (el as HTMLElement).focus());
    await page.keyboard.press("Enter");
    // Scroll the mark into view FIRST and let the scroll VERIFY quiet (the
    // shared-harness discipline: the surface is position:fixed off the
    // anchor's viewport rect — a scroll landing AFTER the anchor is
    // captured correctly dismisses it as stale, so the scroll must precede
    // the activation). Issue #185 round 5: the 250ms settle guess was
    // exposed by the first quiet-window 5-worker gate (the stale dismissal
    // processed past it and took the reopened surface mid-verification — a
    // different pill each attempt); settledScrollY proves >=100ms of
    // scroll quiet instead of guessing it.
    await mark.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await settledScrollY(page);
    await mark.evaluate((el) => (el as HTMLElement).focus());
    await page.keyboard.press("Enter");
    const reopened = highlightControls(page);
    await expect(reopened).toBeVisible();
    for (const name of [
      "Apply slot 1: Default",
      "Apply slot 2: Yellow",
      "Apply slot 3: Green",
      "Apply slot 4: Blue",
      "Apply slot 5: Pink",
    ]) {
      await expect(reopened.getByRole("button", { name })).toBeAttached();
    }
  });
});
