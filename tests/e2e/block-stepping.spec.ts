// tests/e2e/block-stepping.spec.ts
// Issue #211 — Block stepping (CONTEXT.md "Block stepping", "Current block",
// "Block marker") through real keys in a real browser:
//   A. B toggles it: on, the marker lands on the first block in view and the
//      block takes real focus (tabindex -1, never in the Tab order); off, the
//      marker goes and the page stays put. The choice persists (a device
//      setting).
//   B. Pages: ArrowDown / J step down, ArrowUp / K up; stepping past the
//      page's last block turns the page and lands on the new page's first
//      block — the rest of a split block when the page opens with it (issue
//      #218); stepping back lands on the previous page's last block.
//   B2. Issue #218: a paragraph split across a page turn is one block shown
//      on both pages — a forward step lands on its rest at the top, the next
//      step moves on, and a slot digit there highlights the WHOLE paragraph.
//   C. Scrolling: each step brings the block fully into view below the
//      sticky chrome. "A screenful at a time" (the default) brings a block
//      stepped onto past the bottom in near the top; "in the middle" keeps
//      every current block centered.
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
import { expandSettingsGroup, openSettingsPanel } from "./settings";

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

/** The stored color of the reading's first highlight. */
async function firstHighlightColor(page: Page): Promise<string | undefined> {
  return page.evaluate(
    () =>
      new Promise<string | undefined>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const all = req.result
            .transaction("highlights", "readonly")
            .objectStore("highlights")
            .getAll();
          all.onsuccess = () => {
            resolve((all.result as Array<{ color?: string }>)[0]?.color);
            req.result.close();
          };
          all.onerror = () => reject(all.error);
        };
      }),
  );
}

