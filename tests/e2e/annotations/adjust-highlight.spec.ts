// tests/e2e/annotations/adjust-highlight.spec.ts
// Issue #258 — Highlight adjusting (CONTEXT.md): Adjust in the annotation
// panel puts the highlight into adjusting in the reading; each end has a
// handle (keyboard: a word per arrow, a character with Shift; pointer: drag,
// snapped to words); Done/Enter saves the new passage on the SAME record,
// Escape restores the original exactly; a handle stops at a neighbor's edge;
// in pages, an end crosses onto the next page.
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  FIXTURES,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  modeToggle,
  switchMode,
  wipeDatabase,
  highlightControls,
  currentPageIdx,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

interface Row {
  id: string;
  createdAt: string;
  position: { start: number; end: number };
  quote: { exact: string };
  color?: string;
  tags?: string[];
}

async function rows(page: Page): Promise<Row[]> {
  return page.evaluate(async (aid) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const all = await new Promise<Row[]>((resolve, reject) => {
      const req = db.transaction("highlights").objectStore("highlights").getAll();
      req.onsuccess = () => resolve(req.result as Row[]);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return all.filter((r) => (r as unknown as { articleId: string }).articleId === aid);
  }, FIXTURE);
}

async function inScrolling(page: Page): Promise<void> {
  if ((await modeToggle(page).getAttribute("aria-pressed")) !== "false") await switchMode(page);
}

/** Create one highlight over chars [from, to) of the first long block. */
async function createHighlight(page: Page, from: number, to: number): Promise<Row> {
  const block = await findFirstBlockWithText(page, 120);
  expect(block).not.toBe(-1);
  expect(await selectRangeInBlock(page, block, from, to)).toBeTruthy();
  const before = new Set((await rows(page)).map((r) => r.id));
  await page.keyboard.press("h");
  await expect.poll(async () => (await rows(page)).length).toBe(before.size + 1);
  return (await rows(page)).find((r) => !before.has(r.id))!;
}

async function beginAdjusting(page: Page, markIndex = 0): Promise<void> {
  const mark = page.locator("mark.highlight").nth(markIndex);
  await mark.click();
  const controls = highlightControls(page);
  await expect(controls).toBeVisible();
  await controls.getByRole("button", { name: "Adjust highlight", exact: true }).click();
  await expect(controls).toBeHidden();
  await expect(page.getByRole("group", { name: "Adjusting highlight" })).toBeVisible();
}

/** Highlight a few words near the end of page 1's last long block. */
async function highlightNearPageEnd(page: Page): Promise<Row> {
  const block = await page.evaluate(() => {
    const blocks = Array.from(
      document.querySelectorAll<HTMLElement>(".page-fragment [data-block-index]"),
    ).filter((b) => (b.textContent ?? "").length > 80);
    const last = blocks[blocks.length - 1];
    return last
      ? { index: Number(last.dataset.blockIndex), len: (last.textContent ?? "").length }
      : null;
  });
  expect(block).not.toBeNull();
  expect(
    await selectRangeInBlock(page, block!.index, block!.len - 30, block!.len - 18),
  ).toBeTruthy();
  await page.keyboard.press("h");
  await expect.poll(async () => (await rows(page)).length).toBe(1);
  return (await rows(page))[0]!;
}

const endHandle = (page: Page) => page.getByRole("slider", { name: "End of highlight" });
const startHandle = (page: Page) => page.getByRole("slider", { name: "Start of highlight" });

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test.describe("issue #258 — Highlight adjusting", () => {
  test("keyboard: Enter saves the new passage on the same highlight, note kept", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await inScrolling(page);
    const original = await createHighlight(page, 0, 20);
    // A note on the highlight, written through the panel.
    await page.locator("mark.highlight").first().click();
    await highlightControls(page).getByRole("button", { name: "Add note" }).click();
    // Type only once the note box holds focus, or the first key is lost.
    await expect(highlightControls(page).getByRole("textbox", { name: "Note" })).toBeFocused();
    await page.keyboard.type("Kept note");
    await highlightControls(page).getByRole("button", { name: "Done" }).click();
    await expect(highlightControls(page)).toBeHidden();

    await beginAdjusting(page);
    await expect(endHandle(page)).toBeFocused();
    const before = await endHandle(page).getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(endHandle(page)).not.toHaveAttribute("aria-valuenow", before!);
    await expect(endHandle(page)).toHaveAttribute("aria-valuetext", /^Ends at “.+”$/);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("group", { name: "Adjusting highlight" })).toBeHidden();

    await expect
      .poll(async () => (await rows(page))[0]?.position.end)
      .toBeGreaterThan(original.position.end);
    const [saved] = await rows(page);
    expect(saved!.id).toBe(original.id);
    expect(saved!.createdAt).toBe(original.createdAt);
    expect(saved!.color).toBe(original.color);
    expect(saved!.position.start).toBe(original.position.start);
    expect(saved!.quote.exact.length).toBe(saved!.position.end - saved!.position.start);
    expect(saved!.quote.exact.startsWith(original.quote.exact)).toBe(true);
    // The rendered passage follows; the note stays with the highlight.
    const shown = (
      await page.locator(`mark.highlight[data-highlight-id="${original.id}"]`).allTextContents()
    ).join("");
    expect(shown.replace(/\s+/g, " ").trim()).toBe(saved!.quote.exact.replace(/\s+/g, " ").trim());
    await page.locator("mark.highlight").first().click();
    await expect(highlightControls(page).getByRole("textbox", { name: "Note" })).toHaveValue(
      "Kept note",
    );
  });

  test("Escape cancels and restores the original extent exactly", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await inScrolling(page);
    const original = await createHighlight(page, 0, 20);
    const shownBefore = await page.locator("mark.highlight").allTextContents();

    await beginAdjusting(page);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await startHandle(page).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Adjusting highlight" })).toBeHidden();

    expect(await page.locator("mark.highlight").allTextContents()).toEqual(shownBefore);
    const [row] = await rows(page);
    expect(row!.position).toEqual(original.position);
    expect(row!.quote.exact).toBe(original.quote.exact);
    // Escape spent on adjusting never deleted the highlight (Escape ladder).
    expect(await rows(page)).toHaveLength(1);
  });

  test("an end stops at a neighboring highlight's edge and never passes one word", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await inScrolling(page);
    const left = await createHighlight(page, 0, 12);
    const right = await createHighlight(page, 40, 60);

    await beginAdjusting(page, 0);
    for (let i = 0; i < 25; i++) await page.keyboard.press("ArrowRight");
    const end = Number(await endHandle(page).getAttribute("aria-valuenow"));
    expect(end).toBeLessThanOrEqual(right.position.start);
    // The start can never pass the end's last word.
    await startHandle(page).focus();
    for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowRight");
    const start = Number(await startHandle(page).getAttribute("aria-valuenow"));
    expect(start).toBeLessThan(end);
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await rows(page)).find((r) => r.id === left.id)?.position.end)
      .toBe(end);
    const saved = (await rows(page)).find((r) => r.id === left.id)!;
    expect(saved.position.end).toBeLessThanOrEqual(right.position.start);
    // The start went as far as it may: one whole word remains.
    expect(saved.position.start).toBeGreaterThan(left.position.start);
    expect(saved.quote.exact).toMatch(/^\S+$/);
  });

  test("pointer: dragging the end handle snaps to a word and Done saves", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await inScrolling(page);
    const original = await createHighlight(page, 0, 12);
    await beginAdjusting(page);
    const handle = endHandle(page);
    const box = (await handle.boundingBox())!;
    const markBox = (await page.locator("mark.highlight").first().boundingBox())!;
    // Grab the grip (below the caret) and drag a few words along the line.
    const grabX = box.x + box.width / 2;
    const grabY = box.y + box.height + 6;
    await page.mouse.move(grabX, grabY);
    await page.mouse.down();
    await page.mouse.move(grabX + markBox.width * 0.6, grabY, { steps: 8 });
    await page.mouse.move(grabX + markBox.width * 1.3, grabY, { steps: 8 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect
      .poll(async () => (await rows(page))[0]?.position.end)
      .toBeGreaterThan(original.position.end);
    const [saved] = await rows(page);
    expect(saved!.id).toBe(original.id);
    // Snapped to a word: the passage never ends mid-word.
    const text = await page.evaluate(
      ({ id }) =>
        Array.from(document.querySelectorAll(`mark.highlight[data-highlight-id="${id}"]`))
          .filter((m) => !m.closest(".article-body-measurement"))
          .map((m) => m.textContent ?? "")
          .join(""),
      { id: original.id },
    );
    expect(saved!.quote.exact).toMatch(/\S$/);
    expect(text.length).toBeGreaterThan(12);
  });

  test("pages: stepping the end past the page's last word turns the page", async ({ page }) => {
    await openArticle(page, FIXTURE);
    expect(await modeToggle(page).getAttribute("aria-pressed")).toBe("true");
    const original = await highlightNearPageEnd(page);
    const startPage = await currentPageIdx(page);

    await beginAdjusting(page, 0);
    await expect(endHandle(page)).toBeFocused();
    // The arrows move the end, never the page: the page turns only when
    // the end crosses it (several words later).
    let presses = 0;
    while (presses < 120 && (await currentPageIdx(page)) === startPage) {
      await page.keyboard.press("ArrowRight");
      presses++;
    }
    expect(presses).toBeGreaterThan(1);
    await expect.poll(() => currentPageIdx(page)).toBe(startPage + 1);
    await expect(endHandle(page)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await rows(page))[0]?.position.end)
      .toBeGreaterThan(original.position.end);
    const [saved] = await rows(page);
    expect(saved!.id).toBe(original.id);
    expect(saved!.position.start).toBe(original.position.start);
    // The highlight now shows on both pages.
    await expect(
      page.locator(`.page-fragment mark.highlight[data-highlight-id="${original.id}"]`).first(),
    ).toBeVisible();
  });

  test("pages: a drag held at the page's far edge turns the page and crosses it", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    expect(await modeToggle(page).getAttribute("aria-pressed")).toBe("true");
    const original = await highlightNearPageEnd(page);
    const startPage = await currentPageIdx(page);
    await beginAdjusting(page, 0);

    const handle = (await endHandle(page).boundingBox())!;
    const area = (await page.locator(".page-fragment").first().boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height + 6);
    await page.mouse.down();
    // Hold against the page's bottom-right edge until the page turns.
    await page.mouse.move(area.x + area.width - 2, area.y + area.height - 2, { steps: 10 });
    await expect.poll(() => currentPageIdx(page), { timeout: 5_000 }).toBe(startPage + 1);
    // Carry the end into the new page's text, then let go.
    const target = await page.evaluate(() => {
      const block = Array.from(
        document.querySelectorAll<HTMLElement>(".page-fragment [data-block-index]"),
      ).find((b) => (b.textContent ?? "").trim().length > 200);
      const r = block!.getBoundingClientRect();
      // The grip hangs below the text edge: aim a line into the block.
      return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 60) };
    });
    await page.mouse.move(target.x, target.y, { steps: 10 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Done", exact: true }).click();

    await expect
      .poll(async () => (await rows(page))[0]?.position.end)
      .toBeGreaterThan(original.position.end);
    const [saved] = await rows(page);
    expect(saved!.id).toBe(original.id);
    expect(saved!.position.start).toBe(original.position.start);
    await expect(
      page.locator(`.page-fragment mark.highlight[data-highlight-id="${original.id}"]`).first(),
    ).toBeVisible();
  });
});
