// tests/e2e/annotations/margin-notes.spec.ts
// Issue #127 — margin notes (CONTEXT.md "Margin note"): a highlight's note
// shown read-only in the inline-end margin beside its passage. The decision
// math (gutter, stacking, one-line preview) is pinned in
// tests/unit/annotations/margin-notes.test.ts; these specs prove the real-DOM
// wiring jsdom cannot:
//   - notes appear beside their highlights in both modes, lined up with the
//     highlight's first line, and stacked notes never overlap;
//   - visual only: aria-hidden, no tab stops, outside the reading content;
//   - hover pairing in both directions; clicking opens the annotation panel
//     with the editor in the note's place; the drawer hides notes;
//   - the setting removes them, and a narrow viewport shows nothing — with
//     the text column (and so pagination) unchanged either way.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  selectRangeInBlock,
  findFirstBlockWithText,
  switchMode,
  noteTextarea,
  drawerTrigger,
} from "./_fixtures";

const FIXTURE = FIXTURES[0]!; // essay-long-form

// Wide enough for the 280px inline-end gutter (see note-placement.spec.ts).
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

const notes = (page: Page) => page.locator(".margin-note:visible");

/** Highlight [start, end) of a block and save a note on it (selection → N). */
async function highlightWithNote(
  page: Page,
  block: number,
  start: number,
  end: number,
  text: string,
): Promise<void> {
  await selectRangeInBlock(page, block, start, end);
  await page.keyboard.press("n");
  const dialog = page.locator("dialog#highlight-popover");
  await expect(dialog).toBeVisible();
  await noteTextarea(page).fill(text);
  await page.locator("#highlight-popover .highlight-popover-done").click();
  await expect(dialog).not.toBeVisible();
}

function visibleMark(page: Page, nth = 0) {
  return page.locator("article.article-body mark.highlight[data-highlight-id]").nth(nth);
}

