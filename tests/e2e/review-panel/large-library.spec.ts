// tests/e2e/review-panel/large-library.spec.ts
// Issue #102 — the Annotations destination on a LARGE library (the shared
// heavy-library seed, tests/e2e/_heavyLibrary.ts, at a reduced scale). The
// panel now classifies a large library in short slices, renders its rows
// from a deferred (time-sliced) render, and lets offscreen cards skip
// rendering (content-visibility). None of that may change what a keyboard
// or screen-reader user can reach:
//   - every annotation still renders as a row, in one list (once every
//     "Show more" batch is drawn);
//   - EVERY row's controls are keyboard-reachable: in the tab order (not
//     inert, hidden or tabindex=-1), they take focus, and focus brings
//     them on screen; Tab crosses from one article's section to the next;
//   - Tab moves from an offscreen row straight into the next row, which
//     scrolls into view;
//   - a dialog opened from a far, offscreen row returns focus to its
//     trigger, on screen;
//   - a far row's jump reaches its passage and browser Back returns to an
//     operable panel.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import { pressTab } from "../annotations/_fixtures";

const OPTIONS = {
  articles: 40,
  longArticles: 2,
  paragraphsPerLongArticle: 120,
  highlights: 600,
  articleNotes: 40,
  readingSessions: 0,
  locations: 0,
};

/** Rows per "Show more" batch (ReviewView's LIST_BATCH). */
const BATCH = 50;

async function openAnnotations(page: Page): Promise<number> {
  test.setTimeout(240_000);
  const lib = await seedHeavyLibrary(page, OPTIONS);
  await page.goto(`${BASE}/#/notebook`);
  await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
  const expected = lib.highlights.length + lib.articleNotes.length;
  // The list draws in "Show more" batches; this file proves the whole long
  // list, so draw every batch first. The button is absent while rows are
  // still being checked (ReviewView `pending`), so its absence never means
  // "all drawn" (issue #280): the row count decides, and each press waits
  // for the button. Pressed by key, not pointer: a pointer jumps to the end
  // of a long list, where WebKit is still giving the skipped cards their
  // real height, and the button can move between mouse down and mouse up.
  const more = page.locator(".review-show-more button");
  let drawn = BATCH;
  await expect(rows(page)).toHaveCount(drawn, { timeout: 60_000 });
  while (drawn < expected) {
    await more.press("Enter");
    const firstNew = rows(page).nth(drawn);
    drawn = Math.min(drawn + BATCH, expected);
    await expect(rows(page)).toHaveCount(drawn, { timeout: 60_000 });
    // The list hands focus to the first new row; the next press takes it back.
    await expect(firstNew.locator("a, button").first()).toBeFocused();
  }
  await expect(more).toHaveCount(0);
  // A long list: offscreen cards skip rendering — the path this file proves.
  await expect(page.locator(".review-list")).toHaveClass(/\breview-list-long\b/);
  return expected;
}

const rows = (page: Page) => page.locator("li.review-item");

