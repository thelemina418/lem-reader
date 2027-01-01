// tests/e2e/annotations/note-key.spec.ts
// Issue #261 — N opens the current highlight's note (CONTEXT.md "Current
// highlight"), and N inside the open annotation panel goes to the note. The
// pure rules are pinned in tests/unit/annotations/current-highlight.test.ts,
// the hook wiring in use-selection-toolbar.test.tsx and the panel's N in
// note-key.test.tsx; these specs prove the real-DOM path:
//   - save with H, a slot digit, or a slot pill, then N: the panel opens on
//     that highlight with the note focused;
//   - Block stepping: H on a block, then N opens the new highlight (no
//     overlap refused);
//   - highlight stepping (]) then N opens its note, with an existing note's
//     caret at the end (never select-all);
//   - in the panel, N on a button shows + focuses the note; in the tag input
//     N types "n";
//   - the Escape ladder is unchanged (Escape closes the panel and the
//     highlight stays).
import { test, expect, type Page } from "@playwright/test";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  countHighlightsInDexie,
  switchMode,
  waitForReadingSurface,
  noteTextarea,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

const panel = (page: Page) => page.locator("dialog#highlight-popover[open]");

/** Select a run of text in the first block with enough of it. */
async function selectSomeText(page: Page, start = 0, end = 18): Promise<void> {
  const blockIdx = await findFirstBlockWithText(page, 40);
  expect(blockIdx).not.toBe(-1);
  expect(await selectRangeInBlock(page, blockIdx, start, end)).toBeTruthy();
  await expect(page.locator(".selection-toolbar")).toBeVisible();
}

/** The panel is open on `id` with the note focused, its caret at the end. */
async function expectNoteReady(page: Page, id: string, text = ""): Promise<void> {
  await expect(panel(page)).toBeVisible();
  const textarea = noteTextarea(page);
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveValue(text);
  const caret = await textarea.evaluate((el: HTMLTextAreaElement) => [
    el.selectionStart,
    el.selectionEnd,
  ]);
  expect(caret).toEqual([text.length, text.length]);
  // The panel belongs to that highlight: closing returns focus to its mark.
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(`#hl-${id}`)).toBeFocused();
}

async function onlyHighlightId(page: Page): Promise<string> {
  await expect(page.locator("mark.highlight").first()).toBeVisible();
  const id = await page.locator("mark.highlight").first().getAttribute("data-highlight-id");
  expect(id).toBeTruthy();
  return id!;
}

test.describe("N opens the current highlight's note (issue #261)", () => {
  for (const how of ["H", "slot digit", "slot pill"] as const) {
    test(`save with ${how}, then N: the panel opens on it with the note focused`, async ({
      page,
    }) => {
      await openArticle(page, FIXTURE);
      await selectSomeText(page);
      if (how === "H") await page.keyboard.press("h");
      else if (how === "slot digit") await page.keyboard.press("2");
      else await page.locator(".selection-toolbar-slot").first().click();
      const id = await onlyHighlightId(page);
      await expect(page.locator(".selection-toolbar")).toHaveCount(0);

      await page.keyboard.press("n");
      await expectNoteReady(page, id);
      // N opened the existing highlight; nothing new was made, and Escape
      // in the panel closed it without undoing the highlight.
      await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
      await expect(page.locator(`mark.highlight[data-highlight-id="${id}"]`).first()).toBeVisible();
    });
  }

  test("Block stepping: H on a block, then N opens the new highlight (no overlap refused)", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("b");
    await expect(page.locator("[data-block-current]")).toHaveCount(1);
    for (let i = 0; i < 20; i++) {
      const ok = await page.evaluate(() => {
        const el = document.querySelector("[data-block-current]");
        return el?.tagName === "P" && (el.textContent ?? "").length > 40;
      });
      if (ok) break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("h");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
    const id = await onlyHighlightId(page);

    await page.keyboard.press("n");
    await expect(panel(page)).toBeVisible();
    await expect(noteTextarea(page)).toBeFocused();
    await expect(page.locator(".status").filter({ hasText: /overlaps/i })).toHaveCount(0);
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(page.locator(`mark.highlight[data-highlight-id="${id}"]`).first()).toBeVisible();
  });

  test("step to a highlight with [, then N: its note opens with the caret at the end", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await selectSomeText(page, 0, 18);
    await page.keyboard.press("n"); // Highlight + note
    await expect(panel(page)).toBeVisible();
    const first = await onlyHighlightId(page);
    await noteTextarea(page).fill("A kept thought");
    await page.keyboard.press("Escape"); // saves and closes
    await expect(panel(page)).toHaveCount(0);

    // A second highlight later in the block is now the current highlight...
    await selectSomeText(page, 25, 40);
    await page.keyboard.press("h");
    await expect(page.locator("mark.highlight[data-highlight-id]")).not.toHaveCount(1);
    const second = await page.evaluate(
      (firstId) =>
        Array.from(document.querySelectorAll<HTMLElement>("mark.highlight[data-highlight-id]"))
          .map((m) => m.dataset.highlightId!)
          .find((hid) => hid !== firstId)!,
      first,
    );
    // ...until highlight stepping lands on the first one.
    await page.locator(`#hl-${second}`).focus();
    await page.keyboard.press("[");
    await expect(page.locator(`#hl-${first}`)).toBeFocused();
    await page.keyboard.press("n");
    await expectNoteReady(page, first, "A kept thought");
  });

  test("in the panel, N on Add note or Done goes to the note; in the tag input it types", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await selectSomeText(page);
    await page.keyboard.press("h");
    const id = await onlyHighlightId(page);
    // Enter on the mark opens the panel with focus on Add note (note hidden).
    await page.locator(`#hl-${id}`).focus();
    await page.keyboard.press("Enter");
    const addNote = panel(page).getByRole("button", { name: "Add note" });
    await expect(addNote).toBeFocused();
    await expect(addNote).toHaveAttribute("aria-keyshortcuts", "N");
    await expect(noteTextarea(page)).toBeHidden();

    await page.keyboard.press("n");
    await expect(noteTextarea(page)).toBeFocused();
    await expect(noteTextarea(page)).toHaveValue("");

    await page.keyboard.type("Words");
    await panel(page).getByRole("button", { name: "Done" }).focus();
    await page.keyboard.press("n");
    await expect(noteTextarea(page)).toBeFocused();
    await expect(noteTextarea(page)).toHaveValue("Words");
    expect(await noteTextarea(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(
      5,
    );

    await panel(page).getByRole("button", { name: "Add tag" }).click();
    const tagInput = panel(page).locator("input").first();
    await expect(tagInput).toBeFocused();
    await page.keyboard.press("n");
    await expect(tagInput).toHaveValue("n");
    await expect(tagInput).toBeFocused();
  });

  test("the N of Note and of Highlight + note is underlined", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await selectSomeText(page);
    const button = page.getByRole("button", { name: "Highlight + note" });
    await expect(button).toHaveAttribute("aria-keyshortcuts", "N");
    await button.hover();
    const label = page.locator(".selection-toolbar-label-text .shortcut-letter");
    await expect(label).toHaveText("n");
    await expect(label).toHaveCSS("text-decoration-line", "underline");
  });
});
