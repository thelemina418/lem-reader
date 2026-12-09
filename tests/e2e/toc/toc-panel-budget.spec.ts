// tests/e2e/toc/toc-panel-budget.spec.ts
// Issue #182 — the approved Contents panel budget, gated in the PR suite.
//
// OWNER-APPROVED BUDGET CHANGE. Adding this gate is a budget change in the
// sense of docs/specs/lemcentre-ci-migration.md ("Any proposed budget or
// resource-profile change requires explicit user approval"); the owner
// approved it on #182: with 1,000 contents entries on the reference runner,
// the panel opens with focus on the current entry in < 100 ms, scrolls
// without visible stutter, and an entry jump settles in < 200 ms.
//
// Asserted in BOTH reading modes on the synthetic 1,000-heading work
// (tests/fixtures/manyHeadings.ts: 1,001 entries with Top), UNTHROTTLED —
// reference-runner conditions. The 4x-throttled harness
// (tests/e2e/perf/toc-panel.harness.spec.ts, `npm run perf:toc-panel`) stays
// report-only; this spec measures with the same method:
//   - open: capture-phase click timestamp on the header trigger → the first
//     frame after focus lands on the panel's aria-current entry
//     (rAF + MessageChannel, i.e. after that frame's paint was scheduled);
//   - jump: click → the first frame after focus lands on the destination
//     heading (paginated: includes loading the destination's reading window);
//   - scroll: the open panel wheeled through its list.
// Each interaction starts from a settled reader: the wait after a sample
// covers a full second since BOTH the measured frame and the last long task,
// so the section spy's debounced current-entry update (250 ms) and the
// paginated window load after a jump land before the next measurement
// instead of inside it at random.
//
// "No visible stutter" is defined as: no main-thread long task over 50 ms
// while the panel is wheeled through its whole list (and 300 ms after). 50 ms
// is the Long Tasks API's own threshold — the point at which the browser
// itself reports the main thread as blocked long enough to drop ~3 frames at
// 60 Hz and delay input, which is what a reader perceives as a stutter. In
// scrolling mode the article is also moved to another section as the wheel
// starts, so the current entry changes while the panel scrolls (the panel is
// non-modal; reading on with it open does exactly this). That change used to
// rebuild the whole 1,001-row list — a ~70 ms task on this work — and is
// now confined to the two rows that flip (TocPanel's CurrentEntryStore). A
// rAF frame-interval bound was rejected as the gate: headless frame pacing
// is not tied to a real display, so interval spikes there track scheduling
// noise rather than reader-visible jank (the harness still reports it).
//
// Wall-clock budgets carry @timing: `npm run test:e2e` / `test:e2e:pr` run
// them one at a time after the parallel pass (scripts/e2e-passes.mjs), so
// other workers cannot eat the budget. Long Tasks entries are Chromium-only;
// the spec skips elsewhere instead of passing vacuously.
import { test, expect, type Page } from "@playwright/test";
import { loadavg } from "node:os";
import { BASE } from "../_base";
import { prepareFreshPage, seedRows } from "../portability/_portability";
import { manyHeadingsArticle } from "../../fixtures/manyHeadings";

const WORK = manyHeadingsArticle(1000);
const OPEN_BUDGET_MS = 100;
const JUMP_BUDGET_MS = 200;
const SCROLL_LONGTASK_BUDGET_MS = 50;
/** Far-apart destinations, visited in turn so every jump really moves. */
const TARGETS = ["Section 901", "Section 101", "Section 653"];
/** Scrolling mode: the section the article moves to while the panel scrolls. */
const READ_ON = ["Section 401", "Section 501", "Section 801"];
/** "Section N" heads block 2(N−1) of the fixture. CSS locators, not role
 *  queries: an accessible-name query over 1,001 links is itself a long task. */
const blockIndexOf = (target: string): number => 2 * (Number(target.split(" ")[1]) - 1);

type Mode = "paginated" | "scrolling";
type Task = { start: number; duration: number };