test.describe("Annotations destination — large library (issue #102)", () => {
  test("every annotation renders as a keyboard-reachable row, and the count line agrees", async ({
    page,
  }) => {
    const expected = await openAnnotations(page);
    // The in-page pass below focuses ~1,300 controls; on hosted WebKit it
    // alone runs close to four minutes (it waits frames for WebKit's focus
    // reveal), so this test gets more room than openAnnotations' 240s.
    // (Set after openAnnotations, whose own setTimeout would replace it.)
    test.setTimeout(480_000);
    await expect(page.locator(".review-count")).toHaveText(`${expected} annotations`);
    // Nothing honest is hidden while the list settles: no empty-state copy.
    await expect(page.getByText("No annotations match these filters.")).toHaveCount(0);

    // EVERY row is keyboard-reachable. One in-page pass over every row (a
    // real Tab walk over ~2,500 controls would dominate the run; the Tab
    // tests below prove the order between rows and sections): each control
    // must be tabbable and must actually receive focus — the focus a Tab
    // moves — scrolled into the viewport. Problems are collected, not
    // thrown, so one run names every unreachable row. "Scrolled into the
    // viewport" is read by the next rendering update: WebKit performs its
    // focus reveal there, not synchronously inside focus() (Chromium and
    // Firefox reveal synchronously, so they never wait).
    const report = await page.evaluate(async () => {
      const problems: string[] = [];
      const nextFrame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const onScreen = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        return !(rect.bottom <= 0 || rect.top >= window.innerHeight || rect.height === 0);
      };
      const items = [...document.querySelectorAll<HTMLLIElement>("li.review-item")];
      let controls = 0;
      for (const [i, item] of items.entries()) {
        const focusables = [
          ...item.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"),
        ];
        if (focusables.length === 0) problems.push(`row ${i}: no keyboard control`);
        for (const el of focusables) {
          controls++;
          const name = `row ${i} ${el.tagName.toLowerCase()} "${el.textContent?.trim()}"`;
          if (el.tabIndex < 0) problems.push(`${name}: tabindex ${el.tabIndex}`);
          if (el.closest("[inert], [hidden], [aria-hidden='true']")) {
            problems.push(`${name}: inside an inert/hidden subtree`);
          }
          el.focus();
          if (document.activeElement !== el) {
            problems.push(`${name}: did not take focus`);
            continue;
          }
          if (!onScreen(el)) {
            await nextFrame();
            if (!onScreen(el)) await nextFrame();
            if (!onScreen(el)) problems.push(`${name}: focused but not on screen`);
          }
        }
      }
      return { rows: items.length, controls, problems };
    });
    expect(report.rows).toBe(expected);
    expect(report.controls).toBeGreaterThanOrEqual(expected);
    expect(report.problems).toEqual([]);
  });

  test("Tab leaves an offscreen row into the next row and one section into the next", async ({
    page,
  }) => {
    await openAnnotations(page);
    const from = rows(page).nth(300);
    const next = rows(page).nth(301);
    // The row's LAST control, reached by script (its position, not the
    // traversal, is what this test sets up), then a real Tab — pressTab,
    // the repo's sequential-navigation key (macOS WebKit follows Safari's
    // default, where plain Tab skips links and buttons; Option+Tab walks
    // them). Shift+Tab back must ALSO bring the earlier row on screen: a
    // reveal upward, the case WebKit's content-visibility skips.
    const lastControl = from.locator("a[href], button:not([disabled])").last();
    await lastControl.focus();
    await expect(lastControl).toBeFocused();
    await expect(lastControl).toBeInViewport();
    await pressTab(page);
    const firstOfNext = next.locator("a[href], button:not([disabled])").first();
    await expect(firstOfNext).toBeFocused();
    await expect(firstOfNext).toBeInViewport();
    await pressTab(page, { shift: true });
    await expect(lastControl).toBeFocused();
    await expect(lastControl).toBeInViewport();

    // And across a section boundary: the last row of one article's section
    // into the first row of the next (headings are not tab stops).
    const sections = page.locator("section.review-section");
    expect(await sections.count()).toBeGreaterThan(11);
    const sectionEnd = sections
      .nth(10)
      .locator("li.review-item")
      .last()
      .locator("a[href], button:not([disabled])")
      .last();
    await sectionEnd.focus();
    await expect(sectionEnd).toBeFocused();
    await expect(sectionEnd).toBeInViewport();
    await pressTab(page);
    const nextSectionStart = sections
      .nth(11)
      .locator("li.review-item")
      .first()
      .locator("a[href], button:not([disabled])")
      .first();
    await expect(nextSectionStart).toBeFocused();
    await expect(nextSectionStart).toBeInViewport();
    await pressTab(page, { shift: true });
    await expect(sectionEnd).toBeFocused();
    await expect(sectionEnd).toBeInViewport();
  });

  test("a dialog opened from a far row returns focus to its trigger, on screen", async ({
    page,
  }) => {
    await openAnnotations(page);
    const trigger = page.getByRole("button", { name: /^Edit tags:/ }).nth(450);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeInViewport();
  });

  test("a far row's jump reaches its passage; Back returns to an operable panel", async ({
    page,
  }) => {
    const expected = await openAnnotations(page);
    const jump = page.getByRole("link", { name: /^Go to highlight:/ }).nth(400);
    const href = await jump.getAttribute("href");
    expect(href).toMatch(/^#\/article\/[^/]+\/h\/[^/]+$/);
    await jump.focus();
    await page.keyboard.press("Enter");
    const highlightId = href!.split("/h/")[1]!;
    await expect(page).toHaveURL(/#\/article\//);
    await expect(async () => {
      const focused = await page.evaluate(
        () => document.activeElement?.getAttribute?.("data-highlight-id") ?? null,
      );
      expect(focused, "the jump arrives focused on the far row's passage").toBe(highlightId);
    }).toPass({ timeout: 30_000 });
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Notebook" })).toBeVisible();
    // A fresh visit draws one batch again (the Notebook keeps no return state).
    await expect(rows(page)).toHaveCount(50, { timeout: 60_000 });
    const search = page.getByRole("searchbox", { name: "Search annotations" });
    await search.fill("harbor");
    await expect
      .poll(async () => {
        const n = await rows(page).count();
        return n > 0 && n < expected;
      })
      .toBe(true);
  });
});