async function columnBox(page: Page) {
  return page.evaluate(() => {
    const body = Array.from(document.querySelectorAll<HTMLElement>(".article-body")).find(
      (el) => !el.closest(".article-body-measurement"),
    )!;
    const r = body.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

async function setMarginNotes(page: Page, on: boolean): Promise<void> {
  await page.getByRole("button", { name: "Reading settings", exact: true }).click();
  const group = page
    .locator("details.settings-group")
    .filter({ has: page.locator("summary", { hasText: /^Highlights$/ }) });
  if (!(await group.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await group.locator("summary").click();
  }
  const box = page.getByRole("checkbox", { name: "Show notes in the margin" });
  if (on) await box.check();
  else await box.uncheck();
  await page.keyboard.press("Escape");
}

test.describe("Issue #127 — margin notes", () => {
  for (const mode of ["paginated", "scrolling"] as const) {
    test(`a note sits in the inline-end margin beside its highlight (${mode})`, async ({
      page,
    }) => {
      await openArticle(page, FIXTURE);
      if (mode === "scrolling") await switchMode(page);
      const block = await findFirstBlockWithText(page, 60);
      await highlightWithNote(page, block, 0, 18, "A thought about this opening line.");

      await expect(notes(page)).toHaveCount(1);
      await expect(notes(page)).toHaveText("A thought about this opening line.");
      const note = (await notes(page).boundingBox())!;
      const mark = (await visibleMark(page).boundingBox())!;
      const col = await columnBox(page);
      expect(note.x, "inline-end margin, beside the column").toBeGreaterThanOrEqual(
        col.x + col.width,
      );
      expect(Math.abs(note.y - mark.y), "lined up with the highlight's top").toBeLessThan(3);
      await expect(page.locator(".margin-note-tick:visible")).toHaveCount(1);
      // The tick is a leader: it starts past the column and ends short of
      // the note's text, and the note draws no rule for it to cross.
      const tick = (await page.locator(".margin-note-tick:visible").boundingBox())!;
      const text = (await notes(page).locator(".margin-note-text").boundingBox())!;
      expect(tick.x, "tick starts past the column").toBeGreaterThanOrEqual(col.x + col.width);
      expect(tick.x + tick.width, "tick ends before the note's text").toBeLessThanOrEqual(text.x);
      expect(
        await notes(page).evaluate((el) => getComputedStyle(el).borderInlineStartWidth),
        "no vertical rule on the note",
      ).toBe("0px");

      // Visual only: hidden from assistive tech, not inside the reading
      // content (read-aloud), and never a tab stop.
      await expect(page.locator(".margin-notes")).toHaveAttribute("aria-hidden", "true");
      expect(await page.locator("article.article-body .margin-notes").count()).toBe(0);
      expect(
        await page.evaluate(
          () => document.querySelectorAll(".margin-notes [tabindex], .margin-notes button").length,
        ),
      ).toBe(0);
      const axe = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);
    });
  }

  test("stacked notes never overlap, in reading order", async ({ page }) => {
    await openArticle(page, FIXTURE);
    const block = await findFirstBlockWithText(page, 80);
    await highlightWithNote(page, block, 0, 10, "First note. ".repeat(12));
    await highlightWithNote(page, block, 20, 30, "Second note.");
    await expect(notes(page)).toHaveCount(2);
    const boxes = await notes(page).evaluateAll((els) =>
      els
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, text: el.textContent ?? "" };
        })
        .sort((p, q) => p.top - q.top),
    );
    // The earlier passage's note is on top; the later one stacks below it.
    expect(boxes[0]!.text).toContain("First note.");
    expect(boxes[0]!.bottom).toBeLessThanOrEqual(boxes[1]!.top + 0.5);
  });

  test("hovering pairs the note with its highlight in both directions", async ({ page }) => {
    await openArticle(page, FIXTURE);
    const block = await findFirstBlockWithText(page, 60);
    await highlightWithNote(page, block, 0, 18, "Pairing note.");
    const note = page.locator(".margin-note");
    const mark = visibleMark(page);
    // Done returned focus to the highlight; start from no focus pairing.
    await mark.evaluate((el) => (el as HTMLElement).blur());

    await note.hover();
    await expect(mark).toHaveAttribute("data-margin-paired", "");
    await expect(note).toHaveAttribute("data-margin-paired", "");

    await page.mouse.move(5, 450);
    await expect(note).not.toHaveAttribute("data-margin-paired");

    await mark.hover();
    await expect(note).toHaveAttribute("data-margin-paired", "");

    // Keyboard focus on the highlight pairs too, and holds while the
    // pointer is elsewhere.
    await page.mouse.move(5, 450);
    await expect(note).not.toHaveAttribute("data-margin-paired");
    await mark.focus();
    await expect(note).toHaveAttribute("data-margin-paired", "");
    await page.mouse.move(5, 460);
    await expect(note).toHaveAttribute("data-margin-paired", "");
  });

  test("clicking a note opens the annotation panel in the note's place; the docked panel stands in for notes", async ({
    page,
  }) => {
    // Narrow enough that every engine must slide the column to fit the panel:
    // at 1440 Firefox's slightly narrower column leaves room without it.
    await page.setViewportSize({ width: 1400, height: 900 });
    await openArticle(page, FIXTURE);
    const block = await findFirstBlockWithText(page, 60);
    await highlightWithNote(page, block, 0, 18, "Open me.");
    const note = (await notes(page).boundingBox())!;

    await notes(page).click();
    const dialog = page.locator("dialog#highlight-popover");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("data-placement", "gutter");
    const box = (await dialog.boundingBox())!;
    expect(Math.abs(box.x - note.x)).toBeLessThan(2);
    expect(Math.abs(box.y - note.y)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(notes(page)).toHaveCount(1);

    // ADR 0025 — at this width Highlights and notes docks in the margin band
    // and stands in for the margin notes. The text column slides over to keep
    // the next-page button clear, its size unchanged; closing the panel
    // brings the column and the notes back.
    const column = await columnBox(page);
    await drawerTrigger(page).click();
    await expect(page.getByRole("complementary", { name: /Highlights and notes/ })).toBeVisible();
    await expect(page.locator(".margin-note")).toHaveCount(0);
    const docked = (await columnBox(page))!;
    expect(docked).toEqual({ ...column, x: docked.x });
    expect(docked.x).toBeLessThan(column!.x);
    await drawerTrigger(page).click();
    await expect(page.getByRole("complementary", { name: /Highlights and notes/ })).toHaveCount(0);
    await expect(notes(page)).toHaveCount(1);
    expect(await columnBox(page)).toEqual(column);
  });

  test("the setting and a narrow viewport remove notes without moving the text column", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    const block = await findFirstBlockWithText(page, 60);
    await highlightWithNote(page, block, 0, 18, "Setting note.");
    await expect(notes(page)).toHaveCount(1);
    const withNotes = await columnBox(page);

    await setMarginNotes(page, false);
    await expect(page.locator(".margin-note")).toHaveCount(0);
    expect(await columnBox(page)).toEqual(withNotes);

    await setMarginNotes(page, true);
    await expect(notes(page)).toHaveCount(1);

    // Narrow: the margin is under the 280px minimum — nothing shown, no
    // fallback, and the setting keeps its value (notes return with room).
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(notes(page)).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(notes(page)).toHaveCount(1);
  });
});
