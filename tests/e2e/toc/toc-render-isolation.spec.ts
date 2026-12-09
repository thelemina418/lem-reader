// tests/e2e/toc/toc-render-isolation.spec.ts
// Issue #182 — contents state never re-renders the article body. Opening the
// panel, the section spy's current-entry updates while scrolling, and an
// entry jump used to re-render the article body along with the whole reader
// (in paginated mode the mounted page and every block on it re-rendered on
// each reader commit; the panel re-rendered all its entries on every reader
// commit). Asserted with the test-only React render probe (_renderProbe.ts)
// on the synthetic many-headings work, plus the panel's scroll containment.
// The probe reads React internals (dev build), not layout; Chromium only.
import { test, expect, type Page } from "@playwright/test";
import { manyHeadingsArticle } from "../../fixtures/manyHeadings";
import { prepareFreshPage, seedRows } from "../portability/_portability";
import { readPagination, waitForPaginationSettled } from "../pagination/_harness";
import { installRenderProbe, readRenderProbe, resetRenderProbe } from "../_renderProbe";
import { BASE } from "../_base";

const WORK = manyHeadingsArticle(200);

/** The components that ARE the article body: the scrolling block tree, the
 *  mounted page, and the blocks either renders. */
const BODY = ["ArticleBody", "PageFragmentViewImpl", "BlockView"];
const NONE = Object.fromEntries(BODY.map((name) => [name, 0]));

test.skip(({ browserName }) => browserName !== "chromium", "React-internals probe; Chromium only");

test.beforeEach(async ({ page }) => {
  await installRenderProbe(page);
  await prepareFreshPage(page);
  await seedRows(page, { articles: [WORK as unknown as Record<string, unknown>] });
});

async function open(page: Page, mode: "paginated" | "scrolling"): Promise<void> {
  await page.goto(`${BASE}/#/article/${WORK.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await waitForPaginationSettled(page);
  if (mode === "scrolling") await toggleMode(page);
  await quiet(page);
}

async function toggleMode(page: Page): Promise<void> {
  const wasPaginated = (await page.locator(".page-fragment").count()) > 0;
  await page.getByRole("button", { name: "Paginated reading" }).click();
  if (wasPaginated) {
    await expect(page.locator(".page-fragment")).toHaveCount(0);
    await expect(page.locator(".article-body [data-block-index]").first()).toBeVisible();
  } else {
    await waitForPaginationSettled(page);
  }
}

/** Let debounced work (the spy's 250ms notify, scroll saves) drain. */
async function quiet(page: Page, ms = 700): Promise<void> {
  await page.evaluate(
    (ms) =>
      new Promise<void>((resolve) => setTimeout(() => requestAnimationFrame(() => resolve()), ms)),
    ms,
  );
}

async function bodyRenders(page: Page): Promise<Record<string, number>> {
  const { counts } = await readRenderProbe(page);
  return Object.fromEntries(BODY.map((name) => [name, counts[name] ?? 0]));
}

async function openPanel(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Table of contents" }).click();
  await expect(page.locator(".toc-panel")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector(".toc-panel")?.contains(document.activeElement)),
    )
    .toBe(true);
}

function entry(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Table of contents" })
    .getByRole("link", { name, exact: true });
}

test("scrolling with the panel closed: section changes re-render neither the body nor every entry", async ({
  page,
}) => {
  await open(page, "scrolling");
  await resetRenderProbe(page);
  const STEPS = 8;
  for (let step = 1; step <= STEPS; step++) {
    await page.evaluate((y) => window.scrollTo(0, y), step * 2_000);
    await quiet(page, 400);
  }
  const { counts } = await readRenderProbe(page);
  // The spy did run: the current entry moved with the reading…
  expect(counts["TocEntryLink"] ?? 0).toBeGreaterThan(0);
  // …and only the two rows whose current state flipped re-render per
  // change; the panel itself (and with it the 1,000-row list) never does —
  // the current entry lives in a per-row store, not panel state.
  expect(counts["TocEntryLink"] ?? 0).toBeLessThanOrEqual(2 * STEPS);
  expect(counts["TocPanel"] ?? 0).toBe(0);
  expect(await bodyRenders(page)).toEqual(NONE);
});

test("opening the panel never re-renders the body (both modes)", async ({ page }) => {
  await open(page, "paginated");
  for (const mode of ["paginated", "scrolling"] as const) {
    if (mode === "scrolling") {
      await toggleMode(page);
      await quiet(page);
    }
    await resetRenderProbe(page);
    await openPanel(page);
    await quiet(page);
    expect(await bodyRenders(page), mode).toEqual(NONE);
    await page.keyboard.press("Escape");
    await expect(page.locator(".toc-panel")).toBeHidden();
    await quiet(page);
  }
});

test("an entry jump re-renders only what the jump itself requires", async ({ page }) => {
  // Paginated: the jump commits a new page — that page renders, a bounded
  // number of times (its commit and settle), not once per reader commit.
  await open(page, "paginated");
  await openPanel(page);
  await resetRenderProbe(page);
  await entry(page, "Section 150").click();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent), { timeout: 15_000 })
    .toBe("Section 150");
  await quiet(page);
  const paged = await readRenderProbe(page);
  expect(paged.counts["PageFragmentViewImpl"] ?? 0).toBeGreaterThan(0);
  expect(paged.counts["PageFragmentViewImpl"] ?? 0).toBeLessThan(paged.counts["ArticleView"] ?? 0);
  expect((await readPagination(page))?.status).toBe("ok");

  // Scrolling: the jump is a scroll — the body has nothing to re-render.
  await toggleMode(page);
  await quiet(page);
  await openPanel(page);
  await resetRenderProbe(page);
  await entry(page, "Section 30").click();
  await quiet(page);
  expect(await bodyRenders(page)).toEqual(NONE);
});

test("wheeling past the panel's end never scrolls the page underneath", async ({ page }) => {
  await open(page, "scrolling");
  const before = await page.evaluate(() => window.scrollY);
  await openPanel(page);
  const panel = page.locator(".toc-panel");
  const box = (await panel.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Far past the list's end: the overflow must not chain to the document.
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 4_000);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".toc-panel")!;
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      }),
    )
    .toBe(true);
  await quiet(page, 300);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});
