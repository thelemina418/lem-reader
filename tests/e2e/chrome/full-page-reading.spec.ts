// tests/e2e/chrome/full-page-reading.spec.ts
// Issue #195 — Full-page reading (CONTEXT.md): the header leaves, the page
// fills the screen (browser fullscreen where the API allows), and the
// reader keeps their place. Layout truth is Playwright's.
//
//   1. Both reading modes: entering and leaving keep the passage anchor
//      (paged: the canonical anchorOffset; scrolling: the passage at the
//      reading line).
//   2. Escape ladder: with an annotation panel open, Escape closes the
//      panel first; the next Escape leaves full-page reading.
//   3. The ✕ is reachable by Tab, and shows while it holds focus.
//   4. The transport bar stays while read-aloud speaks.
//   5. Leaving browser fullscreen by the browser's own route restores the
//      header; where the Fullscreen API is missing or refuses, the mode
//      only hides the header.
//
// Headless engines may grant or refuse requestFullscreen; the fullscreen
// legs install a deterministic Fullscreen API stand-in (installFullscreen)
// so both outcomes are covered on every engine.
import { test, expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { installFakeSpeech } from "../readaloud/_speech";
import { clearAllRows, playAndAwaitProbe, READALOUD_ARTICLE_HREF } from "../readaloud/_harness";
import {
  markPaginationEpoch,
  openPaginated,
  readPagination,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "../pagination/_harness";
import {
  findFirstBlockWithText,
  highlightControls,
  noteTextarea,
  pressTab,
  selectRangeInBlock,
  switchMode,
  waitForReadingSurface,
} from "../annotations/_fixtures";
import { focusWalkStart } from "../_keyboard";
import { LIBRARY_HEADING } from "../_library";

const FIXTURE = "essay-long-form";
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

type FullscreenStub = "grant" | "refuse" | "unavailable";

/** A deterministic Fullscreen API: "grant" enters (fullscreenElement +
 * fullscreenchange, as a browser does), "refuse" rejects the request, and
 * "unavailable" reports fullscreenEnabled false (iPhone Safari). Call
 * before the first navigation. window.__browserExitFullscreen() leaves the
 * way the browser's own Esc / UI does — not through the page's call. */
async function installFullscreen(page: Page, mode: FullscreenStub): Promise<void> {
  await page.addInitScript((stub) => {
    let element: Element | null = null;
    const change = () => document.dispatchEvent(new Event("fullscreenchange"));
    Object.defineProperty(Document.prototype, "fullscreenEnabled", {
      configurable: true,
      get: () => stub !== "unavailable",
    });
    Object.defineProperty(Document.prototype, "fullscreenElement", {
      configurable: true,
      get: () => element,
    });
    Element.prototype.requestFullscreen = function (this: Element) {
      if (stub !== "grant") return Promise.reject(new TypeError("refused"));
      element = this;
      return new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          change();
          resolve();
        }),
      );
    };
    Document.prototype.exitFullscreen = function () {
      if (!element) return Promise.reject(new TypeError("not fullscreen"));
      element = null;
      return new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          change();
          resolve();
        }),
      );
    };
    (window as unknown as { __browserExitFullscreen: () => void }).__browserExitFullscreen = () => {
      if (!element) return;
      element = null;
      change();
    };
  }, mode);
}

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
});

async function wipe(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("lem-reader");
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
    try {
      localStorage.removeItem("lem-settings-mirror-v1");
    } catch {
      // No storage: nothing mirrored either.
    }
  });
}

const header = (page: Page) => page.locator(".app-header");
const readerBar = (page: Page) => page.locator(".reader-bar");
const exitButton = (page: Page) => page.getByRole("button", { name: "Exit full page" });
const fullPageOn = (page: Page) =>
  page.evaluate(() => document.documentElement.hasAttribute("data-full-page"));

