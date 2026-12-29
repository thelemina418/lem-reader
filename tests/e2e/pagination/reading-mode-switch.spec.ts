// tests/e2e/pagination/reading-mode-switch.spec.ts
// Issue #257 — the Reading mode switch (CONTEXT.md): the line the reader is
// reading keeps its height on the screen, moving only as far as the other
// layout forces; a selection in progress carries across with the selection
// toolbar back on it; arriving in pages, on the page holding the end the
// reader was last extending. The swap's own scrolls save no position.
//
// Layout truth (selection, geometry): runs on every engine. Harness: the
// shared observable-readiness helpers (tests/e2e/pagination/_harness.ts)
// and the mode-switch-anchor spec's image stub + database wipe.
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { articleGraphemeIndex, BLOCK_SEPARATOR } from "../../../src/content/normalizeText";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/types";
import { BASE } from "../_base";
import {
  markPaginationEpoch,
  openPaginated,
  readPagination,
  waitForPageSettled,
  waitForRepagination,
} from "./_harness";

const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
const FIXTURE = "essay-long-form";
const LIVE_BODY = ".article-body:not(.article-body-measurement)";
/** Sub-pixel rounding between layouts. */
const SAME_HEIGHT_PX = 2;
/** A short window, so the article runs to enough pages. */
const VIEWPORT = { name: "short", width: 900, height: 560 };

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
  await page.goto(`${BASE}/`);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("lem-reader");
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
});

const toggle = (page: Page) => page.getByRole("button", { name: "Paginated reading", exact: true });

async function toScrolling(page: Page): Promise<void> {
  await page.keyboard.press("m");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(`${LIVE_BODY} [data-block-index]`).first()).toBeVisible();
}

async function toPages(page: Page, press: () => Promise<void> = () => page.keyboard.press("m")) {
  await markPaginationEpoch(page);
  await press();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  return waitForRepagination(page);
}

/** Wait for the window to stop moving (two equal reads a frame apart). */
async function settledScrollY(page: Page): Promise<number> {
  let last = -1;
  await expect
    .poll(async () => {
      const y = await page.evaluate(
        () => new Promise<number>((r) => requestAnimationFrame(() => r(window.scrollY))),
      );
      const same = y === last;
      last = y;
      return same;
    })
    .toBe(true);
  return last;
}

/** A line on screen: its block, the text it starts with, and its top. */
interface LineProbe {
  block: string;
  snippet: string;
  top: number;
}

/** The first line of the visible page: its block, opening text and top. */
async function pageFirstLine(page: Page): Promise<LineProbe> {
  return page.evaluate(() => {
    const el = document.querySelector(".page-fragment [data-block-index]") as HTMLElement;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node && node.data.trim() === "") node = walker.nextNode() as Text | null;
    const start = node!.data.search(/\S/);
    const range = document.createRange();
    range.setStart(node!, start);
    range.setEnd(node!, start + 1);
    return {
      block: el.getAttribute("data-block-index")!,
      snippet: (el.textContent ?? "").trim().slice(0, 24),
      top: range.getClientRects()[0]!.top,
    };
  });
}

/** Viewport top of `snippet`'s first character inside block `block` of the
 * live (non-measurement) reading surface. */
async function topOf(page: Page, block: string, snippet: string, root = LIVE_BODY) {
  return page.evaluate(
    ({ block, snippet, root }) => {
      const el = document.querySelector(`${root} [data-block-index="${block}"]`) as HTMLElement;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
      const text = nodes.map((n) => n.data).join("");
      let at = text.indexOf(snippet);
      if (at < 0) return null;
      for (const node of nodes) {
        if (at < node.data.length) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          return range.getClientRects()[0]!.top;
        }
        at -= node.data.length;
      }
      return null;
    },
    { block, snippet, root },
  );
}

/** Select from `from` to `to` (each a block + snippet + char shift) on the
 * live surface, `to` being the focus end. */
async function selectBetween(
  page: Page,
  root: string,
  from: { block: string; snippet: string; shift: number },
  to: { block: string; snippet: string; shift: number },
) {
  await page.evaluate(
    ({ root, from, to }) => {
      const pointOf = (spec: { block: string; snippet: string; shift: number }) => {
        const el = document.querySelector(
          `${root} [data-block-index="${spec.block}"]`,
        ) as HTMLElement;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
        let at = nodes
          .map((n) => n.data)
          .join("")
          .indexOf(spec.snippet);
        if (at < 0) throw new Error(`snippet not found: ${spec.snippet}`);
        at += spec.shift;
        for (const node of nodes) {
          if (at <= node.data.length) return [node, at] as const;
          at -= node.data.length;
        }
        throw new Error("shift out of range");
      };
      const [a, ao] = pointOf(from);
      const [f, fo] = pointOf(to);
      window.getSelection()!.setBaseAndExtent(a, ao, f, fo);
    },
    { root, from, to },
  );
}

