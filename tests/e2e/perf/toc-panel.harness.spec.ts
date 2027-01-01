// tests/e2e/perf/toc-panel.harness.spec.ts
// Issue #182 — measure the Contents panel on a synthetic 1,000-entry work
// (tests/fixtures/manyHeadings.ts: 1,000 headings, 1,001 entries with Top;
// long enough to open on the windowed paginated surface). Run with:
//
//   npm run perf:toc-panel
//
// Per mode (paginated, scrolling), per sample:
//   (a) open: click the header "Table of contents" trigger and record click →
//       the first frame after focus lands on an entry inside the panel
//       (openMs — the panel's open-focus on the current entry);
//   (b) jump: click an entry far from the current position and record click →
//       the first frame after focus lands on its destination heading
//       (jumpMs — in paginated mode this includes loading the destination's
//       reading window);
//   (c) scroll: wheel the open panel through its list and record the longest
//       frame interval while it scrolls (scrollWorstFrameMs).
// Each carries the longest main-thread task and total blocking time from the
// input until a quiet second (Long Tasks API).
//
// Optional: LEM_PERF_CPU_RATE (default 4, the rate the issue measured at),
// LEM_PERF_SAMPLES (default 5), and LEM_PERF_BASE — the app to measure, e.g.
// a production build served with `npx vite preview --port 4317` (the managed
// dev server still starts; it is simply not the one measured).
//
// Chromium only. Report-only: results land in
// .perf-interaction-tmp/toc-panel.json and on stdout. The owner-approved
// budget (#182) is gated UNTHROTTLED, with this method, by the @timing spec
// tests/e2e/toc/toc-panel-budget.spec.ts — budget.json is NOT touched here.

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedRows } from "../portability/_portability";
import { manyHeadingsArticle } from "../../fixtures/manyHeadings";
import { LIBRARY_HEADING } from "../_library";

const WORK = manyHeadingsArticle(1000);
const APP = process.env.LEM_PERF_BASE ?? BASE;
const SAMPLES = Number(process.env.LEM_PERF_SAMPLES ?? 5);
const CPU_RATE = Number(process.env.LEM_PERF_CPU_RATE ?? 4);
const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const TRACE_DIR = resolve(process.cwd(), "test-results", "toc-panel");
const TRACE_CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "v8.execute",
  "disabled-by-default-v8.cpu_profiler",
  "blink.user_timing",
];
/** Far-apart destinations, visited in turn so every jump really moves. */
const TARGETS = ["Section 901", "Section 101", "Section 653", "Section 297", "Section 999"];
/** "Section N" heads block 2(N−1) of the fixture. CSS locators, not role
 *  queries: an accessible-name query over 1,001 links is itself a long task
 *  in the page and would pollute the trace. */
const blockIndexOf = (target: string): number => 2 * (Number(target.split(" ")[1]) - 1);

type Mode = "paginated" | "scrolling";

interface Sample {
  ms: number;
  longestTaskMs: number;
  totalBlockingMs: number;
}

test.skip(({ browserName }) => browserName !== "chromium", "Long Tasks + CDP throttle");
test.setTimeout(600_000);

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

async function waitForQuiet(page: Page, quietMs = 1000): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const tasks = (window as unknown as Record<string, unknown>).__tocLongTasks as Array<{
        start: number;
        duration: number;
      }>;
      const last = tasks.reduce((m, t) => Math.max(m, t.start + t.duration), 0);
      return performance.now() - last > quiet;
    },
    quietMs,
    { timeout: 120_000, polling: 200 },
  );
}

/** Stamp the next click (capture) and the first frame after a focusin whose
 *  target satisfies the page-side predicate named by `want`. */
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
          ? !!t?.closest(".toc-panel")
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

async function collect(page: Page): Promise<Sample> {
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__tocDone !== undefined,
    undefined,
    { timeout: 120_000 },
  );
  await waitForQuiet(page);
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const t0 = w.__tocT0 as number;
    const durations = (w.__tocLongTasks as Array<{ start: number; duration: number }>)
      .filter((t) => t.start + t.duration >= t0)
      .map((t) => Math.round(t.duration));
    return {
      ms: Math.round((w.__tocDone as number) - t0),
      longestTaskMs: Math.max(0, ...durations),
      totalBlockingMs: durations.reduce((s, d) => s + Math.max(0, d - 50), 0),
    };
  });
}