/** Turn a few pages so the anchor is mid-work. */
async function readOn(page: Page, turns: number): Promise<void> {
  for (let i = 0; i < turns; i++) {
    const before = (await readPagination(page))!;
    await page.keyboard.press("ArrowRight");
    await waitForTurnAcknowledged(page, before, "next");
  }
}

/** The passage at the scrolling reading line (app.css --reading-line):
 * --ribbon-top + 8px below the reader bar's bottom edge. In full-page
 * reading the bar floats over the page and leaves the budgets, so the line
 * is measured from the viewport's top edge. */
function readingLineBlock(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const fullPage = document.documentElement.hasAttribute("data-full-page");
    const band = fullPage ? null : document.querySelector(".reader-bar");
    const ribbonTop = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--ribbon-top"),
    );
    const line = (band ? band.getBoundingClientRect().bottom : 0) + ribbonTop + 8;
    const blocks = document.querySelectorAll<HTMLElement>(
      ".article-body:not(.article-body-measurement) [data-block-index]",
    );
    // The innermost block wins (containers carry an index too).
    let hit: number | null = null;
    for (const el of blocks) {
      const r = el.getBoundingClientRect();
      if (r.top <= line && r.bottom > line) hit = Number(el.dataset.blockIndex);
    }
    return hit;
  });
}

