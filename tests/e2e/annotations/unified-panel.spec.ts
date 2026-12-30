import { test, expect } from "@playwright/test";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  findFirstBlockWithText,
  selectRangeInBlock,
  openHighlightControls,
  highlightControls,
  noteTextarea,
  installNoteSaveSabotage,
  failNextNoteSave,
  drawerTrigger,
  pressTab,
  SHEET_VIEWPORT,
} from "./_fixtures";

async function create(page: import("@playwright/test").Page) {
  await openArticle(page, FIXTURES[0]!);
  const block = await findFirstBlockWithText(page, 24);
  await selectRangeInBlock(page, block, 0, 18);
  await page.keyboard.press("n");
  await expect(noteTextarea(page)).toBeFocused();
}

test.beforeEach(async ({ page }) => {
  await installNoteSaveSabotage(page);
  await wipeDatabase(page);
});

test("one session keeps slots and inline tags available; Escape closes the field, then saves and returns to the passage", async ({
  page,
}) => {
  await create(page);
  const panel = highlightControls(page);
  await noteTextarea(page).fill("Writing beside highlight controls.");
  await panel.getByRole("button", { name: "Apply slot 3: Green" }).click();
  await expect(noteTextarea(page)).toHaveValue("Writing beside highlight controls.");
  await expect(panel.getByRole("combobox")).not.toBeVisible();
  await panel.getByRole("button", { name: "Add tag", exact: true }).click();
  const tags = panel.getByRole("combobox");
  await expect(tags).toBeFocused();
  await tags.fill("thoughts");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("button", { name: "Remove tag thoughts" })).toBeVisible();
  await expect(tags).toBeFocused();
  await expect(tags).toHaveValue("");
  await expect(noteTextarea(page)).toBeVisible();
  // With the draft empty, Escape closes the field, then the panel.
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await expect(page.locator("mark.highlight").first()).toBeFocused();
  await openHighlightControls(page);
  await expect(noteTextarea(page)).toHaveValue("Writing beside highlight controls.");
  await expect(panel.getByRole("button", { name: "Apply slot 3: Green" })).toBeVisible();
  // Pills show without opening anything.
  await expect(panel.getByRole("list", { name: "Highlight tags" })).toHaveText("thoughts");
  await expect(panel.getByRole("button", { name: "Remove tag thoughts" })).toBeVisible();
  // Issue #262 — one tags line below the slot row and above the footer:
  // the chip, then + Tag on the same line, in DOM and on screen.
  const slotBox = await panel.locator(".annotation-panel-organization").boundingBox();
  const chipBox = await panel.locator(".annotation-panel-tag").boundingBox();
  const addTagBox = await panel.getByRole("button", { name: "Add tag", exact: true }).boundingBox();
  const doneBox = await panel.getByRole("button", { name: "Done", exact: true }).boundingBox();
  expect(chipBox!.y).toBeGreaterThanOrEqual(slotBox!.y + slotBox!.height - 1);
  expect(Math.abs(addTagBox!.y - chipBox!.y)).toBeLessThanOrEqual(1);
  expect(addTagBox!.x).toBeGreaterThan(chipBox!.x + chipBox!.width - 1);
  expect(chipBox!.height).toBe(44);
  expect(doneBox!.y).toBeGreaterThanOrEqual(chipBox!.y + chipBox!.height);
  // Focus order: chips → + Tag → footer.
  await panel.getByRole("button", { name: "Remove tag thoughts" }).focus();
  await pressTab(page);
  await expect(panel.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();
  await panel.getByRole("button", { name: "Remove tag thoughts" }).click();
  await expect(panel.getByRole("list", { name: "Highlight tags" })).toBeHidden();
  await expect(panel.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();
});

for (const width of [320, 390, 1600]) {
  test(`${width}px: inspection labels and the inline tag field leave the panel and controls fixed`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await create(page);
    const panel = highlightControls(page);
    const organization = panel.locator(".annotation-panel-organization");
    const addTag = panel.getByRole("button", { name: "Add tag", exact: true });
    const copy = panel.getByRole("button", { name: "Copy highlight" });
    const del = panel.getByRole("button", { name: "Delete highlight" });
    const done = panel.getByRole("button", { name: "Done", exact: true });
    const targets = [panel, organization, copy, del, done];
    const before = await Promise.all(targets.map((target) => target.boundingBox()));
    await expect(panel.getByText("Color & tags", { exact: true })).toHaveClass("visually-hidden");
    // Icon targets keep the 44px floor; Copy/Delete start, Done end.
    for (const box of [before[2]!, before[3]!]) {
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
    }
    expect(before[2]!.x).toBeLessThan(before[4]!.x);
    await panel.getByRole("button", { name: "Apply slot 3: Green" }).hover();
    await expect(panel.locator(".annotation-panel-slot-label").first()).toHaveText(
      "Apply slot 3: Green",
    );
    // Issue #258 — Copy (like Adjust beside it) is an icon square at every
    // width so the footer keeps one row; its name floats.
    await copy.hover();
    await expect(panel.locator(".action-button-tip").first()).toHaveText("Copy highlight");
    const label = await panel.locator(".action-button-tip").first().boundingBox();
    expect(label!.x).toBeGreaterThanOrEqual(0);
    expect(label!.x + label!.width).toBeLessThanOrEqual(width);
    await del.hover();
    if (width >= 600) {
      // From 600px Delete's caption is visible beside the icon; nothing floats.
      await expect(del.locator(".action-button-text")).toBeVisible();
      await expect(del.locator(".action-button-text")).toHaveText("Delete");
    }
    expect(await Promise.all(targets.map((target) => target.boundingBox()))).toEqual(before);
    // Issue #262 — + Tag becomes the field in the same spot; the slot row
    // stays visible and nothing else moves.
    await addTag.click();
    await expect(panel.getByRole("combobox")).toBeFocused();
    await expect(panel.locator(".highlight-slot-picker")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Apply slot 3: Green" })).toBeVisible();
    expect(await Promise.all(targets.map((target) => target.boundingBox()))).toEqual(before);
    const field = await panel.locator(".annotation-panel-tag-field").boundingBox();
    expect(field!.x).toBeGreaterThanOrEqual(0);
    expect(field!.x + field!.width).toBeLessThanOrEqual(width);
    await expect(panel.getByRole("button", { name: "Done adding tags" })).toHaveCount(0);
    // The field is followed by the footer in tab order.
    await pressTab(page);
    await expect(copy).toBeFocused();
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    if (testInfo.project.name === "chromium")
      await page.screenshot({ path: testInfo.outputPath("tag-field.png") });
    await addTag.click();
    await expect(panel.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(addTag).toBeFocused();
    expect(await Promise.all(targets.map((target) => target.boundingBox()))).toEqual(before);
  });
}

test("the footer tab order runs Copy, Adjust, Delete, Done after the tag control", async ({
  page,
}) => {
  await create(page);
  const panel = highlightControls(page);
  await noteTextarea(page).fill("Keep this writing open.");
  const addTag = panel.getByRole("button", { name: "Add tag", exact: true });
  await addTag.focus();
  await pressTab(page);
  await expect(panel.getByRole("button", { name: "Copy highlight" })).toBeFocused();
  await pressTab(page);
  // Issue #258 — Adjust sits between Copy and Delete.
  await expect(panel.getByRole("button", { name: "Adjust highlight" })).toBeFocused();
  await pressTab(page);
  await expect(panel.getByRole("button", { name: "Delete highlight" })).toBeFocused();
  await pressTab(page);
  await expect(panel.getByRole("button", { name: "Done" })).toBeFocused();
  await pressTab(page, { shift: true });
  await expect(panel.getByRole("button", { name: "Delete highlight" })).toBeFocused();
  await expect(noteTextarea(page)).toHaveValue("Keep this writing open.");
});

test("clearing a note keeps the editor expanded until the next session", async ({ page }) => {
  await create(page);
  await noteTextarea(page).fill("A note");
  await noteTextarea(page).fill("");
  await expect(noteTextarea(page)).toBeVisible();
  await page.keyboard.press("Escape");
  // Escape saves asynchronously; finish closing this session before the
  // reopen helper checks whether an already-open panel needs activation.
  await expect(highlightControls(page)).not.toBeVisible();
  const panel = await openHighlightControls(page);
  await expect(noteTextarea(page)).not.toBeVisible();
  await panel.getByRole("button", { name: "Add note" }).click();
  await expect(noteTextarea(page)).toBeFocused();
});

test("slot pill labels float below the row: inside the panel with an empty note, clear of a showing note", async ({
  page,
}) => {
  // Issue #194 — with an empty collapsed note the slot row is first in the
  // panel; a label above it landed past the dialog's top edge and clipped.
  await openArticle(page, FIXTURES[0]!);
  const block = await findFirstBlockWithText(page, 24);
  await selectRangeInBlock(page, block, 0, 18);
  await page
    .getByRole("toolbar", { name: "Highlight actions" })
    .getByRole("button", { name: "Slot 2: Yellow" })
    .click();
  await expect(page.locator("mark.highlight").first()).toBeVisible();
  const panel = await openHighlightControls(page);
  await expect(noteTextarea(page)).not.toBeVisible();
  const label = panel.locator(".annotation-panel-slot-label");
  const pill = panel.getByRole("button", { name: "Apply slot 3: Green" });
  const expectInsidePanel = async () => {
    const panelBox = (await panel.boundingBox())!;
    const labelBox = (await label.boundingBox())!;
    const pillBox = (await pill.boundingBox())!;
    expect(labelBox.y).toBeGreaterThanOrEqual(pillBox.y + pillBox.height);
    expect(labelBox.y).toBeGreaterThanOrEqual(panelBox.y);
    expect(labelBox.x).toBeGreaterThanOrEqual(panelBox.x);
    expect(labelBox.y + labelBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
  };
  await pill.hover();
  await expect(label).toBeVisible();
  await expect(label).toHaveText("Apply slot 3: Green");
  await expectInsidePanel();
  // Keyboard focus names the pill the same way, in the same place.
  await page.mouse.move(0, 0);
  await expect(label).toBeHidden();
  await pill.focus();
  await pressTab(page);
  await pressTab(page, { shift: true });
  await expect(pill).toBeFocused();
  await expect(label).toHaveText("Apply slot 3: Green");
  await expectInsidePanel();
  // With the note showing, the label stays clear of its text box.
  await panel.getByRole("button", { name: "Add note" }).click();
  await expect(noteTextarea(page)).toBeFocused();
  await pill.hover();
  await expect(label).toHaveText("Apply slot 3: Green");
  const noteBox = (await noteTextarea(page).boundingBox())!;
  const labelBox = (await label.boundingBox())!;
  const overlaps =
    labelBox.y < noteBox.y + noteBox.height &&
    noteBox.y < labelBox.y + labelBox.height &&
    labelBox.x < noteBox.x + noteBox.width &&
    noteBox.x < labelBox.x + labelBox.width;
  expect(overlaps).toBe(false);
});

test("delete confirms unsaved writing and Keep restores it within the same panel", async ({
  page,
}) => {
  await create(page);
  const panel = highlightControls(page);
  await noteTextarea(page).fill("Keep this draft intact.");
  const before = await panel.boundingBox();
  await panel.getByRole("button", { name: "Delete highlight" }).click();
  await expect(panel.getByText("Delete highlight and note?")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Keep", exact: true })).toBeFocused();
  const after = await panel.boundingBox();
  expect(after!.height).toBeCloseTo(before!.height, 0);
  await panel.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(noteTextarea(page)).toHaveValue("Keep this draft intact.");
  await expect(panel.getByRole("button", { name: "Delete highlight" })).toBeFocused();
  await panel.getByRole("button", { name: "Delete highlight" }).click();
  await panel.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(panel).not.toBeVisible();
  await expect(page.locator("mark.highlight")).toHaveCount(0);
  await page.waitForTimeout(900); // past the note debounce: deletion must not resurrect its note
  expect(
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open("lem-reader");
        request.onsuccess = () => resolve(request.result);
      });
      return new Promise<number>((resolve) => {
        const request = db.transaction("notes").objectStore("notes").count();
        request.onsuccess = () => {
          resolve(request.result);
          db.close();
        };
      });
    }),
  ).toBe(0);
});

