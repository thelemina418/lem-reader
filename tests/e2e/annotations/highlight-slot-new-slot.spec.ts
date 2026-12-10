// tests/e2e/annotations/highlight-slot-new-slot.spec.ts
// Issue #198 — from annotating to the slot editor (CONTEXT.md "Highlight
// slot", "Selection toolbar"):
//   - the annotation panel's New slot… closes the panel, opens Settings on a
//     new slot (a copy of the default, unnamed) with its name focused, and
//     applies the edited slot ONCE to the highlight when Settings closes;
//   - the selection toolbar's "+" saves the highlight BEFORE Settings opens
//     (no undo grace), then the same flow;
//   - removing the new slot before closing leaves the highlight unchanged;
//   - at ten slots New slot… and "+" stay visible but unavailable, saying
//     why, while Edit slots… still opens Settings at the slot editor.
import { test, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import {
  FIXTURES,
  openArticle,
  wipeDatabase,
  findFirstBlockWithText,
  selectRangeInBlock,
  countHighlightsInDexie,
  openHighlightControls,
  highlightControls,
} from "./_fixtures";
import { expandSettingsGroup, openSettingsPanel } from "../settings";

const FIXTURE = FIXTURES[0]!;

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

type Row = { id: string; color?: string; tags?: string[] };

/** Every highlight row straight from IndexedDB. */
async function readHighlightRows(page: Page): Promise<Row[]> {
  return page.evaluate(
    () =>
      new Promise<Row[]>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          const getAll = db
            .transaction("highlights", "readonly")
            .objectStore("highlights")
            .getAll();
          getAll.onsuccess = () => {
            resolve(getAll.result as Row[]);
            db.close();
          };
          getAll.onerror = () => reject(getAll.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

function settingsPanel(page: Page): Locator {
  return page.locator("dialog.settings-panel");
}

function toolbar(page: Page): Locator {
  return page.getByRole("toolbar", { name: "Highlight actions" });
}

async function selectPassage(page: Page): Promise<void> {
  const blockIdx = await findFirstBlockWithText(page, 24);
  expect(await selectRangeInBlock(page, blockIdx, 0, 18)).toBeTruthy();
  await expect(toolbar(page)).toBeVisible();
}

/** Save one highlight with the toolbar's slot `name` pill. */
async function highlightWith(page: Page, name: string): Promise<void> {
  await selectPassage(page);
  await toolbar(page).getByRole("button", { name }).click();
  await expect(page.locator("mark.highlight")).toHaveCount(1);
  await expect.poll(async () => countHighlightsInDexie(page, FIXTURE)).toBe(1);
}

/** Settings' close button (the panel header ×). */
async function closeSettings(page: Page): Promise<void> {
  await settingsPanel(page).locator(".settings-close").click();
  await expect(settingsPanel(page)).not.toBeVisible();
}

test.describe("New slot and Edit slots from annotating (issue #198)", () => {
  test("panel New slot…: rename, recolor, tag, close — the highlight carries the edit", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await highlightWith(page, "Slot 2: Yellow");

    const panel = await openHighlightControls(page);
    await panel.getByRole("button", { name: "New slot", exact: true }).click();

    // The panel closed (no stacked dialogs); Settings is open on the new
    // slot — a copy of the default (Neutral), unnamed — with its name focused.
    await expect(highlightControls(page)).toHaveCount(0);
    const settings = settingsPanel(page);
    await expect(settings).toBeVisible();
    const name6 = settings.getByLabel("Slot 6 name");
    await expect(name6).toBeFocused();
    await expect(settings.locator(".highlight-slot-row-toggle").nth(5)).toHaveAccessibleName(
      "Slot 6 · Neutral",
    );

    await page.keyboard.type("Questions");
    const editor = settings.getByRole("group", { name: "Slot 6", exact: true });
    await editor.getByRole("radio", { name: "Pink" }).check();
    const tags = editor.locator('input[id^="slot-tags-input-"]');
    await tags.fill("open-question");
    await tags.press("Enter");
    await expect(editor.getByText("open-question")).toBeVisible();
    await closeSettings(page);

    // Applied once, on close: the edited color + tags (the highlight's own
    // existing tags are kept — the slot tags join).
    await expect
      .poll(async () => (await readHighlightRows(page))[0])
      .toMatchObject({ color: "pink", tags: ["open-question"] });
    await expect(page.locator("mark.highlight").first()).toHaveClass(/color-pink/);
    // The panel is not reopened.
    await expect(highlightControls(page)).toHaveCount(0);
  });

  test('toolbar "+" saves the highlight before Settings opens, then applies the edit', async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await selectPassage(page);
    const plus = toolbar(page).getByRole("button", { name: "New slot", exact: true });
    await expect(plus).toBeVisible();
    await plus.click();

    // Saved first: while Settings is open on the new slot, the highlight
    // already exists — with the new slot's copy of the default (Neutral).
    const settings = settingsPanel(page);
    await expect(settings).toBeVisible();
    await expect(settings.getByLabel("Slot 6 name")).toBeFocused();
    await expect.poll(async () => countHighlightsInDexie(page, FIXTURE)).toBe(1);
    expect((await readHighlightRows(page))[0]).toMatchObject({ color: "default", tags: [] });

    await page.keyboard.type("Sources");
    await settings
      .getByRole("group", { name: "Slot 6", exact: true })
      .getByRole("radio", { name: "Blue" })
      .check();
    await closeSettings(page);

    await expect.poll(async () => (await readHighlightRows(page))[0]?.color).toBe("blue");
    // No undo grace on this path: Escape never deletes it.
    await page.keyboard.press("Escape");
    await expect(page.locator("mark.highlight")).toHaveCount(1);
    expect(await countHighlightsInDexie(page, FIXTURE)).toBe(1);
  });

  test("removing the new slot before closing leaves the highlight unchanged", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await highlightWith(page, "Slot 2: Yellow");

    const panel = await openHighlightControls(page);
    await panel.getByRole("button", { name: "New slot", exact: true }).click();
    const settings = settingsPanel(page);
    await expect(settings.getByLabel("Slot 6 name")).toBeFocused();
    const editor = settings.getByRole("group", { name: "Slot 6", exact: true });
    await editor.getByRole("radio", { name: "Pink" }).check();
    await editor.getByRole("button", { name: "Remove" }).click();
    await editor.getByRole("button", { name: "Remove preset" }).click();
    await expect(settings.locator(".highlight-slot-row-toggle")).toHaveCount(5);
    await closeSettings(page);

    // Give a (wrong) deferred apply every chance to land, then check.
    await page.waitForTimeout(300);
    expect((await readHighlightRows(page))[0]).toMatchObject({ color: "yellow", tags: [] });
    await expect(page.locator("mark.highlight").first()).toHaveClass(/color-yellow/);
  });

  test("at ten slots both entry points are unavailable and say why; Edit slots… still works", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    const settings = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Highlights");
    const add = settings.getByRole("button", { name: "Add preset" });
    for (let n = 6; n <= 10; n++) {
      await add.click();
      await expect(settings.locator(".highlight-slot-row-toggle")).toHaveCount(n);
    }
    await closeSettings(page);

    // Toolbar "+": visible, unavailable, its description gives the reason.
    await selectPassage(page);
    const plus = toolbar(page).getByRole("button", { name: "New slot", exact: true });
    await expect(plus).toBeVisible();
    await expect(plus).toHaveAttribute("aria-disabled", "true");
    await expect(plus).toHaveAccessibleDescription("All 10 slots are in use.");
    // aria-disabled: Playwright calls it not enabled; press it anyway.
    await plus.click({ force: true });
    await expect(settings).not.toBeVisible();
    expect(await countHighlightsInDexie(page, FIXTURE)).toBe(0);

    // Panel New slot (an icon on the pill row): visible, unavailable, its
    // description and floating label give the reason.
    await toolbar(page).getByRole("button", { name: "Slot 1: Default" }).click();
    await expect(page.locator("mark.highlight")).toHaveCount(1);
    const panel = await openHighlightControls(page);
    const newSlot = panel.getByRole("button", { name: "New slot", exact: true });
    await expect(newSlot).toHaveAttribute("aria-disabled", "true");
    await expect(newSlot).toHaveAccessibleDescription("All 10 slots are in use.");
    await newSlot.hover();
    await expect(panel.locator(".annotation-panel-slot-label")).toHaveText(
      "All 10 slots are in use",
    );
    await newSlot.click({ force: true });
    await expect(highlightControls(page)).toHaveCount(1);
    await expect(settings).not.toBeVisible();

    // Edit slots… still works: the panel closes, Settings opens at the slot
    // editor's heading; closing returns to the reading place, the panel not
    // reopened.
    await panel.getByRole("button", { name: "Edit slots", exact: true }).click();
    await expect(highlightControls(page)).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("heading", { name: "Slots" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).not.toBeVisible();
    await expect(highlightControls(page)).toHaveCount(0);
    await expect(page.locator("mark.highlight").first()).toBeFocused();
    expect(await countHighlightsInDexie(page, FIXTURE)).toBe(1);
  });
});