test.describe("Full-page reading (issue #195)", () => {
  test.setTimeout(60_000);

  test("paged: the header leaves, the page grows, and the anchor holds both ways", async ({
    page,
  }) => {
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await readOn(page, 2);
    const start = (await readPagination(page))!;
    expect(start.anchorOffset).toBeGreaterThan(0);
    const surface = page.locator(".article-body.paginated-surface");
    const before = (await surface.boundingBox())!.height;

    // Enter from the reader bar's tools.
    await markPaginationEpoch(page);
    await page.getByRole("button", { name: "Full page" }).click();
    await expect(header(page)).toBeHidden();
    const entered = await waitForRepagination(page);
    expect(await fullPageOn(page)).toBe(true);
    expect(entered.anchorOffset).toBe(start.anchorOffset);
    // The header's 48px and the reader bar's 48px (issue #212) went to the
    // page; the ribbon keeps the top edge. (Engines that grant real
    // fullscreen headless also change the viewport — Firefox does — so the
    // viewport's own change counts too.)
    const grown = (await page.evaluate(() => window.innerHeight)) - 800;
    expect((await surface.boundingBox())!.height).toBeCloseTo(before + 96 + grown, 0);
    expect((await page.locator(".progress-hairline-viewport").boundingBox())!.y).toBe(0);
    // The reader bar and its tools rest hidden (they float over the page
    // and show only on reveal).
    await expect(readerBar(page)).toHaveCSS("opacity", "0");
    await expect(readerBar(page)).toHaveCSS("pointer-events", "none");

    // F leaves; the header and the passage return.
    await markPaginationEpoch(page);
    await page.keyboard.press("f");
    await expect(header(page)).toBeVisible();
    const left = await waitForRepagination(page);
    expect(left.anchorOffset).toBe(start.anchorOffset);
    expect((await surface.boundingBox())!.height).toBeCloseTo(before, 0);
    expect(await fullPageOn(page)).toBe(false);
  });

  test("paged: the reader bar, chevrons and page indicator rest hidden; pointer movement reveals them together", async ({
    page,
  }) => {
    await installFullscreen(page, "refuse");
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await readOn(page, 1);
    const chevron = page.getByRole("button", { name: "Previous page" });
    const indicator = page.locator(".page-indicator");
    const bar = readerBar(page);
    const backLink = bar.locator(".back-to-library");
    await expect(chevron).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("opacity", "1");

    await markPaginationEpoch(page);
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    await waitForRepagination(page);
    // At rest: the reader bar is transparent and takes no pointer events
    // while the article h1 stays the page's heading for assistive tech; the
    // chevrons and indicator are transparent too.
    await expect(bar).toHaveCSS("opacity", "0");
    await expect(bar).toHaveCSS("pointer-events", "none");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(chevron).toHaveCSS("opacity", "0");
    await expect(chevron).toHaveCSS("pointer-events", "none");
    await expect(page.getByRole("button", { name: "Previous page" })).toHaveCSS("opacity", "0");
    await expect(indicator).toHaveCSS("opacity", "0");
    await expect(exitButton(page)).toHaveCSS("opacity", "0");
    // Keyboard page turns still work while they are hidden.
    const before = (await readPagination(page))!;
    await page.keyboard.press("ArrowRight");
    await waitForTurnAcknowledged(page, before, "next");

    // Pointer movement reveals the reader bar, the ✕, the chevrons and the
    // indicator together; revealing never repaginates.
    const seq = (await readPagination(page))!.publicationSeq;
    await page.mouse.move(600, 400);
    await page.mouse.move(620, 410);
    await expect(chevron).toHaveCSS("opacity", "1");
    await expect(chevron).toHaveCSS("pointer-events", "auto");
    await expect(indicator).toHaveCSS("opacity", "1");
    await expect(exitButton(page)).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(backLink).toHaveCSS("pointer-events", "auto");
    // The ✕ takes the Full page button's seat in the bar.
    await expect(bar.getByRole("button", { name: "Full page", exact: true })).toBeHidden();
    expect((await readPagination(page))!.publicationSeq).toBe(seq);
    // ~2s idle: they fade again.
    await expect(chevron).toHaveCSS("opacity", "0", { timeout: 5_000 });
    await expect(indicator).toHaveCSS("opacity", "0");
    await expect(bar).toHaveCSS("opacity", "0");
    // Keyboard focus on a chevron keeps them all shown.
    await page.evaluate(() =>
      document.querySelector<HTMLElement>(".page-turn-previous")!.focus({ preventScroll: true }),
    );
    await expect(chevron).toHaveCSS("opacity", "1");
    await expect(indicator).toHaveCSS("opacity", "1");
    await expect(exitButton(page)).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("opacity", "1");
    // Keyboard focus inside the bar keeps everything shown too.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(bar).toHaveCSS("opacity", "0", { timeout: 5_000 });
    await backLink.focus();
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(chevron).toHaveCSS("opacity", "1");

    // Leaving restores the bar in flow.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("f");
    await expect(header(page)).toBeVisible();
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("position", "sticky");
    await expect(backLink).toBeVisible();
    await expect(chevron).toHaveCSS("opacity", "1");
  });

  test("paged: selecting the top line never brings the chrome over it (issue #322)", async ({
    page,
  }) => {
    await installFullscreen(page, "refuse");
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await readOn(page, 1);
    await markPaginationEpoch(page);
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    await waitForRepagination(page);
    const revealed = () =>
      page.evaluate(() => document.documentElement.hasAttribute("data-full-page-revealed"));

    // The page's top line of text, and whether the floating bar's band
    // covers it (the reported case: at rest the bar takes no pointer
    // events, so hit-testing finds the text beneath it).
    const line = await page.evaluate(() => {
      const body = document.querySelector(".article-body:not(.article-body-measurement)")!;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let best: DOMRect | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent || node.textContent.trim().length < 20) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (r.width < 160 || r.top < 0 || r.bottom > window.innerHeight) continue;
          if (r.left < 0 || r.right > window.innerWidth) continue;
          const hit = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
          if (!hit || !node.parentElement || !node.parentElement.contains(hit)) continue;
          if (!best || r.top < best.top) best = r;
        }
      }
      const bar = document.querySelector(".reader-bar")!.getBoundingClientRect();
      const r = best!;
      const y = r.top + r.height / 2;
      return { x1: r.left + 4, x2: r.left + 150, y, underBar: y >= bar.top && y <= bar.bottom };
    });
    expect(line.underBar).toBe(true);

    // Moving over the text reveals the chrome, over the top line.
    await page.mouse.move(line.x1 + 20, line.y + 4);
    await page.mouse.move(line.x1, line.y);
    await expect.poll(revealed).toBe(true);
    await expect(readerBar(page)).toHaveCSS("opacity", "1");

    // A press there reaches the text through the bar's empty band and hides
    // the chrome; dragging along the line keeps it hidden.
    await page.mouse.down();
    // At once, not by the ~2s idle fade (a poll would wait that out).
    expect(await revealed()).toBe(false);
    await page.mouse.move(line.x1 + 60, line.y, { steps: 4 });
    await page.mouse.move(line.x2, line.y, { steps: 4 });
    expect(await revealed()).toBe(false);
    await page.mouse.up();

    // The drag chose text on the top line, and the selection toolbar shows
    // with no chrome over it.
    const chosen = await page.evaluate(() => {
      const sel = document.getSelection()!;
      return {
        text: sel.toString(),
        inText:
          sel.anchorNode?.parentElement?.closest(".article-body:not(.article-body-measurement)") !=
          null,
      };
    });
    expect(chosen.text.trim().length).toBeGreaterThan(5);
    expect(chosen.inText).toBe(true);
    await expect(page.locator(".selection-toolbar")).toBeVisible();
    await page.waitForTimeout(100);
    expect(await revealed()).toBe(false);
    await expect(readerBar(page)).toHaveCSS("opacity", "0");

    // While the passage is chosen, pointer movement reveals nothing.
    await page.mouse.move(640, 500);
    await page.mouse.move(660, 520);
    await page.waitForTimeout(100);
    expect(await revealed()).toBe(false);

    // Escape lets the selection go; movement reveals again, and a tap in
    // the text (a press that chooses nothing) reveals on release.
    await page.keyboard.press("Escape");
    await expect(page.locator(".selection-toolbar")).toHaveCount(0);
    expect(await fullPageOn(page)).toBe(true);
    await page.mouse.move(640, 500);
    await page.mouse.move(650, 505);
    await expect.poll(revealed).toBe(true);
    await expect(page.getByRole("button", { name: "Previous page" })).toHaveCSS("opacity", "0", {
      timeout: 5_000,
    });
    await page.mouse.click(line.x1 + 30, line.y + 200);
    await expect.poll(revealed).toBe(true);
  });

  test("scrolling: entering and leaving keep the passage at the reading line", async ({ page }) => {
    await wipe(page);
    await page.setViewportSize({ width: 1024, height: 600 });
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await switchMode(page);
    await waitForReadingSurface(page);
    // Bring a tall mid-article block to the reading line.
    const target = await page.evaluate(() => {
      const blocks = [
        ...document.querySelectorAll<HTMLElement>(
          ".article-body:not(.article-body-measurement) [data-block-index]",
        ),
      ];
      // A tall leaf block past the opening that the page can scroll to the
      // reading line, with room to spare for the header's 48px.
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight - 64;
      const el = blocks.slice(2).find((b) => {
        const r = b.getBoundingClientRect();
        return (
          r.height > 120 &&
          !b.querySelector("[data-block-index]") &&
          window.scrollY + r.top - 18 <= maxScroll
        );
      })!;
      // Its top 18px from the viewport's (30px under the header's edge), so
      // it spans the reading line with and without the header.
      window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 18);
      return Number(el.dataset.blockIndex);
    });
    await expect.poll(() => readingLineBlock(page)).toBe(target);
    // Let the scroll listener record the reading position.
    await page.waitForTimeout(300);

    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    await expect.poll(() => readingLineBlock(page)).toBe(target);
    await page.waitForTimeout(300);
    await expect.poll(() => readingLineBlock(page)).toBe(target);

    // The ✕ appears on pointer movement, and leaves.
    await page.mouse.move(400, 400);
    await page.mouse.move(420, 410);
    await expect(exitButton(page)).toHaveCSS("opacity", "1");
    await exitButton(page).click();
    await expect(header(page)).toBeVisible();
    await expect.poll(() => readingLineBlock(page)).toBe(target);
    await page.waitForTimeout(300);
    await expect.poll(() => readingLineBlock(page)).toBe(target);
  });

  test("the ✕ is reachable by Tab and shows while focused; it fades when idle", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    const exit = exitButton(page);
    await expect(exit).toHaveCSS("opacity", "0");
    // The ✕ is the first stop after the skip link (the band is gone).
    await focusWalkStart(page, page.getByRole("link", { name: "Skip to article" }));
    await pressTab(page);
    await expect(exit).toBeFocused();
    await expect(exit).toHaveCSS("opacity", "1");
    // Reduced motion: no transition on the fade.
    expect(await exit.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s/);
    // Enter on the ✕ leaves; focus returns to the band's Full page button.
    await page.keyboard.press("Enter");
    await expect(header(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Full page" })).toBeFocused();
  });

  test("Escape ladder: an open annotation panel closes first, then the mode ends", async ({
    page,
  }) => {
    // Real browser fullscreen keeps the first Escape for itself (Firefox
    // headless grants it): that exit is the fullscreenchange leg below.
    // The ladder is the page's own ordering, so fullscreen stays out here.
    await installFullscreen(page, "refuse");
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await markPaginationEpoch(page);
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    await waitForRepagination(page);
    const block = await findFirstBlockWithText(page, 24);
    await selectRangeInBlock(page, block, 0, 18);
    await page.keyboard.press("n");
    await expect(noteTextarea(page)).toBeFocused();
    await expect(highlightControls(page)).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(highlightControls(page)).toBeHidden();
    // Still full page: the panel took that Escape.
    await page.waitForTimeout(100);
    expect(await fullPageOn(page)).toBe(true);
    await expect(header(page)).toBeHidden();

    await page.keyboard.press("Escape");
    await expect(header(page)).toBeVisible();
    expect(await fullPageOn(page)).toBe(false);
  });

  test("the transport bar stays while read-aloud speaks", async ({ page }) => {
    await installFakeSpeech(page, "word");
    await page.goto(`${BASE}/`);
    await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible({
      timeout: 10_000,
    });
    await clearAllRows(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${BASE}/${READALOUD_ARTICLE_HREF}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await playAndAwaitProbe(page);
    const bar = page.locator(".readaloud-bar");
    await expect(bar).toBeVisible();
    await page.locator("body").focus();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(800);
  });
});

