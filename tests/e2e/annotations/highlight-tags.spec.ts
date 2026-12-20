// tests/e2e/annotations/highlight-tags.spec.ts
// Issue #207 — the highlight's annotation-tag field is ALWAYS VISIBLE inside
// the annotation panel (the expandable entry is gone). Targeted coverage:
//   1. Commitment + persistence: the field mounts with the panel (no toggle),
//      Enter commits through the shared TagEntry seam, the Dexie row carries
//      the tag across a full reload, and Done returns focus to the highlight
//      without moving reading position.
//   2. The explicit Add action (the picker's "Add …" create option) commits;
//      blur never silently creates a tag; layered Escape clears uncommitted
//      draft text, then closes the field, then closes the panel through the
//      guarded save.
//   3. Tags stay EDITABLE on an unresolved (orphan) highlight — seeded via
//      raw IndexedDB — while the note textarea keeps its disabled state.
//   4. Both reading modes commit; narrow screens and 400% zoom/reflow keep
//      the field and the actions usable without horizontal compression.
//   5. Issue #262 — one tags line: chips then the field, wrapping only when
//      needed; suggestions never cover the chips or the slot row; the slot
//      row stays usable; Backspace never removes a chip.
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  FIXTURES,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  openHighlightControls,
  highlightControls,
  switchMode,
  announcementRegion,
  waitForReadingSurface,
  zoomBodyAndSettle,
} from "./_fixtures";
import { makeArticle, prepareFreshPage, seedRows } from "../portability/_portability";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
  // Wait for SPA bootstrap and clear rows through the shared harness. Deleting
  // the database while bootstrap is still opening it races schema creation
  // (and cold Vite reloads can destroy the evaluate's execution context).
  await prepareFreshPage(page);
});

/** Read the first highlight row straight from Dexie (raw IndexedDB). */
async function readFirstHighlightRow(page: Page): Promise<{
  id: string;
  tags?: string[];
} | null> {
  return (await readAllHighlightRows(page))[0] ?? null;
}