test.describe("Contents panel budget on a 1,000-entry work (#182)", { tag: "@timing" }, () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Long Tasks API entries are Chromium-observable only",
  );

  for (const mode of ["paginated", "scrolling"] as Mode[]) {
    test(`${mode}: open < ${OPEN_BUDGET_MS}ms, jump < ${JUMP_BUDGET_MS}ms, panel scroll has no long task > ${SCROLL_LONGTASK_BUDGET_MS}ms`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 1280, height: 800 });
      await installRecorder(page);
      await prepareFreshPage(page);
      await seedRows(page, { articles: [WORK as unknown as Record<string, unknown>] });
      await page.goto(`${BASE}/#/article/${WORK.id}`);
      await expect(page.locator(".page-fragment")).toBeVisible({ timeout: 60_000 });
      expect(await page.locator(".toc-panel a").count(), "every entry is in the DOM").toBe(1001);
      if (mode === "scrolling") {
        await page.getByRole("button", { name: "Paginated reading" }).click();
        await expect(page.locator(".page-fragment")).toHaveCount(0);
      }
      await waitForQuiet(page);

      const open: number[] = [];
      const jump: number[] = [];
      const scroll: number[] = [];
      for (const [i, target] of TARGETS.entries()) {
        await arm(page, { kind: "panel" });
        await page.locator(".toc-trigger").click();
        open.push(await collect(page));

        scroll.push(await scrollPanelLongestTask(page, mode === "scrolling" ? READ_ON[i]! : null));

        await arm(page, { kind: "heading", text: target });
        await page.locator(`.toc-panel a[href="#toc-${blockIndexOf(target)}"]`).click();
        jump.push(await collect(page));
      }

      const load = loadavg()
        .map((l) => l.toFixed(2))
        .join(" ");
      console.log(
        `[toc-panel-budget:${mode}] open ${open.join("/")}ms, jump ${jump.join("/")}ms, ` +
          `scroll longest task ${scroll.join("/")}ms (load ${load})`,
      );
      for (const ms of open)
        expect(ms, `open → focused current entry`).toBeLessThan(OPEN_BUDGET_MS);
      for (const ms of jump) expect(ms, `entry jump → settled`).toBeLessThan(JUMP_BUDGET_MS);
      for (const ms of scroll)
        expect(ms, `longest task while scrolling the panel`).toBeLessThanOrEqual(
          SCROLL_LONGTASK_BUDGET_MS,
        );
    });
  }
});

async function installRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const tasks: Array<{ start: number; duration: number }> = [];
    w.__tocLongTasks = tasks;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  });
}

/** A full `quietMs` since the last long task AND the last measured frame. */
async function waitForQuiet(page: Page, quietMs = 1000): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const w = window as unknown as Record<string, unknown>;
      const tasks = w.__tocLongTasks as Task[];
      const last = tasks.reduce(
        (m, t) => Math.max(m, t.start + t.duration),
        (w.__tocDone as number | undefined) ?? 0,
      );
      return performance.now() - last > quiet;
    },
    quietMs,
    { timeout: 60_000, polling: 200 },
  );
}

/** Stamp the next click (capture) and the first frame after a focusin whose
 *  target is the panel's current entry, or the named destination heading. */
async function arm(page: Page, want: { kind: "panel" } | { kind: "heading"; text: string }) {
  await page.evaluate((want) => {
    const w = window as unknown as Record<string, unknown>;
    w.__tocT0 = undefined;
    w.__tocDone = undefined;
    document.addEventListener(
      "click",
      (e) => {
        w.__tocT0 = e.timeStamp;
      },
      { capture: true, once: true },
    );
    const onFocus = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      const hit =
        want.kind === "panel"
          ? !!t?.closest(".toc-panel") && t.getAttribute("aria-current") === "true"
          : t?.dataset.blockIndex !== undefined && t.textContent === want.text;
      if (!hit) return;
      document.removeEventListener("focusin", onFocus, true);
      requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          w.__tocDone = performance.now();
        };
        ch.port2.postMessage(null);
      });
    };
    document.addEventListener("focusin", onFocus, true);
  }, want);
}

async function collect(page: Page): Promise<number> {
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__tocDone !== undefined,
    undefined,
    { timeout: 30_000 },
  );
  await waitForQuiet(page);
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return Math.round((w.__tocDone as number) - (w.__tocT0 as number));
  });
}

/** Wheel the open panel top→bottom; the longest main-thread task meanwhile.
 *  With `readOn`, the article first moves to that section (scrolling mode),
 *  so the current entry changes mid-wheel. */
async function scrollPanelLongestTask(page: Page, readOn: string | null): Promise<number> {
  const t0 = await page.evaluate(
    (idx) => {
      const t = performance.now();
      document.querySelector<HTMLElement>(".toc-panel")!.scrollTop = 0;
      if (idx !== null) {
        document
          .querySelector<HTMLElement>(`.article-body [data-block-index="${idx}"]`)!
          .scrollIntoView({ block: "start" });
      }
      return t;
    },
    readOn === null ? null : blockIndexOf(readOn),
  );
  const box = (await page.locator(".toc-panel").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 1_200);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  const result = await page.evaluate((t0) => {
    const panel = document.querySelector<HTMLElement>(".toc-panel")!;
    const tasks = (window as unknown as Record<string, unknown>).__tocLongTasks as Task[];
    return {
      longest: Math.round(
        Math.max(0, ...tasks.filter((t) => t.start + t.duration >= t0).map((t) => t.duration)),
      ),
      reachedEnd: panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 2,
    };
  }, t0);
  expect(result.reachedEnd, "the scripted wheel reached the end of the list").toBe(true);
  if (readOn !== null) {
    await expect(
      page.locator('.toc-panel a[aria-current="true"]'),
      "the current entry changed while the panel scrolled",
    ).toHaveText(readOn, { timeout: 1 });
  }
  return result.longest;
}
