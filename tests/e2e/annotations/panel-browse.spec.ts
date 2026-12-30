// tests/e2e/annotations/panel-browse.spec.ts
// Highlights and notes for study (CONTEXT.md "Highlights and notes"; ADR
// 0025): on a laptop-width window the text column slides over, its width and
// pages unchanged; a book's other chapters can be browsed without the reading
// moving; type and slot buttons narrow the list; copying says so; and a wheel
// over the panel never scrolls the reading behind it.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import {
  articleNoteRow,
  confidentHighlightOn,
  highlightRow,
  prepareFreshPage,
  seedRows,
} from "../portability/_portability";
import { readPagination, waitForPaginationSettled } from "../pagination/_harness";
import { switchMode } from "./_fixtures";
import { BASE } from "../_base";

const [C0, C1] = CHAPTER_BOOK_CHAPTERS as [
  (typeof CHAPTER_BOOK_CHAPTERS)[number],
  (typeof CHAPTER_BOOK_CHAPTERS)[number],
];

const panel = (page: Page) => page.getByRole("complementary", { name: /Highlights and notes/ });
const entries = (page: Page) => panel(page).locator(".hn-entry");
const scopeButton = (page: Page) => panel(page).getByRole("button", { name: /Choose a chapter/ });

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.assign(window, { __copied: copied });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
  });
  await prepareFreshPage(page);
  await seedChapterBook(page);
  const at = (article: typeof C0, start: number, length: number, id: string, extra = {}) => ({
    ...highlightRow(article.id, confidentHighlightOn(article, { start, length }), id),
    ...extra,
  });
  await seedRows(page, {
    highlights: [
      at(C0, 24, 200, "h-0a", { color: "yellow" }),
      at(C0, 460, 90, "h-0b", { color: "green", tags: ["weather"] }),
      at(C1, 3200, 120, "h-1a", { color: "blue", tags: ["bells"] }),
    ],
    notes: [
      {
        schemaVersion: 1,
        id: "n-0a",
        highlightId: "h-0a",
        text: "Compare with the bell founders.",
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z",
      },
    ],
    articleNotes: [articleNoteRow(C1.id, "an-1", { text: "The founders keep their own ledger." })],
  });
  await page.goto(`${BASE}/#/article/${C0.id}`);
  await waitForPaginationSettled(page);
});

async function column(page: Page) {
  return page.locator("article.paginated-surface").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  });
}