/** Read every highlight row straight from Dexie (raw IndexedDB). */
async function readAllHighlightRows(page: Page): Promise<Array<{ id: string; tags?: string[] }>> {
  return await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("highlights", "readonly");
          const rows: Array<{ id: string; tags?: string[] }> = [];
          const cursor = tx.objectStore("highlights").openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (c) {
              rows.push(c.value as { id: string; tags?: string[] });
              c.continue();
            } else {
              resolve(rows);
              db.close();
            }
          };
          cursor.onerror = () => reject(cursor.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

/** Write a highlight row directly (the ambiguous-orphan-surface seeding). */
async function seedHighlight(
  page: Page,
  rec: {
    id: string;
    position: { start: number; end: number };
    quote: { prefix: string; exact: string; suffix: string };
    tags?: string[];
  },
): Promise<void> {
  await page.evaluate(async (r) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("highlights", "readwrite");
    tx.objectStore("highlights").put({
      schemaVersion: 1,
      id: r.id,
      articleId: "essay-long-form",
      revision: 1,
      position: r.position,
      quote: r.quote,
      createdAt: new Date().toISOString(),
      ...(r.tags !== undefined ? { tags: r.tags } : {}),
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, rec);
}

/** + Tag becomes the field at the end of the tags line and focuses its input. */
async function revealTags(dialog: import("@playwright/test").Locator) {
  await dialog.getByRole("button", { name: "Add tag", exact: true }).click();
  const input = dialog.locator("input#highlight-tags-input");
  await expect(input).toBeFocused();
  return input;
}

async function openTagEditor(page: Page) {
  const dialog = await openHighlightControls(page);
  const tagInput = await revealTags(dialog);
  await expect(tagInput).toBeVisible();
  return { dialog, tagInput };
}

test.describe("highlight tags in the reader (issue #207)", () => {
  test("the disclosed field commits with Enter; tags persist across reload; Done returns focus to the highlight", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    expect(blockIdx).not.toBe(-1);
    await selectRangeInBlock(page, blockIdx, 0, 18);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    await expect(editor).toBeVisible();
    await expect(editor.getByRole("combobox")).not.toBeVisible();
    const tagInput = await revealTags(editor);
    await expect(tagInput).toBeVisible();
    // Issue #262 — the slot row stays visible and usable while tagging.
    await expect(editor.getByRole("button", { name: /^Apply slot 1/ })).toBeVisible();

    // Type + Enter picks (the shared combobox keyboard path).
    await tagInput.fill("essays");
    await tagInput.press("Enter");
    await expect(editor.locator(".annotation-panel-tag-text")).toHaveText("essays");

    // Done closes; the row carries the tag; focus is back on the highlight
    // (reading position unchanged — the passage is still on screen).
    await editor.locator(".highlight-popover-done").click();
    await expect(editor).not.toBeVisible();
    await expect(highlightControls(page)).not.toBeVisible();
    await expect(page.locator("mark.highlight").first()).toBeFocused();
    await expect.poll(async () => (await readFirstHighlightRow(page))?.tags).toEqual(["essays"]);

    // Full reload → activate the <mark> → the tag chip renders from the
    // persisted record and the field is editable again — add a second tag.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    const reopened = await openTagEditor(page);
    await expect(reopened.dialog.locator(".annotation-panel-tag-text")).toHaveText("essays");
    await reopened.tagInput.fill("to-revisit");
    await reopened.tagInput.press("Enter");
    await reopened.dialog.locator(".highlight-popover-done").click();
    await expect
      .poll(async () => (await readFirstHighlightRow(page))?.tags)
      .toEqual(["essays", "to-revisit"]);
  });

  test("the explicit Add action commits; blur never silently creates a tag", async ({ page }) => {
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, blockIdx, 0, 14);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    const tagInput = await revealTags(editor);

    // The explicit Add path: a draft with no match offers the "Add …"
    // create option; picking it commits (blur does NOT).
    await tagInput.fill("brand-new-tag");
    const createOption = editor.getByRole("option", { name: /Add “brand-new-tag”/ });
    await expect(createOption).toBeVisible();
    // Blur first: moving focus away must not create the tag…
    await editor.locator("textarea.highlight-popover-textarea").focus();
    await expect(editor.locator(".annotation-panel-tag-text")).toHaveCount(0);
    // …then the explicit Add action commits it.
    await tagInput.fill("brand-new-tag");
    await editor.getByRole("option", { name: /Add “brand-new-tag”/ }).click();
    await expect(editor.locator(".annotation-panel-tag-text")).toHaveText("brand-new-tag");
    await expect
      .poll(async () => (await readFirstHighlightRow(page))?.tags)
      .toEqual(["brand-new-tag"]);
  });

  test("layered Escape: uncommitted draft text, then the field, then the guarded close", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, blockIdx, 0, 14);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    const tagInput = await revealTags(editor);

    // Issue #262 — layer 1 clears the draft, its suggestions with it.
    await tagInput.fill("to-revisit");
    await expect(editor.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tagInput).toHaveValue("");
    await expect(editor.getByRole("listbox")).not.toBeVisible();
    await expect(editor).toBeVisible();

    // Layer 2 — the empty field closes; + Tag holds focus.
    await page.keyboard.press("Escape");
    await expect(tagInput).toHaveCount(0);
    await expect(editor.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();

    // Layer 3 — the guarded dismissal saves and closes; focus returns to
    // the opening control (the anchor mark).
    await page.keyboard.press("Escape");
    await expect(editor).not.toBeVisible();
    await expect(page.locator("mark.highlight").first()).toBeFocused();
    await expect.poll(async () => (await readFirstHighlightRow(page))?.tags).toEqual([]);
  });

  for (const destination of ["next control", "note editor"] as const) {
    test(`Escape clears the tag draft after focus moves to the ${destination}`, async ({
      page,
    }) => {
      await openArticle(page, FIXTURE);
      const blockIdx = await findFirstBlockWithText(page, 24);
      await selectRangeInBlock(page, blockIdx, 0, 14);
      await page.keyboard.press("n");
      const editor = page.locator("#highlight-popover");
      const noteInput = editor.locator("textarea.highlight-popover-textarea");
      await noteInput.fill("Keep this passage note.");
      const tagInput = await revealTags(editor);
      await tagInput.fill("unfinished-tag");
      if (destination === "next control") {
        await tagInput.press("Tab");
      } else {
        await noteInput.focus();
      }
      // Uncommitted text keeps the field open on blur: not committed, not lost.
      await expect(tagInput).not.toBeFocused();
      await expect(editor.getByRole("listbox")).not.toBeVisible();
      await expect(tagInput).toHaveValue("unfinished-tag");
      await page.keyboard.press("Escape");
      await expect(tagInput).toHaveValue("");
      await expect(editor).toBeVisible();
      await expect(noteInput).toHaveValue("Keep this passage note.");
      // The emptied field closes next; focus stays put outside it.
      await page.keyboard.press("Escape");
      await expect(tagInput).toHaveCount(0);
      await expect(editor).toBeVisible();
      if (destination === "note editor") await expect(noteInput).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(editor).not.toBeVisible();
      await expect(page.locator("mark.highlight").first()).toBeFocused();
      await expect.poll(async () => (await readFirstHighlightRow(page))?.tags).toEqual([]);
      const reopened = await openTagEditor(page);
      await expect(reopened.dialog.locator("textarea.highlight-popover-textarea")).toHaveValue(
        "Keep this passage note.",
      );
    });
  }

  test("tags stay editable on an orphaned highlight; the note textarea does not", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    // Seed an ORPHAN (quote.exact absent from the article) carrying a tag.
    await seedHighlight(page, {
      id: "seed-orphan-tags",
      position: { start: 5, end: 15 },
      quote: { prefix: "zzq ", exact: "ZZQORPHANPASSAGENOTPRESENT", suffix: " qqz" },
      tags: ["legacy-tag"],
    });
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Hydration is signaled by the relocation announcement (the seeded
    // orphan resolves as unresolved); the mark follows under load.
    await expect(announcementRegion(page)).toContainText(/couldn't be relocated/);
    await waitForReadingSurface(page);

    const orphanMark = page.locator(
      'mark.highlight.unresolved[data-highlight-id="seed-orphan-tags"]',
    );
    await expect(orphanMark).toBeVisible({ timeout: 15_000 });
    await orphanMark.click();

    const dialog = highlightControls(page);
    await expect(dialog).toBeVisible();
    await revealTags(dialog);
    // The hydrating tag chip renders from the seeded row.
    await expect(dialog.locator(".annotation-panel-tag-text")).toHaveText("legacy-tag");
    // The tag field stays editable and commits.
    const tagInput = dialog.locator("input#highlight-tags-input");
    await expect(tagInput).toBeEnabled();
    await tagInput.fill("kept-anyway");
    await tagInput.press("Enter");
    await expect(dialog.locator(".annotation-panel-tag-text")).toHaveText([
      "legacy-tag",
      "kept-anyway",
    ]);
    await dialog.locator(".highlight-popover-done").click();
    await expect(page.locator("dialog#highlight-popover")).not.toBeVisible();
    await expect
      .poll(async () => (await readFirstHighlightRow(page))?.tags)
      .toEqual(["legacy-tag", "kept-anyway"]);

    // …while the note textarea keeps its D5-04 disabled state (the orphan's
    // anchor is uncertain — the writing editor stays read-only for it).
    await orphanMark.click();
    await highlightControls(page).getByRole("button", { name: "Add note" }).click();
    const editor = page.locator("#highlight-popover");
    await expect(editor.locator("textarea.highlight-popover-textarea")).toBeDisabled();
    await editor.locator(".highlight-popover-done").click();
  });

  for (const mode of ["paginated", "scrolling"] as const) {
    test(`${mode}: keyboard suggestion pick commits without moving reading position`, async ({
      page,
    }) => {
      await openArticle(page, FIXTURE);
      // The highlight-tag suggestions read the LIBRARY vocabulary
      // (loadTagStats folds Dexie article rows) — bundled fixtures carry no
      // Dexie row, so seed one tagged row as the suggestion universe.
      await seedRows(page, {
        articles: [
          {
            ...makeArticle({
              id: "vocab-seed",
              title: "Vocabulary",
              paragraphs: ["Seed vocabulary row."],
            }),
            tags: ["philosophy"],
          },
        ],
      });
      if (mode === "scrolling") await switchMode(page);
      const blockIdx = await findFirstBlockWithText(page, 24);
      await selectRangeInBlock(page, blockIdx, 0, 16);
      await page.keyboard.press("n");
      const editor = page.locator("#highlight-popover");
      const markBefore = await page.locator("mark.highlight").first().boundingBox();

      // Type-to-filter over the seeded vocabulary, arrow through the list,
      // pick with Enter — the stored casing routes back ("phi" →
      // "philosophy"). No pointer.
      const tagInput = await revealTags(editor);
      await tagInput.click();
      await tagInput.fill("phi");
      await expect(editor.getByRole("option", { name: "philosophy" })).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      await expect(editor.locator(".annotation-panel-tag-text")).toHaveText("philosophy");

      await editor.locator(".highlight-popover-done").click();
      await expect(page.locator("mark.highlight").first()).toBeFocused();
      const markAfter = await page.locator("mark.highlight").first().boundingBox();
      expect(markAfter).toEqual(markBefore);
      await expect
        .poll(async () => (await readFirstHighlightRow(page))?.tags)
        .toEqual(["philosophy"]);
    });
  }

  test("narrow screen: the organization fields wrap/stack, the editor and actions stay usable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, blockIdx, 0, 14);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    await expect(editor).toBeVisible();
    const tagInput = await revealTags(editor);
    await tagInput.fill("phone-tag");
    await tagInput.press("Enter");
    await expect(editor.locator(".annotation-panel-tag-text")).toHaveText("phone-tag");

    // Committed tags join the tags line ahead of the open field. Writing and footer targets retain their 44px floor; every
    // surface stays within the viewport.
    const viewport = page.viewportSize()!;
    const noteBox = await editor.locator("textarea.highlight-popover-textarea").boundingBox();
    expect(Math.round(noteBox!.height)).toBeGreaterThanOrEqual(44);
    const doneBox = await editor.locator(".highlight-popover-done").boundingBox();
    expect(Math.round(doneBox!.height)).toBeGreaterThanOrEqual(44);
    for (const locator of [
      editor.locator(".annotation-panel-organization"),
      editor.locator(".annotation-panel-tag-field"),
      editor.locator(".annotation-panel-tags-line"),
      editor.locator(".annotation-panel-footer"),
    ]) {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.width).toBeLessThanOrEqual(viewport.width);
      // Tag commitment resizes the sheet; wait for its ResizeObserver
      // placement pass before judging the settled viewport bounds.
      await expect
        .poll(async () => {
          const settled = await locator.boundingBox();
          return settled!.y + settled!.height;
        })
        .toBeLessThanOrEqual(viewport.height);
    }
    await expect(editor.locator(".highlight-popover-done")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("400% zoom/reflow: the field stays keyboard-operable and the tag saves (no content lost)", async ({
    page,
  }) => {
    // Keyboard-only on purpose (the note-placement zoom discipline): exact
    // zoom geometry is engine-variable — this cell proves FUNCTION
    // reachability at the 400% code path, not pixel positions. The zoom's
    // own relayout (a repagination or a fallback flip to scrolling) must
    // land BEFORE the session: a flip after Escape replaces the focused mark.
    await openArticle(page, FIXTURE);
    await zoomBodyAndSettle(page, "4");
    const blockIdx = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, blockIdx, 0, 14);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    await expect(editor).toBeVisible();
    const panelBounds = await editor.boundingBox();
    expect(panelBounds!.x).toBeGreaterThanOrEqual(0);
    expect(panelBounds!.x + panelBounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const tagInput = await revealTags(editor);
    await tagInput.click();
    await tagInput.fill("zoomed");
    await page.keyboard.press("Enter");
    await expect(editor.locator(".annotation-panel-tag-text")).toHaveText("zoomed");
    // After a commit the picker resets (no open list, no draft), so Escape
    // closes the field, and the next Escape's guarded close saves the tag and
    // returns focus to the passage — the zoomed session's function proof.
    await page.keyboard.press("Escape");
    await expect(tagInput).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(editor).not.toBeVisible();
    await expect(page.locator("mark.highlight").first()).toBeFocused();
    await expect.poll(async () => (await readFirstHighlightRow(page))?.tags).toEqual(["zoomed"]);
  });
});

/** The vertical span two boxes share; 0 when they don't overlap. */
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

test.describe("one tags line in the annotation panel (issue #262)", () => {
  const SHOTS = process.env.LEM_TAG_LINE_SHOTS;

  for (const width of [390, 1280]) {
    test(`${width}px: chips then the field on one wrapping line; suggestions never cover chips or slots`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await openArticle(page, FIXTURE);
      await seedRows(page, {
        articles: [
          {
            ...makeArticle({
              id: "vocab-seed",
              title: "Vocabulary",
              paragraphs: ["Seed vocabulary row."],
            }),
            tags: ["philosophy", "history", "method", "to-revisit"],
          },
        ],
      });
      const blockIdx = await findFirstBlockWithText(page, 24);
      await selectRangeInBlock(page, blockIdx, 0, 16);
      await page.keyboard.press("n");
      const editor = page.locator("#highlight-popover");
      await expect(editor).toBeVisible();
      const line = editor.locator(".annotation-panel-tags-line");
      const slots = editor.locator(".annotation-panel-organization");
      // Opt-in review captures (the panel plus its floating suggestions).
      const shot = async (name: string) => {
        if (!SHOTS || testInfo.project.name !== "chromium") return;
        const boxes = [await editor.boundingBox()];
        const list = editor.getByRole("listbox");
        if (await list.isVisible()) boxes.push(await list.boundingBox());
        const top = Math.max(0, Math.min(...boxes.map((b) => b!.y)) - 8);
        const left = Math.max(0, Math.min(...boxes.map((b) => b!.x)) - 8);
        const bottom = Math.max(...boxes.map((b) => b!.y + b!.height)) + 8;
        const right = Math.max(...boxes.map((b) => b!.x + b!.width)) + 8;
        await page.screenshot({
          path: `${SHOTS}/${width}-${name}.png`,
          clip: { x: left, y: top, width: right - left, height: bottom - top },
        });
      };
      await shot("0-tags");

      // 0 tags → + Tag alone; opening the field changes no height.
      const lineClosed = await line.boundingBox();
      const tagInput = await revealTags(editor);
      expect((await line.boundingBox())!.height).toBe(lineClosed!.height);

      // Two short tags: chips and the field share one line.
      for (const name of ["alpha", "beta"]) {
        await tagInput.fill(name);
        await tagInput.press("Enter");
      }
      await expect(editor.locator(".annotation-panel-tag-text")).toHaveText(["alpha", "beta"]);
      await expect(tagInput).toBeFocused();
      await expect(tagInput).toHaveValue("");
      expect((await line.boundingBox())!.height).toBe(lineClosed!.height);
      const chips = editor.locator(".annotation-panel-tag");
      const fieldBox = await editor.locator(".annotation-panel-tag-field").boundingBox();
      const lastChip = await chips.last().boundingBox();
      expect(Math.abs(fieldBox!.y - lastChip!.y)).toBeLessThanOrEqual(1);
      expect(fieldBox!.x).toBeGreaterThan(lastChip!.x);

      // Backspace in the empty field does nothing.
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await expect(chips).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(tagInput).toHaveCount(0);
      await shot("2-tags");

      // Many and long tags: the line wraps; names wrap rather than truncate.
      const longName = "a-very-long-tag-name-that-cannot-fit-on-one-line-of-the-panel-at-all";
      const reopened = await revealTags(editor);
      for (const name of ["gamma", "delta", "epsilon", "zeta", "eta", longName]) {
        await reopened.fill(name);
        await reopened.press("Enter");
      }
      await expect(chips).toHaveCount(8);
      await expect
        .poll(async () => (await line.boundingBox())!.height)
        .toBeGreaterThan(lineClosed!.height * 2 - 1);
      const longText = editor.locator(".annotation-panel-tag-text").last();
      const fits = await longText.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).textOverflow !== "ellipsis",
      );
      expect(fits).toBe(true);
      const lineBox = await line.boundingBox();
      for (const chip of await chips.all()) {
        const box = (await chip.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(lineBox!.x + lineBox!.width + 1);
      }

      // Typing with suggestions open: every chip and the slot row stay
      // visible and uncovered; the slots stay usable.
      await reopened.fill("o");
      const listbox = editor.getByRole("listbox");
      await expect(listbox).toBeVisible();
      await expect(editor.getByRole("option", { name: "philosophy" })).toBeVisible();
      // Let the panel's placement observer re-pin and the list follow it.
      await page.waitForTimeout(150);
      const listBox = (await listbox.boundingBox())!;
      for (const target of [...(await chips.all()), slots]) {
        await expect(target).toBeVisible();
        expect(overlap(listBox, (await target.boundingBox())!)).toBe(false);
      }
      const viewport = page.viewportSize()!;
      expect(listBox.y).toBeGreaterThanOrEqual(0);
      expect(listBox.y + listBox.height).toBeLessThanOrEqual(viewport.height);
      await shot("many-tags-suggestions");
      await page.keyboard.press("Escape");
      await expect(reopened).toHaveValue("");
      await shot("many-tags");

      // Remove buttons stay reachable and labeled: chips → field → footer.
      const lastRemove = editor.getByRole("button", { name: `Remove tag ${longName}` });
      await lastRemove.focus();
      await page.keyboard.press("Tab");
      await expect(reopened).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(editor.getByRole("button", { name: "Copy highlight" })).toBeFocused();
      await expect(reopened).toHaveCount(0);

      // A slot applies while the field is open.
      await revealTags(editor);
      await editor.getByRole("button", { name: /^Apply slot 1/ }).click();
      await expect(editor).toBeVisible();
      // The panel stays inside the viewport after the line grew.
      const panelBox = (await editor.boundingBox())!;
      expect(panelBox.y).toBeGreaterThanOrEqual(0);
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(viewport.height + 1);
      await expect
        .poll(async () => (await readFirstHighlightRow(page))?.tags?.length)
        .toBeGreaterThanOrEqual(8);
    });
  }

  test("touch: tapping a bare spot outside the line closes the empty field", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, blockIdx, 0, 16);
    await page.keyboard.press("n");
    const editor = page.locator("#highlight-popover");
    const tagInput = await revealTags(editor);
    // The dialog's own padding: nothing focusable, so no blur on iOS.
    const box = (await editor.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + 3);
    await expect(tagInput).toHaveCount(0);
    await expect(editor).toBeVisible();
    await expect(editor.getByRole("button", { name: "Add tag", exact: true })).toBeFocused();
  });
});
