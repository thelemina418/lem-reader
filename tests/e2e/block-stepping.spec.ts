// tests/e2e/block-stepping.spec.ts
// Issue #211 — Block stepping (CONTEXT.md "Block stepping", "Current block",
// "Block marker") through real keys in a real browser:
//   A. B toggles it: on, the marker lands on the first block in view and the
//      block takes real focus (tabindex -1, never in the Tab order); off, the
//      marker goes and the page stays put. The choice persists (a device
//      setting).
//   B. Pages: ArrowDown / J step down, ArrowUp / K up; stepping past the
//      page's last block turns the page and lands on the first block that
//      STARTS on the new page; stepping back lands on the previous page's
//      last block.
//   C. Scrolling: each step brings the block fully into view below the
//      sticky chrome.
//   D. With nothing selected, a slot digit creates a highlight covering
//      exactly the current block's text; Enter selects the block under the
//      selection toolbar (a second Enter commits).
//   E. A plain click moves the current block.
//   F. Read-aloud: Play starts at the current block, stepping moves the
//      voice, and the marker follows the block being spoken.
//   G. The reader stays axe-clean with a current block focused (the
//      reader-wide scan lives in a11y.spec.ts).
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  FIXTURES,
  wipeDatabase,
  openArticle,
  switchMode,
  currentPageIdx,
  totalPages,
  waitForReadingSurface,
  countHighlightsInDexie,
} from "./annotations/_fixtures";
import { openArticle as openWithFakeSpeech, playAndAwaitProbe } from "./readaloud/_harness";

const FIXTURE = FIXTURES[0]!; // essay-long-form

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

/** The marked block's facts, from the page. */
async function current(page: Page) {
  return page.evaluate(() => {
    const marked = Array.from(document.querySelectorAll<HTMLElement>("[data-block-current]"));
    const el = marked[0];
    if (!el) return { count: 0 } as const;
    const block = el.closest<HTMLElement>("[data-block-index]");
    const rect = el.getBoundingClientRect();
    return {
      count: marked.length,
      focused: document.activeElement === el,
      tabIndex: el.getAttribute("tabindex"),
      tag: el.tagName,
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      blockIndex: Number(block?.getAttribute("data-block-index")),
      sliceStart: Number(block?.getAttribute("data-block-grapheme-start") ?? 0),
      isTopLevel: block === el,
      inPage: el.closest(".page-fragment") !== null,
      top: rect.top,
      bottom: rect.bottom,
    } as const;
  });
}

async function readSetting(page: Page): Promise<boolean | undefined> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const row = await new Promise<unknown>((resolve, reject) => {
        const getReq = db
          .transaction("settings", "readonly")
          .objectStore("settings")
          .get("reader-prefs");
        getReq.onsuccess = () => resolve(getReq.result);
        getReq.onerror = () => reject(getReq.error);
      });
      return (row as { value?: { blockStepping?: boolean } } | undefined)?.value?.blockStepping;
    } finally {
      db.close();
    }
  });
}

/** The reading line (where the sticky chrome ends) in scrolling mode. */
async function readingLine(page: Page): Promise<number> {
  return page.evaluate(() => {
    const block = document.querySelector(
      ".article-body:not(.article-body-measurement) [data-block-index]",
    );
    return block ? Number.parseFloat(getComputedStyle(block).scrollMarginTop) : 0;
  });
}

async function currentText(page: Page): Promise<string | null> {
  const c = await current(page);
  return c.count === 1 ? c.text : null;
}

const squash = (s: string) => s.replace(/\s+/g, "");