test("the page slides over beside the panel, with its width and pages unchanged", async ({
  page,
}) => {
  const before = await column(page);
  const pagesBefore = await readPagination(page);
  await page.keyboard.press("a");
  await expect(panel(page)).toBeVisible();
  const after = await column(page);
  expect(after.width).toBeCloseTo(before.width, 1);
  expect(after.left).toBeLessThan(before.left);
  const box = (await panel(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(after.right);
  // The next-page chevron stands between the text and the panel.
  const next = (await page.locator(".page-turn-next").boundingBox())!;
  expect(next.x).toBeGreaterThanOrEqual(after.right - 0.5);
  expect(next.x + next.width).toBeLessThanOrEqual(box.x + 0.5);
  const pagesAfter = await readPagination(page);
  expect(pagesAfter?.pagesLength).toBe(pagesBefore?.pagesLength);
  expect(pagesAfter?.publicationSeq).toBe(pagesBefore?.publicationSeq);
  const axe = await new AxeBuilder({ page }).include(".hn-panel").analyze();
  expect(axe.violations).toEqual([]);
  // Closing puts it back exactly.
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  expect(await column(page)).toEqual(before);
});

test("another chapter is browsed without moving the reading; choosing an entry goes there", async ({
  page,
}) => {
  await page.keyboard.press("a");
  await expect(entries(page)).toHaveCount(2);
  await scopeButton(page).click();
  await expect(panel(page).locator(".hn-chapter").nth(0)).toHaveText(/Whole book\s*4/);
  await expect(panel(page).locator(".hn-chapter").nth(2)).toHaveText(/Bell Founders\s*2/);
  await panel(page).locator(".hn-chapter").nth(2).click();
  await expect(scopeButton(page)).toBeFocused();
  await expect(entries(page)).toHaveCount(1);
  await expect(panel(page)).toContainText("The founders keep their own ledger.");
  expect(page.url()).toContain(`#/article/${C0.id}`);
  // Another chapter's highlight can't be deleted from here.
  await entries(page).locator(".hn-jump").focus();
  await page.keyboard.press("d");
  await expect(entries(page)).toHaveCount(1);
  await entries(page).locator(".hn-jump").click();
  await page.waitForURL(new RegExp(`#/article/${C1.id}$`));
  await expect(page.locator("#hl-h-1a")).toBeFocused({ timeout: 10_000 });
  await expect(scopeButton(page)).toContainText("The Bell Founders");
  await expect(entries(page)).toHaveAttribute("aria-current", "true");
});

test("Whole book lists every chapter's highlights under its name, with a tick each", async ({
  page,
}) => {
  await page.keyboard.press("a");
  await scopeButton(page).click();
  await panel(page).locator(".hn-chapter").nth(0).click();
  await expect(panel(page).locator(".hn-group-title")).toHaveCount(2);
  await expect(entries(page)).toHaveCount(3);
  await expect(panel(page).locator(".hn-tick")).toHaveCount(3);
  await expect(panel(page).locator(".hn-tick[data-noted]")).toHaveCount(1);
});

test("type and slot buttons narrow the list, and press again to show all", async ({ page }) => {
  await page.keyboard.press("a");
  const noted = panel(page).getByRole("button", { name: "With notes, 1" });
  await noted.click();
  await expect(entries(page)).toHaveCount(1);
  await noted.click();
  await expect(entries(page)).toHaveCount(2);
  // Nothing to show, no button.
  await expect(panel(page).getByRole("button", { name: /^Article notes, / })).toHaveCount(0);
  const slots = panel(page).locator(".hn-chip-slot");
  await expect(slots).toHaveCount(2);
  await slots.nth(1).click();
  await expect(entries(page)).toHaveCount(1);
  await slots.nth(1).click();
  await panel(page).getByRole("button", { name: "Tags 1" }).click();
  await panel(page).getByRole("button", { name: "weather", exact: true }).click();
  await expect(entries(page)).toHaveCount(1);
});

test("C copies the passage, Shift+C a Markdown quotation, and the entry says so", async ({
  page,
}) => {
  await page.keyboard.press("a");
  const first = entries(page).first();
  await first.locator(".hn-jump").focus();
  await page.keyboard.press("c");
  await expect(first.locator(".hn-copy-tip")).toHaveText("Copied");
  await page.keyboard.press("Shift+C");
  await expect(first.locator(".hn-copy-tip")).toHaveText("Copied as Markdown");
  const [plain, markdown] = await page.evaluate(
    () => (window as unknown as { __copied: string[] }).__copied,
  );
  expect(plain).not.toContain(">");
  expect(markdown).toContain(`> ${plain}`);
  expect(markdown).toContain(`*${C0.provenance.title}*`);
  expect(markdown).toContain("Compare with the bell founders.");
});

test("right-click offers the entry's actions", async ({ page }) => {
  await page.keyboard.press("a");
  await entries(page).nth(1).locator(".hn-jump").click({ button: "right" });
  const menu = page.getByRole("list", { name: "Highlight actions" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(entries(page).nth(1).locator(".hn-jump")).toBeFocused();
  await entries(page).nth(1).locator(".hn-jump").click({ button: "right" });
  await menu.getByRole("button", { name: "Delete" }).click();
  await expect(entries(page)).toHaveCount(1);
});

test("shortened entries stay shortened after a reload", async ({ page }) => {
  await page.keyboard.press("a");
  const quote = entries(page).first().locator(".hn-quote");
  const full = (await quote.boundingBox())!.height;
  await panel(page).getByRole("button", { name: "Shorten entries" }).click();
  await expect.poll(async () => (await quote.boundingBox())!.height).toBeLessThan(full);
  await page.waitForTimeout(400); // the debounced settings save
  await page.reload();
  await expect(panel(page).getByRole("button", { name: "Shorten entries" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a wheel over the filters never scrolls the reading", async ({ page }) => {
  await switchMode(page);
  await page.keyboard.press("a");
  await panel(page).locator(".hn-chip").first().hover();
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});

for (const from of ["the list", "the reading"] as const) {
  test(`A closes what A opened, from ${from}`, async ({ page }) => {
    await page.keyboard.press("a");
    await expect(entries(page).first()).toBeVisible();
    await expect(panel(page).locator(":focus")).toHaveCount(1);
    if (from === "the reading") {
      await page.keyboard.press("F6");
      await expect(panel(page).locator(":focus")).toHaveCount(0);
    }
    await page.keyboard.press("a");
    await expect(panel(page)).toHaveCount(0);
  });
}

test("a click beside the text closes the panel; a click in the text leaves it", async ({
  page,
}) => {
  await page.keyboard.press("a");
  await expect(panel(page)).toBeVisible();
  const text = page.locator("article.paginated-surface p").last();
  await text.click({ position: { x: 4, y: 4 } });
  await expect(panel(page)).toBeVisible();
  // The strip of page left of the text, clear of the page-turn button.
  const left = (await column(page)).left;
  await page.mouse.click(left / 2, 200);
  await expect(panel(page)).toHaveCount(0);
});

test("the sheet closes with A too", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  // Open at this width: WebKit lays a resize out after the call returns, so a
  // key pressed at once would still find room to dock.
  await page.reload();
  await waitForPaginationSettled(page);
  await page.keyboard.press("a");
  const sheet = page.locator("dialog.annotations-drawer");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("a");
  await expect(sheet).toBeHidden();
});

test("the annotation panel opens clear of the list, and a click away closes it", async ({
  page,
}) => {
  await page.keyboard.press("a");
  for (const id of ["h-0a", "h-0b"]) {
    await panel(page).locator(`[data-highlight-id="${id}"] .hn-open`).click();
    const editor = page.locator("dialog.highlight-popover");
    await expect(editor).toBeVisible();
    const box = (await editor.boundingBox())!;
    const list = (await panel(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(list.x);
    await page.mouse.click(list.x + 20, list.y + list.height - 60);
    await expect(editor).toBeHidden();
    await expect(panel(page)).toBeVisible();
  }
});