/** The stored text of the reading's first highlight. */
async function firstHighlightExact(page: Page): Promise<string> {
  return page.evaluate(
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
    // The new page's first block — the rest of the block just left when the
    // page opens with it (issue #218), otherwise the first block that starts.
    const firstLeafIsMarked = await page.evaluate(() => {
      const first = document.querySelector<HTMLElement>(
        ".page-fragment :is(p, h1, h2, h3, h4, h5, h6, pre, li, figcaption)",
      );
      return first !== null && first.closest("[data-block-current]") !== null;
    });
    expect(firstLeafIsMarked).toBe(true);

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

  test("pages: a split paragraph's rest is a stop after the turn, and a digit highlights it whole (issue #218)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // A phone viewport, so a paragraph split across a turn does not hang on
    // font metrics: at the desktop default the essay can lay out as whole
    // paragraphs on every page (the Linux guest gives 8 blocks on 3 pages,
    // none split), leaving nothing for this test to step across. At 360 px
    // the paragraphs run several times taller across many more turns.
    await page.setViewportSize({ width: 360, height: 640 });
    await openArticle(page, FIXTURE);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);

    // Step on through the reading until a forward turn opens a page with the
    // rest of the paragraph just left.
    let before = await current(page);
    let landed = before;
    let found = false;
    for (let i = 0; i < 300 && !found; i++) {
      const pageBefore = await currentPageIdx(page);
      before = await current(page);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(30);
      if ((await currentPageIdx(page)) === pageBefore) continue;
      await waitForReadingSurface(page);
      await expect.poll(async () => (await current(page)).count).toBe(1);
      landed = await current(page);
      found =
        before.count === 1 &&
        before.tag === "P" &&
        before.isTopLevel &&
        landed.count === 1 &&
        landed.tag === "P" &&
        landed.isTopLevel &&
        landed.sliceStart > 0 &&
        landed.blockIndex === before.blockIndex;
    }
    if (!found || before.count !== 1 || landed.count !== 1) {
      throw new Error("no paragraph split across a forward page turn");
    }

    // The marker sits beside the rest, at the top of the new page, with focus.
    expect(landed.focused).toBe(true);
    expect(landed.inPage).toBe(true);
    const topOfPage = await page.evaluate(() => {
      const first = document.querySelector(".page-fragment [data-block-index]");
      return first === document.querySelector("[data-block-current]");
    });
    expect(topOfPage).toBe(true);
    // The whole paragraph is its start on the previous page plus its rest.
    const whole = before.text + landed.text;

    // A slot digit here highlights the WHOLE paragraph, not only the rest.
    await page.keyboard.press("1");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);
    const exact = await firstHighlightExact(page);
    expect(squash(exact)).toBe(squash(whole));

    // The next step moves on to the block after the paragraph.
    await page.locator("[data-block-current]").focus();
    const pageNow = await currentPageIdx(page);
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(async () => {
        const c = await current(page);
        return c.count === 1 ? c.blockIndex : null;
      })
      .not.toBe(landed.blockIndex);
    expect(await currentPageIdx(page)).toBe(pageNow);

    // Back to the rest, then back across the edge: the paragraph's start.
    await page.keyboard.press("ArrowUp");
    await expect
      .poll(async () => {
        const c = await current(page);
        return c.count === 1 ? [c.blockIndex, c.sliceStart] : null;
      })
      .toEqual([landed.blockIndex, landed.sliceStart]);
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => currentPageIdx(page)).toBe(pageNow - 1);
    await waitForReadingSurface(page);
    await expect
      .poll(async () => {
        const c = await current(page);
        return c.count === 1 ? [c.blockIndex, squash(c.text)] : null;
      })
      .toEqual([before.blockIndex, squash(before.text)]);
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

  test("scrolling, a screenful at a time: a step past the bottom brings the block in near the top", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    await waitForReadingSurface(page);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const line = await readingLine(page);
    const viewport = page.viewportSize()!;
    // Step until a step scrolls; that block lands near the top of the band.
    let scrolledTop: number | null = null;
    for (let i = 0; i < 40 && scrolledTop === null; i++) {
      const before = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("ArrowDown");
      const after = await page.evaluate(() => window.scrollY);
      if (after !== before) {
        const c = await current(page);
        if (c.count !== 1) throw new Error("no marker");
        scrolledTop = c.top;
      }
    }
    if (scrolledTop === null) throw new Error("no step scrolled");
    expect(scrolledTop).toBeGreaterThanOrEqual(line - 1);
    expect(scrolledTop).toBeLessThan(line + (viewport.height - line) * 0.25);
  });

  test("scrolling, in the middle: every step centers the current block", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await switchMode(page);
    await waitForReadingSurface(page);
    const panel = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Reading");
    const group = panel.getByRole("group", { name: "Block stepping in scrolling" });
    await expect(group.getByRole("radio", { name: /screenful/ })).toBeChecked();
    await group.getByRole("radio", { name: /middle/ }).check();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // The panel hands focus back in its async `close` handler (to the gear
    // where clicking focused it; WebKit doesn't focus a clicked button).
    // B must come after, or that handoff takes focus off the block and the
    // steps never reach it: wait for focus to leave the dialog, then a
    // couple of frames for the handler to finish.
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest("dialog") == null))
      .toBe(true);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );

    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).focused).toBe(true);
    const line = await readingLine(page);
    const viewport = page.viewportSize()!;
    const bandMiddle = (line + viewport.height) / 2;
    // Centering holds wherever the reading can scroll that far (at its
    // start and end the scroll is clamped).
    let centered = 0;
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press(i % 5 === 4 ? "ArrowUp" : "ArrowDown");
      // The step reached the block (a re-render that replaces it hands
      // focus back a frame later, so poll).
      await expect.poll(async () => (await current(page)).focused).toBe(true);
      const c = await current(page);
      if (c.count !== 1) throw new Error("no marker");
      const [scrollY, maxScroll] = await page.evaluate(() => [
        window.scrollY,
        document.documentElement.scrollHeight - window.innerHeight,
      ]);
      if (scrollY <= 0 || scrollY >= maxScroll - 1) continue;
      if (c.bottom - c.top >= viewport.height - line) {
        expect(Math.abs(c.top - line)).toBeLessThanOrEqual(2); // too tall: top wins
      } else {
        expect(Math.abs((c.top + c.bottom) / 2 - bandMiddle)).toBeLessThanOrEqual(2);
      }
      centered++;
    }
    expect(centered).toBeGreaterThan(0);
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
    const exact = await firstHighlightExact(page);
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

  test("on a highlighted block, Enter opens its panel and a digit changes its slot", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("1");
    await expect.poll(() => countHighlightsInDexie(page, FIXTURE)).toBe(1);

    await page.keyboard.press("2");
    await expect.poll(() => firstHighlightColor(page)).toBe("yellow");
    await page.keyboard.press("Enter");
    await expect(page.locator("#highlight-popover")).toBeVisible();
    await expect(page.locator(".selection-toolbar")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator("#highlight-popover")).toBeHidden();
    // Neither key deleted it or made a second one.
    expect(await countHighlightsInDexie(page, FIXTURE)).toBe(1);
  });

  test("a page-turn key selects the new page's first block, both ways", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await page.keyboard.press("b");
    await expect.poll(async () => (await current(page)).count).toBe(1);
    const firstOnPage = () =>
      page.evaluate(() => {
        const first = document.querySelector(".page-fragment [data-block-index]");
        const el = document.querySelector("[data-block-current]");
        return el !== null && first !== null && (first === el || first.contains(el));
      });
    for (const [key, index] of [
      ["ArrowRight", 1],
      ["ArrowLeft", 0],
    ] as const) {
      await page.keyboard.press(key);
      await expect.poll(() => currentPageIdx(page)).toBe(index);
      await expect.poll(firstOnPage).toBe(true);
      await expect
        .poll(async () => {
          const c = await current(page);
          return c.count === 1 && c.focused;
        })
        .toBe(true);
    }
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