test.describe("Block stepping (issue #211)", () => {
  test("B turns it on at the first block in view with focus, and off again", async ({ page }) => {
    await openArticle(page, FIXTURE);
    expect((await current(page)).count).toBe(0);

    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const on = await current(page);
    if (on.count !== 1) throw new Error("no marker");
    expect(on.focused).toBe(true);
    expect(on.tabIndex).toBe("-1");
    expect(on.inPage).toBe(true);
    // The first stop on page 1: the page's first text block.
    const firstStop = await page.evaluate(() => {
      const first = document.querySelector<HTMLElement>(
        ".page-fragment :is(p, h1, h2, h3, h4, h5, h6, pre, li, figcaption)",
      );
      return (first?.textContent ?? "").replace(/\s+/g, " ").trim();
    });
    expect(on.text).toBe(firstStop);
    await expect.poll(() => readSetting(page)).toBe(true);

    const pageBefore = await currentPageIdx(page);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(0);
    expect(await currentPageIdx(page)).toBe(pageBefore);
    await expect.poll(() => readSetting(page)).toBe(false);
  });

  test("pages: arrows and J/K step; a page edge turns the page and lands per the split rule", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    expect(await totalPages(page), "needs at least 2 pages").toBeGreaterThanOrEqual(2);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const first = await currentText(page);
    expect(first).not.toBeNull();

    await page.keyboard.press("ArrowDown");
    await expect.poll(() => currentText(page)).not.toBe(first);
    const second = await currentText(page);
    await page.keyboard.press("k");
    await expect.poll(() => currentText(page)).toBe(first);
    await page.keyboard.press("j");
    await expect.poll(() => currentText(page)).toBe(second);

    // Step down until the page turns.
    const startPage = await currentPageIdx(page);
    let lastOnStartPage = await current(page);
    for (let i = 0; i < 80 && (await currentPageIdx(page)) === startPage; i++) {
      lastOnStartPage = await current(page);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(30);
    }
    await expect.poll(() => currentPageIdx(page)).toBe(startPage + 1);
    await waitForReadingSurface(page);
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const landed = await current(page);
    if (landed.count !== 1 || lastOnStartPage.count !== 1) throw new Error("no marker");
    expect(landed.focused).toBe(true);
    expect(landed.inPage).toBe(true);
    // The first stop that STARTS here: never the continuation of the block
    // just left (a top-level fragment opening mid-block is a continuation).
    expect(landed.isTopLevel && landed.sliceStart > 0).toBe(false);
    const firstStarting = await page.evaluate(() => {
      const fragment = document.querySelector(".page-fragment")!;
      const leaves = Array.from(
        fragment.querySelectorAll<HTMLElement>(":is(p, h2, h3, h4, pre, li, figcaption)"),
      ).filter((el) => {
        const block = el.closest<HTMLElement>("[data-block-index]");
        // Only a whole top-level text block is unambiguous here.
        return block === el && Number(block.getAttribute("data-block-grapheme-start") ?? 0) === 0;
      });
      return (leaves[0]?.textContent ?? "").replace(/\s+/g, " ").trim();
    });
    if (landed.isTopLevel) expect(landed.text).toBe(firstStarting);

    // Back across the edge: the previous page's last block.
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => currentPageIdx(page)).toBe(startPage);
    await waitForReadingSurface(page);
    await expect
      .poll(async () => {
        const c = await current(page);
        return c.count === 1 ? c.blockIndex : null;
      })
      .toBe(lastOnStartPage.blockIndex);
    expect((await current(page)).count === 1 && (await current(page)).focused).toBe(true);
  });

  test("scrolling: each step brings the block fully into view below the sticky chrome", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const line = await readingLine(page);
    const viewport = page.viewportSize()!;
    const scrollBefore = await page.evaluate(() => window.scrollY);
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press(i % 2 === 0 ? "ArrowDown" : "j");
      const c = await current(page);
      if (c.count !== 1) throw new Error("no marker");
      expect(c.focused).toBe(true);
      expect(c.top).toBeGreaterThanOrEqual(line - 1);
      // Fully visible — unless the block is taller than the band (top wins).
      if (c.bottom - c.top <= viewport.height - line) {
        expect(c.bottom).toBeLessThanOrEqual(viewport.height + 1);
      }
    }
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollBefore);
    // Up steps back (and never under the chrome).
    await page.keyboard.press("ArrowUp");
    const up = await current(page);
    if (up.count !== 1) throw new Error("no marker");
    expect(up.top).toBeGreaterThanOrEqual(line - 1);
  });

  test("a slot digit with nothing selected highlights exactly the current block", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    // Step to a body paragraph.
    let c = await current(page);
    for (let i = 0; i < 20 && !(c.count === 1 && c.tag === "P" && c.text.length > 40); i++) {
      await page.keyboard.press("ArrowDown");
      c = await current(page);
    }
    if (c.count !== 1 || c.tag !== "P") throw new Error("no paragraph reached");

    await page.keyboard.press("2");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
    const exact = await page.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const req = indexedDB.open("lem-reader");
          req.onsuccess = () => {
            const getAll = req.result
              .transaction("highlights", "readonly")
              .objectStore("highlights")
              .getAll();
            getAll.onsuccess = () => {
              resolve((getAll.result as Array<{ quote: { exact: string } }>)[0]!.quote.exact);
              req.result.close();
            };
            getAll.onerror = () => reject(getAll.error);
          };
          req.onerror = () => reject(req.error);
        }),
    );
    expect(squash(exact)).toBe(squash(c.text));
    // The marks cover the whole block, and the block stays current.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.querySelector("[data-block-current]");
          return Array.from(el?.querySelectorAll("mark.highlight") ?? [])
            .map((m) => m.textContent)
            .join("");
        }),
      )
      .toBe(await page.evaluate(() => document.querySelector("[data-block-current]")?.textContent));
  });

  test("Enter with nothing selected opens the selection toolbar over the block", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    await page.keyboard.press("ArrowDown");
    const c = await current(page);
    if (c.count !== 1) throw new Error("no marker");

    await page.keyboard.press("Enter");
    await expect(page.locator(".selection-toolbar")).toBeVisible();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(squash(selected)).toBe(squash(c.text));
    // A second Enter commits the default slot, as for any selection.
    await page.keyboard.press("Enter");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
  });

  test("a plain click moves the current block", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const target = page.locator(".page-fragment > p").nth(1);
    const box = (await target.boundingBox())!;
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await expect
      .poll(async () => {
        const c = await current(page);
        return c.count === 1 ? c.text : null;
      })
      .toBe(((await target.textContent()) ?? "").replace(/\s+/g, " ").trim());
  });

  test("the reader is axe-clean with a current block focused, in both modes", async ({ page }) => {
    await openArticle(page, "list-reference");
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
    const scan = async () => {
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      return results.violations
        .filter((v) => ["serious", "critical"].includes(v.impact ?? ""))
        .map((v) => v.id);
    };
    expect(await scan()).toEqual([]);
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    expect(await scan()).toEqual([]);
  });

  test("read-aloud: Play starts at the current block, a step moves the voice, the marker follows speech", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openWithFakeSpeech(page, "word");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForSelector(".page-fragment [data-block-index]");
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const first = await currentText(page);
    if (first === null) throw new Error("no marker");

    const live = () =>
      page.evaluate(() =>
        (window as unknown as { __speechLiveText: () => string | null }).__speechLiveText(),
      );
    await playAndAwaitProbe(page);
    // The first spoken sentence opens the current block.
    await expect
      .poll(async () => squash(first).startsWith(squash((await live()) ?? "#")))
      .toBe(true);

    // Stepping moves the voice to the new block.
    await page.locator("[data-block-current]").focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => currentText(page)).not.toBe(first);
    const second = (await currentText(page))!;
    await expect
      .poll(async () => squash(second).startsWith(squash((await live()) ?? "#")))
      .toBe(true);

    // Speech moving on to the next block carries the marker with it (and
    // the follower turns the page when that block starts on the next one).
    // __speechAdvance fires onstart for the live chunk (the spoken range the
    // marker follows) and returns its text. The marked fragment may be only
    // part of a split block, so drive speech until the marker moves, then
    // check it marks the chunk being spoken.
    let spokenNow: string | null = null;
    let moved = false;
    for (let i = 0; i < 30 && !moved; i++) {
      spokenNow =
        (await page.evaluate(() =>
          (window as unknown as { __speechAdvance: () => string | null }).__speechAdvance(),
        )) ?? spokenNow;
      await page.waitForTimeout(100);
      const now = await currentText(page);
      moved = now !== null && now !== second;
    }
    expect(moved).toBe(true);
    expect(spokenNow).not.toBeNull();
    expect(squash((await currentText(page)) ?? "")).toContain(squash(spokenNow!));
  });
});