test("Escape peels one layer at a time: draft text, the tag field, then the panel", async ({
  page,
}) => {
  await create(page);
  const panel = highlightControls(page);
  await panel.getByRole("button", { name: "Add tag", exact: true }).click();
  const tags = panel.getByRole("combobox");
  await expect(tags).toBeFocused();
  await tags.fill("new tag");
  await expect(panel.getByRole("listbox")).toBeVisible();
  // Layer 1 — clear the uncommitted draft; its suggestions go with it.
  await page.keyboard.press("Escape");
  await expect(tags).toHaveValue("");
  await expect(panel.getByRole("listbox")).not.toBeVisible();
  await expect(panel).toBeVisible();
  // Layer 2 — the field closes; + Tag holds focus.
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();
  await expect(panel).toBeVisible();
  // Layer 3 — the panel closes through the guarded save.
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
});

for (const mobile of [false, true]) {
  test(`${mobile ? "mobile sheet" : "desktop gutter"}: controls and writing fit without moving article content`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1600, height: 1000 },
    );
    await create(page);
    const panel = highlightControls(page);
    await noteTextarea(page).fill("A thought about this passage.");
    const placement = await panel.getAttribute("data-placement");
    expect(placement).toBe(mobile ? "sheet" : "gutter");
    const articleBefore = await page.locator("mark.highlight").first().boundingBox();
    // Issue #207 — the tag field is part of the panel; the bounds assertion
    // now covers the always-visible organization area.
    const bounds = await panel.boundingBox();
    const viewport = page.viewportSize()!;
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.locator("mark.highlight").first().boundingBox()).toEqual(articleBefore);
    if (testInfo.project.name === "chromium") {
      await page.screenshot({
        path: testInfo.outputPath(`annotation-${mobile ? "mobile" : "desktop"}.png`),
      });
    }
  });
}

