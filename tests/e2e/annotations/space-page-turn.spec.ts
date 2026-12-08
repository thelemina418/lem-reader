// tests/e2e/annotations/space-page-turn.spec.ts
// GitHub issue #175 — Space after closing the annotation panel turns the page
// and reopens the panel.
//
// Closing the panel returns focus to the highlight's <mark> (CONTEXT.md,
// Annotation panel). The next Space used to reach two window listeners: the
// page-turn bundle (turns the page) and the mark-activation handler (opened
// the panel again). The agreed rule:
//   1. Space always turns the page in the reading context, even with a
//      highlight focused. Only Enter opens a focused highlight's controls.
//   2. A page turn moves focus off a highlight left behind, to the new page's
//      start (PageTurnControls' focusNewPageTop: the reading surface's focus
//      home after a content-originated turn).
import { test, expect, type Page } from "@playwright/test";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  currentPageIdx,
  totalPages,
  highlightControls,
  noteTextarea,
  waitForReadingSurface,
  switchMode,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

/** Any open dialog: the annotation panel and the note editor share one. */
function anyOpenDialog(page: Page) {
  return page.locator("dialog[open]");
}

/** Is focus on a highlight mark? */
async function focusIsOnMark(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.activeElement?.closest("mark.highlight[data-highlight-id]") != null,
  );
}

test.describe("Space after the annotation panel (issue #175)", () => {
  test("note → Done → Space turns the page, opens nothing, and moves focus to the new page", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    expect(await totalPages(page), "needs at least 2 pages").toBeGreaterThanOrEqual(2);
    expect(await currentPageIdx(page)).toBe(0);

    // Create a highlight with the N shortcut (opens the note editor), type a
    // note, close with Done: focus returns to the mark.
    const blockIdx = await findFirstBlockWithText(page, 24);
    expect(blockIdx).not.toBe(-1);
    await selectRangeInBlock(page, blockIdx, 0, 18);
    await page.keyboard.press("n");
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    await expect(noteTextarea(page)).toBeFocused();
    await page.keyboard.type("A note for issue 175");
    await page.locator("#highlight-popover .highlight-popover-done").click();
    await expect(anyOpenDialog(page)).toHaveCount(0);
    await expect(mark).toBeFocused();

    // Space: the page turns and no panel opens.
    await page.keyboard.press("Space");
    await expect.poll(() => currentPageIdx(page)).toBe(1);
    await waitForReadingSurface(page);
    await expect(anyOpenDialog(page)).toHaveCount(0);
    await expect(highlightControls(page)).toHaveCount(0);
    // Focus left the highlight behind and now rests on the new page's start.
    await expect.poll(() => focusIsOnMark(page)).toBe(false);
    await expect(page.locator(".page-start-heading")).toBeFocused();

    // Shift+Space turns back without opening anything.
    await page.keyboard.press("Shift+Space");
    await expect.poll(() => currentPageIdx(page)).toBe(0);
    await waitForReadingSurface(page);
    await expect(anyOpenDialog(page)).toHaveCount(0);
  });

  test("Enter on a focused highlight opens its controls; Space does not", async ({ page }) => {
    await openArticle(page, FIXTURE);
    const blockIdx = await findFirstBlockWithText(page, 24);
    expect(blockIdx).not.toBe(-1);
    await selectRangeInBlock(page, blockIdx, 0, 18);
    await page.keyboard.press("h");
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    // Let the creation's undo grace and toolbar settle out of the way, then
    // put keyboard focus on the mark.
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await mark.focus();
    await expect(mark).toBeFocused();

    await page.keyboard.press("Enter");
    const controls = highlightControls(page);
    await expect(controls).toBeVisible();
    // Keyboard activation moves focus into the controls.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document
              .querySelector("dialog.annotation-panel[open]")
              ?.contains(document.activeElement) ?? false,
        ),
      )
      .toBe(true);
    await controls.getByRole("button", { name: "Done", exact: true }).click();
    await expect(anyOpenDialog(page)).toHaveCount(0);
    await expect(mark).toBeFocused();

    // Space from the same focused mark turns the page instead.
    await page.keyboard.press("Space");
    await expect.poll(() => currentPageIdx(page)).toBe(1);
    await expect(anyOpenDialog(page)).toHaveCount(0);
  });

  test("scrolling mode: Space on a focused highlight scrolls natively and opens nothing", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    const blockIdx = await findFirstBlockWithText(page, 24);
    expect(blockIdx).not.toBe(-1);
    await selectRangeInBlock(page, blockIdx, 0, 18);
    await page.keyboard.press("h");
    const mark = page.locator("mark.highlight").first();
    await expect(mark).toBeVisible();
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await mark.focus();
    const scrollBefore = await page.evaluate(() => window.scrollY);

    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollBefore);
    await expect(anyOpenDialog(page)).toHaveCount(0);
    // There is no page to leave in scrolling mode: focus stays where the
    // browser keeps it during a native scroll (the mark), so Tab continues
    // from the reader's place in document order.
    await expect(mark).toBeFocused();
  });
});
