// tests/e2e/toc/toc-top.spec.ts
// Issue #181 — the Contents "Top" entry lands on the start of the OPEN
// article in every surface:
//   - paginated, WINDOWED article (the reported bug: Top used turnToPage(0),
//     which only turns within the currently loaded reading window — from a
//     far-window entry it stayed mid-book): page 1 of the first window, focus
//     on the h1;
//   - scrolling: scrollY 0, focus on the h1;
//   - a chapter of a book: the entry reads "Top of chapter" and lands on that
//     chapter's start.
// Top routes through the same window-aware jump every other entry uses
// (src/reader/jumpToOffset.ts) — no special-cased page turn.
import { test, expect, type Page } from "@playwright/test";
import { longProseArticle } from "../../fixtures/longProse";
import { prepareFreshPage, seedRows } from "../portability/_portability";
import { readPagination, waitForPaginationSettled } from "../pagination/_harness";
import { CHAPTER_ARTICLE, corpusRows } from "./_corpus";
import { BASE } from "../_base";

const LONG = longProseArticle();

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedRows(page, {
    articles: [LONG as unknown as Record<string, unknown>, ...corpusRows()],
  });
});

function nav(page: Page) {
  return page.getByRole("navigation", { name: "Table of contents" });
}

/** Open the panel and wait for its open-focus to FIRE (a one-shot focusin
 *  witness — toc-navigation.spec.ts openToc explains why activeElement alone
 *  cannot be polled after a previous jump's settle guard). */
async function openToc(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __lemTocOpenFocusSettled?: boolean };
    w.__lemTocOpenFocusSettled = false;
    const panel = document.querySelector(".toc-panel");
    if (!panel) return;
    const witness = (event: Event) => {
      if (event.target instanceof HTMLAnchorElement && panel.contains(event.target)) {
        w.__lemTocOpenFocusSettled = true;
        panel.removeEventListener("focusin", witness);
      }
    };
    panel.addEventListener("focusin", witness);
  });
  await page.getByRole("button", { name: "Table of contents" }).click();
  await expect(page.locator(".toc-panel")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __lemTocOpenFocusSettled?: boolean }).__lemTocOpenFocusSettled ===
          true,
      ),
    )
    .toBe(true);
}

/** The focused element's tag + text when it is the article h1. */
function focusedH1Text(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    return el instanceof HTMLHeadingElement && el.tagName === "H1" ? el.textContent : null;
  });
}

function focusedBlockText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el && el.dataset.blockIndex !== undefined ? el.textContent : null;
  });
}

async function openLong(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/article/${LONG.id}`);
  await expect(page.getByRole("heading", { level: 1, name: LONG.provenance.title })).toBeVisible();
}

test("paginated, windowed: Top from a far-window entry lands on page 1 with focus on the h1", async ({
  page,
}) => {
  await openLong(page);
  const opened = await waitForPaginationSettled(page);
  // Precondition: this really is the windowed surface (the bug's surface).
  expect(opened.scope, "long prose opens on the windowed surface").toBeDefined();

  await openToc(page);
  await nav(page).getByRole("link", { name: "Stage 639" }).click();
  await expect.poll(() => focusedBlockText(page), { timeout: 15_000 }).toBe("Stage 639");
  const far = await readPagination(page);
  expect(far?.scope?.startBlock ?? 0, "the jump left the first window").toBeGreaterThan(0);

  await openToc(page);
  await nav(page).getByRole("link", { name: "Top of article" }).click();
  await expect
    .poll(
      async () => {
        const dev = await readPagination(page);
        return {
          startBlock: dev?.scope?.startBlock,
          page: dev?.currentPageIdx,
          anchor: dev?.anchorOffset,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({ startBlock: 0, page: 0, anchor: 0 });
  await expect.poll(() => focusedH1Text(page)).toBe(LONG.provenance.title);
});

test("scrolling: Top lands at scrollY 0 with focus on the h1", async ({ page }) => {
  await openLong(page);
  await waitForPaginationSettled(page);
  await page.getByRole("button", { name: "Paginated reading" }).click();
  await expect(page.locator(".page-fragment")).toHaveCount(0);

  await openToc(page);
  await nav(page).getByRole("link", { name: "Stage 639" }).click();
  await expect.poll(() => focusedBlockText(page), { timeout: 15_000 }).toBe("Stage 639");
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

  await openToc(page);
  await nav(page).getByRole("link", { name: "Top of article" }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect.poll(() => focusedH1Text(page)).toBe(LONG.provenance.title);
});

test("a chapter of a book: the entry reads 'Top of chapter' and lands on the chapter's start", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/article/${CHAPTER_ARTICLE.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await waitForPaginationSettled(page);

  await openToc(page);
  await expect(nav(page).getByRole("link", { name: "Top of article" })).toHaveCount(0);
  await nav(page).getByRole("link", { name: "The ferry at dawn" }).click();
  await expect.poll(() => focusedBlockText(page)).toBe("The ferry at dawn");

  await openToc(page);
  await nav(page).getByRole("link", { name: "Top of chapter" }).click();
  await expect
    .poll(async () => {
      const dev = await readPagination(page);
      return { page: dev?.currentPageIdx, anchor: dev?.anchorOffset };
    })
    .toEqual({ page: 0, anchor: 0 });
  await expect.poll(() => focusedH1Text(page)).toBe(CHAPTER_ARTICLE.provenance.title);
});
