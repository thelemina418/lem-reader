// tests/e2e/mobile/phone-reading.spec.ts
// Issue #165 — the phone/touch regression lane. Runs ONLY under the
// `mobile-chromium` project (a Pixel 7 profile: isMobile + hasTouch; see
// playwright.config.ts), so mobile behaviour — including the cold open in
// #35 — has a lane of its own without multiplying the PR gate's runtime.
//
// The reader's whole phone loop, driven by real touch input rather than
// synthetic DOM events: open an article cold, turn a page by tapping the
// chevron, turn pages by swiping in both directions, then tap the mode
// toggle and read on in scrolling mode with a touch scroll.
//
// Gestures go through Chromium's input pipeline (CDP Input.dispatchTouchEvent),
// so `touch-action` and passive-listener
// behaviour are exercised as a phone would exercise them. The profile is
// Chromium-only, so the CDP session is always available.
import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { openArticle, modeToggle, wipeDatabase } from "../annotations/_fixtures";

const FIXTURE = "essay-long-form";

interface PaginationDev {
  currentPageIdx: number;
  pagesLength: number;
}

async function pagination(page: Page): Promise<PaginationDev> {
  return page.evaluate(() => {
    const dev = (window as unknown as { __lemPagination?: PaginationDev }).__lemPagination;
    if (!dev) throw new Error("phone-reading: no __lemPagination dev hook");
    return { currentPageIdx: dev.currentPageIdx, pagesLength: dev.pagesLength };
  });
}

async function expectPage(page: Page, index: number): Promise<void> {
  await expect.poll(async () => (await pagination(page)).currentPageIdx).toBe(index);
}

interface Point {
  x: number;
  y: number;
}

/** One finger down at `from`, dragged in steps to `to`, then lifted. */
async function drag(session: CDPSession, from: Point, to: Point): Promise<void> {
  const steps = 8;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps },
      ],
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function fragmentBox(page: Page) {
  const box = await page.locator(".page-fragment").boundingBox();
  if (!box) throw new Error("phone-reading: the page fragment has no box");
  return box;
}

/** A single-finger horizontal swipe across the reading surface. */
async function swipe(
  page: Page,
  session: CDPSession,
  direction: "next" | "previous",
): Promise<void> {
  const box = await fragmentBox(page);
  const y = box.y + box.height / 2;
  // Right-to-left is "next" (the natural book convention). 60% of the width
  // clears the 40px swipe threshold on any phone.
  const left = { x: box.x + box.width * 0.2, y };
  const right = { x: box.x + box.width * 0.8, y };
  await (direction === "next" ? drag(session, right, left) : drag(session, left, right));
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test("a phone reader opens an article, turns pages by tap and swipe, then reads on scrolling", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  // The lane is honestly a phone: a touch-first, coarse-pointer, narrow
  // viewport. If the profile ever regresses to desktop, this fails first.
  const device = await page.evaluate(() => ({
    maxTouchPoints: navigator.maxTouchPoints,
    coarse: matchMedia("(pointer: coarse)").matches,
    width: window.innerWidth,
  }));
  expect(device.maxTouchPoints).toBeGreaterThan(0);
  expect(device.coarse).toBe(true);
  expect(device.width).toBeLessThan(640);

  // ── OPEN (cold: the database was wiped, so nothing is cached) ──────────
  await openArticle(page, FIXTURE);
  await expect(modeToggle(page)).toHaveAttribute("aria-label", "Reading mode: paginated");
  const opened = await pagination(page);
  expect(opened.currentPageIdx).toBe(0);
  // A long-form essay on a phone is many pages; the turns below need room.
  expect(opened.pagesLength).toBeGreaterThan(3);

  // ── TAP the next-page chevron ──────────────────────────────────────────
  await page.getByRole("button", { name: "Next page" }).tap();
  await expectPage(page, 1);

  // ── SWIPE forward twice, then back once ────────────────────────────────
  const session = await page.context().newCDPSession(page);
  await swipe(page, session, "next");
  await expectPage(page, 2);
  await swipe(page, session, "next");
  await expectPage(page, 3);
  await swipe(page, session, "previous");
  await expectPage(page, 2);

  // A vertical drag is a pan, never a turn.
  const box = await fragmentBox(page);
  const x = box.x + box.width / 2;
  await drag(session, { x, y: box.y + box.height * 0.7 }, { x, y: box.y + box.height * 0.3 });
  await expectPage(page, 2);

  // ── SWITCH to scrolling by tapping the mode toggle ─────────────────────
  await modeToggle(page).tap();
  await expect(modeToggle(page)).toHaveAttribute("aria-label", "Reading mode: scrolling");
  const scrollingBody = page.locator(
    ".article-body:not(.article-body-measurement):not(.paginated-surface)",
  );
  await expect(scrollingBody).toBeVisible();
  await expect(page.locator(".page-fragment")).toHaveCount(0);

  // ── READ ON by a touch scroll ──────────────────────────────────────────
  // An upward finger drag scrolls the document forward. (CDP's
  // synthesizeScrollGesture does not move this emulated page; a plain touch
  // drag goes through the same native pan path a finger does.)
  const before = await page.evaluate(() => window.scrollY);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("phone-reading: no viewport");
  const middle = viewport.width / 2;
  await drag(
    session,
    { x: middle, y: viewport.height * 0.7 },
    { x: middle, y: viewport.height * 0.35 },
  );
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);

  expect(pageErrors).toEqual([]);
});