test.describe("Full-page reading and browser fullscreen (issue #195)", () => {
  test.setTimeout(60_000);

  test("granted: leaving fullscreen by the browser's route restores the header", async ({
    page,
  }) => {
    await installFullscreen(page, "grant");
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await page.getByRole("button", { name: "Full page" }).click();
    await expect(header(page)).toBeHidden();
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    // The browser's own Esc / UI — the page never sees a keydown.
    await page.evaluate(() =>
      (window as unknown as { __browserExitFullscreen: () => void }).__browserExitFullscreen(),
    );
    await expect(header(page)).toBeVisible();
    expect(await fullPageOn(page)).toBe(false);

    // Entering again and leaving by F exits fullscreen too.
    await page.keyboard.press("f");
    await expect(header(page)).toBeHidden();
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await page.keyboard.press("f");
    await expect(header(page)).toBeVisible();
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  });

  for (const mode of ["refuse", "unavailable"] as const) {
    test(`${mode}: the mode still starts and only hides the header`, async ({ page }) => {
      await installFullscreen(page, mode);
      await wipe(page);
      await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
      await page.keyboard.press("f");
      await expect(header(page)).toBeHidden();
      expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
      // Escape leaves (nothing else holds the key).
      await page.keyboard.press("Escape");
      await expect(header(page)).toBeVisible();
    });
  }

  test("the real Fullscreen API: entering never fails, granted or refused", async ({ page }) => {
    await wipe(page);
    await openPaginated(page, FIXTURE, { width: 1280, height: 800 });
    await page.getByRole("button", { name: "Full page" }).click();
    await expect(header(page)).toBeHidden();
    await page.getByRole("button", { name: "Exit full page" }).focus();
    await page.keyboard.press("Enter");
    await expect(header(page)).toBeVisible();
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  });
});
