// tests/e2e/progress.spec.ts
// READ-05 + A11Y-08 e2e coverage (02-03 Task 3). Proves in a REAL browser
// (Chromium / Firefox / WebKit — playwright.config.ts) that the
// ProgressHairline:
//   1. Is present, aria-hidden, and full-width under the header.
//   2. The fill's transform scaleX(...) is 0 (or near 0) at the top and
//      increases toward 1 after scrolling to the bottom.
//   3. Smooth updates are disabled when reduced motion is requested.
//
// Uses real IndexedDB via Dexie — wiped at the start of each test so the
// first-run state is deterministic. Reuses BASE + image-stub conventions.
import { test, expect } from "@playwright/test";
import { BASE } from "./_base";

const FIXTURE = "essay-long-form";
const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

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

test.describe("READ-05 progress hairline", () => {
  // 15-04 honest-gate run: under full-suite parallel load a webkit context's
  // beforeEach page.goto exceeded the default 30s test budget (first module
  // fetch from the single Vite dev server, starved by sibling workers) —
  // the 09-07 section-announce precedent. Assertions unchanged; the budget
  // doubles so load contention cannot flake the spec.
  test.setTimeout(60_000);

  test("the .progress-hairline element exists, is aria-hidden, and has an inner fill", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const hairline = page.locator(".progress-hairline");
    await expect(hairline).toHaveCount(1);
    await expect(hairline).toHaveAttribute("aria-hidden", "true");

    const fill = page.locator(".progress-hairline-fill");
    await expect(fill).toHaveCount(1);
  });

  for (const width of [320, 1280]) {
    for (const mode of ["paginated", "scrolling"] as const) {
      test(`the full progress track sits below the 48px header at ${width}px in ${mode} mode`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${BASE}/#/article/${FIXTURE}`);
        await expect(page.locator(".page-viewport")).toBeVisible();
        if (mode === "scrolling") {
          await page.getByRole("button", { name: "Paginated reading", exact: true }).click();
          await expect(page.locator(".page-viewport")).toHaveCount(0);
        }
        await page.evaluate(() => document.fonts.ready);

        const header = await page.locator(".app-header").boundingBox();
        const track = await page.locator(".progress-hairline-viewport").boundingBox();
        expect(header).not.toBeNull();
        expect(track).not.toBeNull();
        expect(header!.height).toBe(48);
        expect(track!.height).toBe(4); // issue #168 — the Medium ribbon default
        expect(track!.y).toBe(header!.y + header!.height);
      });
    }
  }

  test("progress eases updates and respects reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    // Paginated mode renders the STEPPED hairline (page turns advance the
    // ratio in discrete jumps): the 400ms from-rest glide.
    const steppedFill = page.locator(".progress-hairline-stepped .progress-hairline-fill");
    await expect(steppedFill).toHaveCSS("transition-property", "transform");
    await expect(steppedFill).toHaveCSS("transition-duration", "0.4s");
    // Scrolling mode remounts the continuous hairline (scroll events stream
    // small deltas): the tight 200ms tracking ease-out.
    await page.getByRole("button", { name: "Paginated reading", exact: true }).click();
    await expect(page.locator(".page-viewport")).toHaveCount(0);
    const fill = page.locator(".progress-hairline-fill");
    await expect(fill).toHaveCSS("transition-property", "transform");
    await expect(fill).toHaveCSS("transition-duration", "0.2s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(fill).toHaveCSS("transition-duration", "0s");
  });

  test("the fill scaleX is near 0 at the top of the article", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Ensure we're at the top.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);

    const transform = await page
      .locator(".progress-hairline-fill")
      .evaluate((el) => getComputedStyle(el).transform);
    // matrix(a, b, c, d, tx, ty) — scaleX is `a` (the [0][0] entry).
    // At scaleX(0) the matrix is "matrix(0, 0, 0, 1, 0, 0)".
    // At scaleX(1) it's "matrix(1, 0, 0, 1, 0, 0)".
    // We accept "none" (scaleX(1) default) or a matrix with a small `a`.
    const match = /matrix\(([\d.eE+-]+)/.exec(transform ?? "");
    const a = match && match[1] ? parseFloat(match[1]) : transform === "none" ? 1 : 0;
    expect(a, `expected scaleX near 0 at top, got transform=${transform}`).toBeLessThan(0.1);
  });

  test("the fill scaleX increases toward 1 after scrolling to the bottom", async ({ page }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // 13-10 gate-run repair (the 13-09 pending-window class): this test
    // scrolls the WINDOW — meaningful only in scrolling mode. The paginated
    // default locks window scrolling, so an unpinned run reads the
    // page-ratio fill (0 at page 1) and can never reach 0.9. Pin scrolling
    // via the REAL mode toggle (the header-geometry scrolling-test
    // discipline — same path as the M shortcut).
    await page.getByRole("button", { name: "Paginated reading", exact: true }).click();
    await expect(page.locator(".page-viewport")).toHaveCount(0);

    // Scroll to the bottom of the article.
    await page.evaluate(() => {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      });
    });
    // 12-08 Rule 3 load-race fix (the 09-07 webkit-race class): the fixed
    // 300ms sleep raced firefox's rAF-throttled scroll handler + debounced
    // detect under full-suite load (observed scaleX 0.25 at bottom in the
    // Phase 12 gate run, green in isolation). Poll the observable end
    // condition deterministically instead — same assertion, no sleep.
    await expect
      .poll(
        async () => {
          const transform = await page
            .locator(".progress-hairline-fill")
            .evaluate((el) => getComputedStyle(el).transform);
          const match = /matrix\(([\d.eE+-]+)/.exec(transform ?? "");
          return match && match[1] ? parseFloat(match[1]) : transform === "none" ? 1 : 0;
        },
        { timeout: 5000, message: "expected scaleX close to 1 at bottom" },
      )
      .toBeGreaterThanOrEqual(0.9);
  });

  test("the fill's computed transform-origin resolves to the left edge (not center) — fills left-to-right", async ({
    page,
  }) => {
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // The `left` keyword computes to `0px 50%` (a 2-value origin: x=0px,
    // y=50% of the element's height). When the origin was the invalid
    // `inline-start`, the browser fell back to the initial `50% 50%`, whose
    // first token is a nonzero percentage of the element's WIDTH — and the
    // scaleX transform expanded from the horizontal center. Asserting the
    // first computed token is `0px` proves the origin sits on the left edge
    // so scaleX grows left-to-right.
    const origin = await page
      .locator(".progress-hairline-fill")
      .evaluate((el) => getComputedStyle(el).transformOrigin);
    const firstToken = String(origin).split(/\s+/)[0];
    expect(
      firstToken,
      `expected transform-origin x-axis to resolve to 0px (left edge), got "${origin}"`,
    ).toBe("0px");
  });
});