async function selectionState(page: Page) {
  return page.evaluate(() => {
    const s = window.getSelection()!;
    const backwards =
      s.anchorNode !== null &&
      s.focusNode !== null &&
      (s.anchorNode === s.focusNode
        ? s.focusOffset < s.anchorOffset
        : (s.anchorNode.compareDocumentPosition(s.focusNode) & Node.DOCUMENT_POSITION_PRECEDING) !==
          0);
    return { text: s.toString().replace(/\s+/g, " ").trim(), backwards };
  });
}

/** The newest saved location row's offset and savedAt. */
async function latestSavedLocation(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const rows = await new Promise<{ savedAt?: string; graphemeOffset?: number }[]>(
        (resolve, reject) => {
          const req = db.transaction("location", "readonly").objectStore("location").getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        },
      );
      rows.sort((a, b) => (a.savedAt ?? "").localeCompare(b.savedAt ?? ""));
      const last = rows.at(-1);
      return last ? { savedAt: last.savedAt!, offset: last.graphemeOffset! } : null;
    } finally {
      db.close();
    }
  });
}

/** Open the fixture in pages and turn to page 3 (idx 2) — mid-article, so
 * neither layout is clamped at the document's top or bottom. */
async function openOnPage3(page: Page) {
  const dev = await openPaginated(page, FIXTURE, VIEWPORT);
  expect(dev.status).toBe("ok");
  expect(dev.pagesLength).toBeGreaterThanOrEqual(5);
  for (const idx of [1, 2]) {
    await page.getByRole("button", { name: "Next page" }).click();
    await waitForPageSettled(page, idx);
  }
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`pages → scrolling keeps the page's first line at its height; back lands on the same page (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await openOnPage3(page);
    const before = await pageFirstLine(page);

    await toScrolling(page);
    await settledScrollY(page);
    const scrollingTop = await topOf(page, before.block, before.snippet);
    expect(scrollingTop, "the line is on screen in scrolling").not.toBeNull();
    expect(Math.abs(scrollingTop! - before.top)).toBeLessThanOrEqual(SAME_HEIGHT_PX);

    await toPages(page);
    expect((await readPagination(page))?.currentPageIdx).toBe(2);
    const after = await pageFirstLine(page);
    expect(after.block).toBe(before.block);
    expect(after.snippet).toBe(before.snippet);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(SAME_HEIGHT_PX);
  });
}

test("scrolling → pages → scrolling returns to the same scroll position, and pages open on the reader's line", async ({
  page,
}) => {
  await openPaginated(page, FIXTURE, VIEWPORT);
  await toScrolling(page);
  // Mid-article, mid-paragraph: a line partway down a long paragraph.
  await page.evaluate(() => window.scrollTo(0, Math.round(document.body.scrollHeight * 0.4)));
  const startY = await settledScrollY(page);
  // The reader's line: the first line under the sticky chrome.
  const line = await page.evaluate((root) => {
    const first = document.querySelector(`${root} [data-block-index]`) as HTMLElement;
    const readingLine = parseFloat(getComputedStyle(first).scrollMarginTop) || 48;
    for (const el of document.querySelectorAll<HTMLElement>(`${root} [data-block-index]`)) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        for (let i = 0; i < n.data.length; i++) {
          if (/\s/.test(n.data[i]!)) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const rect = range.getClientRects()[0];
          if (rect && rect.top >= readingLine - 2) {
            return { block: el.getAttribute("data-block-index")!, text: n.data.slice(i, i + 10) };
          }
        }
      }
    }
    return null;
  }, LIVE_BODY);
  expect(line).not.toBeNull();

  await toPages(page);
  await expect(
    page.locator(`.page-fragment [data-block-index="${line!.block}"]`),
    "pages open on the page holding the reader's line",
  ).toContainText(line!.text);

  await page.keyboard.press("m");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  expect(await settledScrollY(page)).toBe(startY);
});

test("a selection carries pages → scrolling (direction kept, toolbar back) via the reader-bar toggle", async ({
  page,
}) => {
  await openOnPage3(page);
  const first = await pageFirstLine(page);
  // A backwards selection inside the page's first block.
  await selectBetween(
    page,
    ".page-fragment",
    { block: first.block, snippet: first.snippet, shift: 18 },
    { block: first.block, snippet: first.snippet, shift: 4 },
  );
  await expect(page.locator(".selection-toolbar")).toBeVisible();
  const before = await selectionState(page);
  expect(before.backwards).toBe(true);
  expect(before.text.length).toBeGreaterThan(5);

  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => selectionState(page)).toEqual(before);
  await expect(page.locator(".selection-toolbar")).toBeVisible();

  // …and back again with M: the same text, still on page 3.
  await toPages(page);
  await expect.poll(() => selectionState(page)).toEqual(before);
  await expect(page.locator(".selection-toolbar")).toBeVisible();
  expect((await readPagination(page))?.currentPageIdx).toBe(2);
});

for (const direction of ["forward", "backward"] as const) {
  test(`scrolling → pages with a selection across a page break lands on the focus page (${direction})`, async ({
    page,
  }) => {
    await openOnPage3(page);
    // Page 3's last block's closing text, then page 4's opening text.
    const tail = await page.evaluate(() => {
      const blocks = document.querySelectorAll(".page-fragment [data-block-index]");
      const el = blocks[blocks.length - 1] as HTMLElement;
      const text = (el.textContent ?? "").trimEnd();
      return { block: el.getAttribute("data-block-index")!, snippet: text.slice(-16) };
    });
    await page.getByRole("button", { name: "Next page" }).click();
    await waitForPageSettled(page, 3);
    const head = await pageFirstLine(page);
    // Back to page 3 so the switch leaves pages from there.
    await page.getByRole("button", { name: "Previous page" }).click();
    await waitForPageSettled(page, 2);

    await toScrolling(page);
    const page3End = { block: tail.block, snippet: tail.snippet, shift: 2 };
    const page4Start = { block: head.block, snippet: head.snippet, shift: 8 };
    if (direction === "forward") await selectBetween(page, LIVE_BODY, page3End, page4Start);
    else await selectBetween(page, LIVE_BODY, page4Start, page3End);
    await expect(page.locator(".selection-toolbar")).toBeVisible();

    await toPages(page);
    const focusPage = direction === "forward" ? 3 : 2;
    expect((await readPagination(page))?.currentPageIdx).toBe(focusPage);
    // The part of the selection on the page stays selected.
    const onPage = direction === "forward" ? head.snippet.slice(0, 8) : tail.snippet.slice(2);
    await expect.poll(async () => (await selectionState(page)).text).toContain(onPage.trim());
    await expect(page.locator(".selection-toolbar")).toBeVisible();
  });
}

test("the switch's own scrolls save no reading position", async ({ page }) => {
  await openOnPage3(page);
  // Let the page-3 save land first.
  await expect.poll(() => latestSavedLocation(page), { timeout: 10_000 }).not.toBeNull();
  await page.waitForTimeout(1500);
  const saved = await latestSavedLocation(page);

  await toScrolling(page);
  await settledScrollY(page);
  // Past the scroll save's debounce (1200 ms) with margin.
  await page.waitForTimeout(2000);
  expect(await latestSavedLocation(page)).toEqual(saved);

  // A reader scroll afterwards saves as ever.
  await page.mouse.wheel(0, 400);
  await expect
    .poll(async () => (await latestSavedLocation(page))?.savedAt, { timeout: 10_000 })
    .not.toBe(saved!.savedAt);
});

// Issue #257 follow-up — a list split across pages: the page opens on a
// later item, whose text run starts where the previous item's run ends
// (no separator between them in the substrate). The landing once measured
// the earlier item's line and put it at the page's height — one item early.
test("pages → scrolling on a page that opens inside a split list keeps that item's line at its height", async ({
  page,
}) => {
  const dev = await openPaginated(page, "list-reference", { width: 1280, height: 520 });
  expect(dev.status).toBe("ok");
  // Turn to the first page that opens inside a list slice (engines break
  // pages in different places, so the page number is not fixed).
  const opensInList = () =>
    page.evaluate(() => {
      const first = document.querySelector(".page-fragment [data-block-index]");
      return (
        first !== null &&
        /^(OL|UL)$/.test(first.tagName) &&
        Number(first.getAttribute("data-block-grapheme-start") ?? "0") > 0
      );
    });
  let found = await opensInList();
  for (let idx = 1; !found && idx < dev.pagesLength; idx++) {
    await page.getByRole("button", { name: "Next page" }).click();
    await waitForPageSettled(page, idx);
    found = await opensInList();
  }
  expect(found, "some page opens inside a split list").toBe(true);
  const before = await pageFirstLine(page);

  await toScrolling(page);
  await settledScrollY(page);
  const scrollingTop = await topOf(page, before.block, before.snippet);
  expect(scrollingTop, "the item is on screen in scrolling").not.toBeNull();
  expect(Math.abs(scrollingTop! - before.top)).toBeLessThanOrEqual(SAME_HEIGHT_PX);
});

// Issue #257 follow-up — the scrolling body is never painted at the work's
// start on its way to the reader's line: the landing runs before the first
// paint of the scrolling surface (long works visibly jumped to the top).
test("pages → scrolling never paints the scrolling body away from where it lands", async ({
  page,
}) => {
  await openOnPage3(page);
  await page.evaluate(() => {
    const w = window as unknown as { __swapFrames: { y: number; pages: boolean }[] };
    w.__swapFrames = [];
    const tick = () => {
      w.__swapFrames.push({
        y: window.scrollY,
        pages: document.querySelector(".page-fragment") !== null,
      });
      if (w.__swapFrames.length < 90) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await toScrolling(page);
  const landed = await settledScrollY(page);
  expect(landed, "page 3 lands below the top").toBeGreaterThan(0);
  const frames = await page.evaluate(
    () => (window as unknown as { __swapFrames: { y: number; pages: boolean }[] }).__swapFrames,
  );
  const scrollingFrames = frames.filter((f) => !f.pages);
  expect(scrollingFrames.length).toBeGreaterThan(0);
  // Within a pixel or two: WebKit can settle a fractional landing a pixel
  // off a frame later. A flash to the opening would be hundreds of pixels.
  for (const f of scrollingFrames) expect(Math.abs(f.y - landed)).toBeLessThanOrEqual(2);
});

/** Everything in one store of the app's database. */
async function storedRows<T>(page: Page, store: string): Promise<T[]> {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lem-reader");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const r = db.transaction(name).objectStore(name).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return rows;
  }, store) as Promise<T[]>;
}

/** The saved reading place, once there is one. */
const savedPlace = async (page: Page) =>
  (await storedRows<{ graphemeOffset: number }>(page, "location"))[0]?.graphemeOffset;

/** The offset at which the fixture's paragraph holding `offset` starts. */
function paragraphStart(offset: number): number {
  const article = ArticleSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(`../../../src/fixtures/articles/${FIXTURE}.canonical.json`, import.meta.url),
        "utf8",
      ),
    ),
  ) as CanonicalArticle;
  let start = 0;
  for (const length of articleGraphemeIndex(article).perBlockLengths) {
    const next = start + length + BLOCK_SEPARATOR.length;
    if (offset < next) return start;
    start = next;
  }
  return start;
}

// Issue #310 — a switch made while the pages are still being laid out, so
// before the saved place is shown, used to start from the top: one switch
// opened the article there, a second one saved it as the reader's place.
for (const switches of [1, 2]) {
  test(`the saved place survives ${switches} switch(es) made before the pages appear`, async ({
    page,
  }) => {
    await openOnPage3(page);
    const place = (await readPagination(page))!.anchorOffset!;
    await expect.poll(() => savedPlace(page)).toBe(place);

    // Page layout waits for the fonts: hold them.
    let releaseFonts!: () => void;
    const fontsReleased = new Promise<void>((resolve) => (releaseFonts = resolve));
    await page.route(/\.woff2(\?|$)/, async (route) => {
      await fontsReleased;
      await route.continue();
    });
    await page.reload({ waitUntil: "domcontentloaded" }); // "load" waits for fonts
    await expect(toggle(page)).toBeVisible();
    // The saved place is read from storage as the article opens; a read made
    // after that has finished means it has loaded.
    await savedPlace(page);
    await expect(page.locator(".page-fragment")).toHaveCount(0);

    await toScrolling(page);
    expect(await settledScrollY(page), "lands at the saved place").toBeGreaterThan(0);
    if (switches === 2) {
      await page.keyboard.press("m");
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      releaseFonts();
      await waitForPageSettled(page, 2);
      expect((await readPagination(page))!.anchorOffset).toBe(place);
    }
    releaseFonts();
    await page.waitForTimeout(1_500); // past the save delay (1.2 s)
    // Pages save the page's start; scrolling saves its paragraph's start, if
    // the text moved when the fonts arrived.
    const accepted = switches === 2 ? [place] : [place, paragraphStart(place)];
    expect(accepted).toContain(await savedPlace(page));
  });
}

test("the saved place survives settings that arrive late and choose scrolling", async ({
  page,
}) => {
  await openOnPage3(page);
  await toScrolling(page);
  const landed = await settledScrollY(page);
  expect(landed).toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const rows = await storedRows<{ value?: { readingMode?: string } }>(page, "settings");
      return rows.some((row) => row.value?.readingMode === "scrolling");
    })
    .toBe(true);
  await expect.poll(() => savedPlace(page)).toBeGreaterThan(0);
  // Without the quick local copy, the article starts out in pages until the
  // stored settings are read.
  await page.evaluate(() => localStorage.removeItem("lem-settings-mirror-v1"));
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});