/** Wheel the open panel top→bottom; the worst frame interval while it moves. */
async function scrollPanel(page: Page): Promise<number> {
  await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>(".toc-panel")!;
    panel.scrollTop = 0;
    const w = window as unknown as Record<string, unknown>;
    const frames: number[] = [];
    w.__tocFrames = frames;
    w.__tocFramesOn = true;
    const tick = (t: number) => {
      frames.push(t);
      if (w.__tocFramesOn) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const box = (await page.locator(".toc-panel").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 1_200);
    await page.waitForTimeout(16);
  }
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__tocFramesOn = false;
    const f = w.__tocFrames as number[];
    let worst = 0;
    for (let i = 1; i < f.length; i++) worst = Math.max(worst, f[i]! - f[i - 1]!);
    return Math.round(worst * 10) / 10;
  });
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function summarize(samples: Sample[]) {
  return {
    medianMs: median(samples.map((s) => s.ms)),
    maxMs: Math.max(...samples.map((s) => s.ms)),
    medianLongestTaskMs: median(samples.map((s) => s.longestTaskMs)),
    maxLongestTaskMs: Math.max(...samples.map((s) => s.longestTaskMs)),
    samples,
  };
}

test("contents panel on a 1,000-entry work: open, jump, scroll", async ({ page, browser }) => {
  /** The first open and jump of each mode are recorded as Chromium traces
   *  (test-results/toc-panel/<mode>-<step>.json); attribute them with
   *  `node tests/e2e/perf/trace-attribution.mjs <trace.json>`. */
  const traced = async <T>(name: string, first: boolean, run: () => Promise<T>): Promise<T> => {
    if (!first) return run();
    await browser.startTracing(page, {
      path: resolve(TRACE_DIR, `${name}.json`),
      categories: TRACE_CATEGORIES,
    });
    try {
      return await run();
    } finally {
      await browser.stopTracing();
    }
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await installRecorder(page);
  await page.goto(`${APP}/`);
  await expect(page.getByRole("heading", { name: LIBRARY_HEADING })).toBeVisible({
    timeout: 30_000,
  });
  await seedRows(page, { articles: [WORK as unknown as Record<string, unknown>] });
  await page.goto(`${APP}/#/article/${WORK.id}`);
  await expect(page.locator(".page-fragment")).toBeVisible({ timeout: 60_000 });
  const entries = await page.locator(".toc-panel a").count();
  expect(entries, "every entry is in the DOM").toBe(1001);

  const cdp = await page.context().newCDPSession(page);
  const report: Record<string, unknown> = {
    entries,
    cpuRate: CPU_RATE,
    app: process.env.LEM_PERF_BASE ? "LEM_PERF_BASE" : "dev server",
    loadavg: loadavg().map((l) => Math.round(l * 10) / 10),
  };

  for (const mode of ["paginated", "scrolling"] as Mode[]) {
    if (mode === "scrolling") {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await page.getByRole("button", { name: "Paginated reading" }).click();
      await expect(page.locator(".page-fragment")).toHaveCount(0);
    }
    await waitForQuiet(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });
    const open: Sample[] = [];
    const jump: Sample[] = [];
    const scroll: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      await arm(page, { kind: "panel" });
      open.push(
        await traced(`${mode}-open`, i === 0, async () => {
          await page.locator(".toc-trigger").click();
          return collect(page);
        }),
      );

      scroll.push(await scrollPanel(page));

      const target = TARGETS[i % TARGETS.length]!;
      await arm(page, { kind: "heading", text: target });
      jump.push(
        await traced(`${mode}-jump`, i === 0, async () => {
          await page.locator(`.toc-panel a[href="#toc-${blockIndexOf(target)}"]`).click();
          return collect(page);
        }),
      );
    }
    report[mode] = {
      open: summarize(open),
      jump: summarize(jump),
      scrollWorstFrameMs: { median: median(scroll), max: Math.max(...scroll), samples: scroll },
    };
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "toc-panel.json"), JSON.stringify(report, null, 2));
  console.log("toc-panel", JSON.stringify(report, null, 2));
});
