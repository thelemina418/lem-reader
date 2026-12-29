// tests/e2e/chrome/horizontal-overflow.spec.ts
// Issue #167 — no horizontal overflow past the header at half-screen widths.
//
// The report: in a half-screen window, mostly in paginated mode (Chromium +
// Firefox), the reader could scroll horizontally a little past the right
// edge of the header. Three causes are pinned here, each at the browser's
// layout truth (DOM emulators never own geometry):
//
//   1. PAGINATED BODY SHIFT — the paginated root/body clip overflow, so a
//      wheel cannot scroll them, but a focus move, scrollIntoView or a
//      selection drag still can set a scroll offset that then sticks. After
//      a page turn, a focus move to an off-page link, a selection drag and a
//      scroll→paginated switch, html/body/main stay at scrollLeft 0 with no
//      scrollable overflow.
//   2. HEADER FIT — with every conditional Reader control present (the Read
//      link, current and bold; the correction toggle) the single 48px row
//      fits at every width from 640px up: no overflow, no overlap, every
//      reader control on screen. Where the inline destinations no longer
//      fit, they move behind the Menu disclosure — never a hidden control.
//   3. LONG TOKENS — a long URL, a long inline-code token and an unbroken
//      title word wrap inside the measure in BOTH reading modes.
//
// No blanket `overflow-x: clip` on html/body is allowed to make this pass
// (Honesty constraint): the assertions read scrollWidth, which still
// reports overflow under a clip, and they check that the long-token runs
// stay inside the article's own box.
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema } from "../../../src/content/schema";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";
import { showCorrectionButton } from "../settings";
import { prepareFreshPage, seedRows } from "../portability/_portability";
import {
  markPaginationEpoch,
  readPagination,
  waitForPaginationSettled,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "../pagination/_harness";

const LONG_URL =
  "https://example.org/archive/2026/12/a-very-long-path-segment-that-never-breaks/" +
  "another-segment-with-no-spaces-at-all-in-it/and-one-more-for-good-measure" +
  "?utm_source=newsletter&utm_medium=email&utm_campaign=winter-reading-list-2026";
const LONG_CODE =
  "configuration.reader.pagination.measurement.overflowGuard.settleWindowMilliseconds";
const LONG_WORD = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(2);
const FAR_URL = "https://example.org/far-away-reference";

const sentence =
  "The morning inventory listed rope, lantern oil, and one borrowed chronometer whose owner everyone had politely forgotten about until the ferry arrived. ";
const filler = (n: number) => ({
  kind: "paragraph",
  content: [{ text: `${n}. ${sentence.repeat(4)}`, marks: [] }],
});

const ARTICLE = ArticleSchema.parse({
  id: "overflow-probe",
  revision: 1,
  lang: "en",
  provenance: {
    title: `On ${LONG_WORD} and other long words`,
    retrievedAt: "2026-12-01T00:00:00.000Z",
    originalHtmlHash: `sha256:${"7".repeat(64)}`,
  },
  blocks: [
    {
      kind: "paragraph",
      content: [
        { text: "The archive lives at ", marks: [] },
        { text: LONG_URL, marks: [{ type: "link", href: LONG_URL }] },
        { text: " and nowhere else.", marks: [] },
      ],
    },
    {
      kind: "paragraph",
      content: [
        { text: "Set ", marks: [] },
        { text: LONG_CODE, marks: [{ type: "code" }] },
        { text: " before measuring. A bare token follows: ", marks: [] },
        { text: LONG_URL, marks: [] },
      ],
    },
    ...Array.from({ length: 14 }, (_, i) => filler(i + 1)),
    {
      kind: "paragraph",
      content: [
        { text: "The last reference is ", marks: [] },
        { text: "far away", marks: [{ type: "link", href: FAR_URL }] },
        { text: ".", marks: [] },
      ],
    },
  ],
});

/** Seed the probe article and a small saved location on it, so the shell's
 * Read destination is live AND current (the widest nav cell: aria-current
 * sets it bold). Offset 5 keeps the open on page 1. */
async function openProbe(page: Page, width: number): Promise<void> {
  await prepareFreshPage(page);
  await seedRows(page, {
    articles: [ARTICLE],
    locations: [
      {
        schemaVersion: 1,
        articleId: ARTICLE.id,
        revision: 1,
        graphemeOffset: 5,
        savedAt: "2026-12-02T00:00:00.000Z",
      },
    ],
  });
  await page.setViewportSize({ width, height: 720 });
  await gotoThenReload(page, `${BASE}/#/article/${ARTICLE.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

/** Scroll offsets + scrollable overflow of every box that could shift the
 * page sideways. scrollWidth reports overflow even under overflow: hidden,
 * so a clip cannot satisfy these. */
function sidewaysState(page: Page) {
  return page.evaluate(() => {
    const boxes: Record<string, Element | null> = {
      html: document.documentElement,
      body: document.body,
      main: document.querySelector("main#main"),
    };
    const out: Record<string, { scrollLeft: number; overflow: number } | undefined> = {};
    for (const [name, el] of Object.entries(boxes)) {
      if (!el) continue;
      out[name] = {
        scrollLeft: el.scrollLeft,
        overflow: el.scrollWidth - el.clientWidth,
      };
    }
    return { boxes: out, windowScrollX: window.scrollX };
  });
}

async function expectNoSideways(page: Page, label: string): Promise<void> {
  const s = await sidewaysState(page);
  expect(s.windowScrollX, `${label}: window.scrollX`).toBe(0);
  for (const name of ["html", "body", "main"] as const) {
    const box = s.boxes[name];
    expect(box, `${label}: ${name} present`).toBeDefined();
    expect(box!.scrollLeft, `${label}: ${name}.scrollLeft`).toBe(0);
    expect(box!.overflow, `${label}: ${name} scrollWidth − clientWidth`).toBeLessThanOrEqual(0);
  }
}

/** Every rendered text line of the article stays inside the article's own
 * box — the long-token check that a page-level clip cannot fake. */
async function expectArticleTextInsideMeasure(page: Page, label: string): Promise<void> {
  const spill = await page.evaluate(() => {
    const article = document.querySelector<HTMLElement>("article.article-body");
    if (!article) return null;
    const box = article.getBoundingClientRect();
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let worst = 0;
    let culprit = "";
    let node: Node | null;
    while ((node = walker.nextNode()) !== null) {
      // Code blocks scroll inside their own box by design; inline runs don't.
      // Viewport-anchored chrome (the fixed Back-to-library) is not article
      // text, so the article's box is not its frame. Visually hidden text
      // (the paginated article header — issue #212 — clipped to a 1px box
      // like .visually-hidden) paints nothing, so it cannot spill.
      const parent = node.parentElement;
      if (!parent || parent.closest("pre, .visually-hidden")) continue;
      let skip = false;
      for (let el: Element | null = parent; el && el !== article; el = el.parentElement) {
        const cs = getComputedStyle(el);
        if (cs.position === "fixed") skip = true;
        if (cs.clip === "rect(0px, 0px, 0px, 0px)" && el.getBoundingClientRect().width <= 1) {
          skip = true;
        }
      }
      if (skip) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width === 0) continue;
        const over = Math.max(rect.right - box.right, box.left - rect.left);
        if (over > worst) {
          worst = over;
          culprit = `<${parent?.tagName.toLowerCase()} class="${parent?.className}"> ${(node.textContent ?? "").slice(0, 60)}`;
        }
      }
    }
    return { worst, culprit };
  });
  expect(spill, `${label}: article mounted`).not.toBeNull();
  expect(
    spill!.worst,
    `${label}: text spill past the article box (px) — ${spill!.culprit}`,
  ).toBeLessThanOrEqual(1);
}

/** The Reader's controls — all six are present on an article. */
const READER_CONTROLS = [
  ".toc-trigger",
  ".details-trigger",
  ".annotations-trigger",
  ".correction-toggle",
  ".mode-toggle:not(.correction-toggle)",
] as const;

function headerGeometry(page: Page) {
  return page.evaluate((controls) => {
    // Issue #212 — the Reader's controls live in the reader bar: its start
    // group (back, title, pencil) against its tools. The shell nav stays in
    // the app header and must not overflow there either.
    const header = document.querySelector<HTMLElement>(".reader-bar")!;
    const start = document.querySelector<HTMLElement>(".reader-bar-start")!;
    const group = document.querySelector<HTMLElement>(".reader-bar-tools")!;
    const nav = document.querySelector<HTMLElement>(".shell-nav")!;
    const vw = document.documentElement.clientWidth;
    const missing: string[] = [];
    const offscreen: string[] = [];
    for (const sel of controls) {
      const el = document.querySelector<HTMLElement>(`.reader-bar ${sel}`);
      if (!el) {
        missing.push(sel);
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.left < 0 || r.right > vw + 0.5) offscreen.push(sel);
    }
    // Settings keeps its one seat in the app header on the Reader too.
    const gear = document.querySelector<HTMLElement>(".app-header .gear-button");
    if (!gear) missing.push("header .gear-button");
    else {
      const r = gear.getBoundingClientRect();
      if (r.width === 0 || r.left < 0 || r.right > vw + 0.5) offscreen.push("header .gear-button");
    }
    return {
      vw,
      headerOverflow: header.scrollWidth - header.clientWidth,
      wraps: header.scrollHeight > header.clientHeight + 1,
      startOverflow: start.scrollWidth - start.clientWidth,
      navOverflow: nav.scrollWidth - nav.clientWidth,
      startRight: start.getBoundingClientRect().right,
      controlsLeft: group.getBoundingClientRect().left,
      controlsRight: group.getBoundingClientRect().right,
      missing,
      offscreen,
    };
  }, READER_CONTROLS);
}

test.describe("issue #167 — no horizontal overflow at half-screen widths", () => {
  for (const width of [640, 700, 800, 960] as const) {
    test(`paginated at ${width}px: page turn, off-page focus, selection drag and mode switch never shift the page sideways`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await openProbe(page, width);
      await waitForPaginationSettled(page);
      await expectNoSideways(page, "open");
      await expectArticleTextInsideMeasure(page, "paginated open");

      // (a) Focus moves into the article's links by sequential navigation,
      //     and every link is scrolled into view at the inline end — the
      //     scrollIntoView path that could set a clipped root's scrollLeft.
      const pageLinks = page.locator(".page-fragment a[href]");
      await expect(pageLinks.first()).toBeAttached();
      await pageLinks.first().focus();
      await page.keyboard.press("Tab");
      await pageLinks.evaluateAll((els) => {
        for (const el of els) el.scrollIntoView({ block: "end", inline: "end" });
      });
      await expectNoSideways(page, "after focus + scrollIntoView on page-1 links");

      // (b) Page turns, all the way to the last page. Paginated mode keeps
      //     one fragment in the DOM, so a link on another page cannot take
      //     focus until its page is current: "off-page" focus is a turn to
      //     the far link's page, then focus + scrollIntoView on it.
      await page.locator("main#main").click({ position: { x: 5, y: 5 } });
      const farLink = page.locator(`.page-fragment a[href="${FAR_URL}"]`);
      for (let turns = 0; (await farLink.count()) === 0; turns++) {
        expect(turns, "the far link's page is reachable by turning").toBeLessThan(40);
        const before = (await readPagination(page))!;
        await page.keyboard.press("ArrowRight");
        await waitForTurnAcknowledged(page, before, "next");
        await expectNoSideways(page, `after page turn ${turns + 1}`);
      }
      await farLink.focus();
      await farLink.evaluate((el) => el.scrollIntoView({ block: "end", inline: "end" }));
      await expectNoSideways(page, "after focus to the far link");

      // (c) Selection drag from body text past the inline end of the window.
      const para = page.locator(".page-fragment p").first();
      const box = (await para.boundingBox())!;
      await page.mouse.move(box.x + 4, box.y + 4);
      await page.mouse.down();
      await page.mouse.move(width - 1, box.y + 40, { steps: 8 });
      await page.mouse.move(width - 1, 700, { steps: 8 });
      await page.mouse.up();
      await expectNoSideways(page, "after selection drag");

      // (d) Scroll → paginated mode switch.
      const toggle = page.getByRole("button", { name: "Paginated reading" });
      await markPaginationEpoch(page);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await page.mouse.wheel(0, 600);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await waitForRepagination(page);
      await expectNoSideways(page, "after scroll→paginated switch");
    });
  }

  for (const width of [640, 700, 800, 960] as const) {
    test(`scrolling at ${width}px: long URLs, code and title words wrap inside the measure`, async ({
      page,
    }) => {
      await openProbe(page, width);
      const toggle = page.getByRole("button", { name: "Paginated reading" });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("main#main.paginated-main")).toHaveCount(0);
      await expectArticleTextInsideMeasure(page, `scrolling ${width}px`);
      const s = await sidewaysState(page);
      expect(s.windowScrollX).toBe(0);
      expect(s.boxes["html"]!.overflow, "document scrollWidth − clientWidth").toBeLessThanOrEqual(
        0,
      );
      expect(s.boxes["body"]!.overflow, "body scrollWidth − clientWidth").toBeLessThanOrEqual(0);
    });
  }

  test("reader bar: with every conditional Reader control present the row fits from 640px to 960px", async ({
    page,
  }) => {
    await openProbe(page, 960);
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link", {
        name: "Continue reading",
      }),
    ).toHaveAttribute("aria-current", "page");
    // The correction toggle is opt-in; the fullest row includes it.
    await showCorrectionButton(page);

    for (const width of [640, 700, 760, 800, 820, 860, 900, 960] as const) {
      await page.setViewportSize({ width, height: 720 });
      const g = await headerGeometry(page);
      const at = `at ${width}px`;
      expect(g.missing, `${at}: reader controls rendered`).toEqual([]);
      expect(g.offscreen, `${at}: reader controls on screen`).toEqual([]);
      expect(g.wraps, `${at}: one row`).toBe(false);
      expect(g.headerOverflow, `${at}: header overflow`).toBeLessThanOrEqual(0);
      expect(g.startOverflow, `${at}: back + title + pencil overflow`).toBeLessThanOrEqual(0);
      expect(g.navOverflow, `${at}: nav overflow`).toBeLessThanOrEqual(0);
      expect(g.startRight, `${at}: groups never overlap`).toBeLessThanOrEqual(g.controlsLeft + 0.5);
      expect(g.controlsRight, `${at}: controls inside the window`).toBeLessThanOrEqual(g.vw + 0.5);
    }
  });

  // Between 640 and 799px the wordmark is visible AND the destinations sit
  // behind the Menu (the ≤639px clip and the <800px fold are separate
  // thresholds): the open panel drops under the band, inside the window,
  // with every destination reachable, and the band never changes.
  for (const width of [640, 720, 799] as const) {
    test(`header at ${width}px: the Menu opens a whole panel under the band beside the visible wordmark`, async ({
      page,
    }) => {
      await openProbe(page, width);
      const nav = page.getByRole("navigation", { name: "Primary" });
      const menu = nav.getByRole("button", { name: "Menu" });
      await expect(page.locator(".app-header .app-logo")).toBeVisible();
      await expect(menu).toBeVisible();
      await expect(nav.getByRole("link", { name: "Library" })).toBeHidden();
      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      for (const name of ["Library", "Feed", "Notebook", "Continue reading"]) {
        await expect(nav.getByRole("link", { name })).toBeVisible();
      }
      const geom = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>(".app-header")!.getBoundingClientRect();
        const list = document
          .querySelector<HTMLElement>(".shell-nav-list")!
          .getBoundingClientRect();
        return {
          headerHeight: header.height,
          headerBottom: header.bottom,
          listTop: list.top,
          listLeft: list.left,
          listRight: list.right,
          vw: document.documentElement.clientWidth,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(geom.headerHeight, "the band stays 48px with the Menu open").toBe(48);
      expect(geom.listTop, "the panel drops under the band").toBeGreaterThanOrEqual(
        geom.headerBottom - 0.5,
      );
      expect(geom.listLeft).toBeGreaterThanOrEqual(0);
      expect(geom.listRight, "the panel fits the window").toBeLessThanOrEqual(geom.vw + 0.5);
      expect(geom.docOverflow, "no page overflow with the Menu open").toBeLessThanOrEqual(0);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeFocused();
    });
  }
});