test("failed Escape retains writing; Retry saves and closes the whole panel", async ({ page }) => {
  await create(page);
  const panel = highlightControls(page);
  await noteTextarea(page).fill("Keep writing through a storage failure.");
  await failNextNoteSave(page);
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("button", { name: "Retry" })).toBeFocused();
  await expect(noteTextarea(page)).toHaveValue("Keep writing through a storage failure.");
  await expect(panel.getByRole("button", { name: "Apply slot 3: Green" })).toBeVisible();
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel).not.toBeVisible();
  await expect(page.locator("mark.highlight").first()).toBeFocused();
});

test("drawer entry restores its action and deletion focuses the neighboring item", async ({
  page,
}) => {
  await page.setViewportSize(SHEET_VIEWPORT);
  await create(page);
  await noteTextarea(page).fill("First note");
  await highlightControls(page).getByRole("button", { name: "Done" }).click();
  // Done saves, then closes, then returns focus to the passage. Until then
  // the panel is modal and N belongs to it (issue #281): a script can select
  // text behind the panel, a reader cannot.
  await expect(highlightControls(page)).not.toBeVisible();
  await expect(page.locator("mark.highlight").first()).toBeFocused();
  const block = await findFirstBlockWithText(page, 48);
  await selectRangeInBlock(page, block, 24, 42);
  await page.keyboard.press("n");
  await noteTextarea(page).fill("Second note");
  await highlightControls(page).getByRole("button", { name: "Done" }).click();
  await drawerTrigger(page).click();
  const drawer = page.locator("dialog.annotations-drawer");
  const edit = drawer.locator(".drawer-item").first().locator(".hn-open");
  await edit.click();
  await expect(highlightControls(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await edit.click();
  await highlightControls(page).getByRole("button", { name: "Delete highlight" }).click();
  await highlightControls(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(drawer.locator(".drawer-item")).toHaveCount(1);
  await expect(drawer.locator(".drawer-entry")).toBeFocused();
});

test("the panel expands its note upward while keeping the bottom controls in place", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openArticle(page, FIXTURES[0]!);
  // Issue #207 — the note-hidden panel now carries the always-visible
  // organization area (tag field + the slot-pill color row, issue #222) so
  // the compact footprint is correspondingly taller. Anchor the mark at the
  // LAST substantial block on the page (mid/lower viewport) so the
  // expansion has upward headroom — the retention floors at the viewport
  // top when space is constrained (the spec's bounds-take-precedence
  // clause).
  const blockIdx = await page.evaluate(() => {
    const eligible = Array.from(
      document.querySelectorAll(
        "[data-block-index]:not(.article-body-measurement [data-block-index])",
      ),
    ).filter((el) => (el.textContent?.length ?? 0) >= 250);
    const el = eligible[eligible.length - 1];
    return el ? Number(el.getAttribute("data-block-index")) : -1;
  });
  expect(blockIdx).not.toBe(-1);
  expect(await selectRangeInBlock(page, blockIdx, 100, 118)).toBe(true);
  await page.keyboard.press("n");
  await expect(noteTextarea(page)).toBeFocused();
  await highlightControls(page).getByRole("button", { name: "Done" }).click();
  const panel = await openHighlightControls(page);
  const compact = await panel.boundingBox();
  const footerBefore = await panel.locator(".annotation-panel-footer").boundingBox();
  const pinned = [
    panel.getByRole("button", { name: "Copy highlight" }),
    panel.getByRole("button", { name: "Delete highlight" }),
    panel.getByRole("button", { name: "Done" }),
  ];
  const pinnedBefore = await Promise.all(pinned.map((target) => target.boundingBox()));
  expect(compact!.height).toBeLessThan(360);
  expect(compact!.y).toBeGreaterThan(200); // headroom exists for the growth
  if (testInfo.project.name === "chromium")
    await page.screenshot({ path: testInfo.outputPath("annotation-compact.png") });
  await panel.getByRole("button", { name: "Add note" }).click();
  await expect(noteTextarea(page)).toBeFocused();
  await expect(panel.getByRole("button", { name: /Add note|Edit note/ })).toHaveCount(0);
  const expanded = await panel.boundingBox();
  const footerAfter = await panel.locator(".annotation-panel-footer").boundingBox();
  const note = await noteTextarea(page).boundingBox();
  expect(expanded!.height).toBeLessThan(480);
  expect(expanded!.y).toBeLessThan(compact!.y);
  expect(footerAfter!.y).toBeCloseTo(footerBefore!.y, 0);
  // Add note leaving opens a gap; Copy, Delete, and Done do not move.
  const pinnedAfter = await Promise.all(pinned.map((target) => target.boundingBox()));
  pinnedAfter.forEach((box, i) => {
    expect(box!.x).toBeCloseTo(pinnedBefore[i]!.x, 0);
    expect(box!.y).toBeCloseTo(pinnedBefore[i]!.y, 0);
  });
  expect(note!.y + note!.height).toBeLessThanOrEqual(footerAfter!.y);
  if (testInfo.project.name === "chromium")
    await page.screenshot({ path: testInfo.outputPath("annotation-note.png") });
});
