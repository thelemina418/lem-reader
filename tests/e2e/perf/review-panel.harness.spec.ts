// tests/e2e/perf/review-panel.harness.spec.ts
// Issue #102 (spec #100) — measure the Annotations destination (#/notebook,
// ReviewView) on the HEAVY LIBRARY seed (tests/e2e/_heavyLibrary.ts). Run with:
//
//   npm run perf:review-panel
//
// Three measurements per sample:
//   (a) open: from the Library, click the Primary nav "Annotations" link and
//       record click → the first animation frame in which the Annotations h1
//       AND its review rows are in the DOM (openToVisibleMs);
//   (b) keystroke: with the panel settled and the search box empty, press one
//       key ("w") and record keydown → the first animation frame in which the
//       rendered row count differs from the pre-keystroke count
//       (keyToUpdatedMs);
//   (c) commit: on the (still filtered) panel, click Remove on the first
//       highlight without a note (immediate removal, no dialog) and record
//       click → the first frame in which the row count changed — the write
//       landed, the snapshot reloaded and the fresh rows are on screen
//       (removeToFreshRowsMs). Each sample removes one seeded highlight.
// Each carries the longest main-thread task and total blocking time from the
// input event until the main thread has been quiet for a second (Long Tasks,
// PerformanceObserver "longtask"). The first sample of each is recorded as a
// Chromium performance trace (test-results/review-panel/{open,keystroke,commit}.json;
// attribute with `node tests/e2e/perf/trace-attribution.mjs <trace.json>`).
//
// Chromium only (trace + longtask APIs). Report-only: results land in
// .perf-interaction-tmp/review-panel.json and on stdout — never .perf-tmp/ (the
// repagination budget comparison merges every JSON file there). The budget
// entry is proposed in the PR for maintainer approval; budget.json is NOT
// touched here.

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import { HEAVY_LIBRARY_DEFAULTS } from "../../fixtures/heavyLibrary";

const SAMPLES = 5;
const KEY = "w";
const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const TRACE_DIR = resolve(process.cwd(), "test-results", "review-panel");
const TRACE_CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "v8.execute",
  "disabled-by-default-v8.cpu_profiler",
  "blink.user_timing",
];

interface Sample {
  ms: number;
  longestTaskMs: number;
  totalBlockingMs: number;
  longTasks: number[];
  rows: number;
}

async function installRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w.__navLongTasks) return;
    const tasks: Array<{ start: number; duration: number }> = [];
    w.__navLongTasks = tasks;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  });
}

async function waitForQuiet(page: Page, quietMs = 1000, timeoutMs = 120_000): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const tasks = (window as unknown as Record<string, unknown>).__navLongTasks as Array<{
        start: number;
        duration: number;
      }>;
      const last = tasks.reduce((m, t) => Math.max(m, t.start + t.duration), 0);
      return performance.now() - last > quiet;
    },
    quietMs,
    { timeout: timeoutMs, polling: 200 },
  );
}

/** Arm a capture-phase stamp for `eventType` plus a rAF watcher that fires
 * once `done(rowCount)` holds (evaluated inside the page). */
async function arm(page: Page, eventType: "click" | "keydown", mode: "open" | "update") {
  await page.evaluate(
    ({ eventType, mode }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__t0 = undefined;
      w.__visible = undefined;
      w.__rows = undefined;
      // The list draws in "Show more" batches, so an update can keep the
      // row COUNT (a full batch before and after) — the signature is the
      // drawn rows' identity: count + the first and last row's text.
      const signature = () => {
        const items = document.querySelectorAll("li.review-item");
        return `${items.length}|${items[0]?.textContent ?? ""}|${items[items.length - 1]?.textContent ?? ""}`;
      };
      const before = signature();
      document.addEventListener(
        eventType,
        (e) => {
          w.__t0 = e.timeStamp;
          const tick = () => {
            const rows = document.querySelectorAll("li.review-item").length;
            const h1 = document.querySelector("h1")?.textContent ?? "";
            const ok =
              mode === "open" ? h1.includes("Notebook") && rows > 0 : signature() !== before;
            if (ok) {
              w.__visible = performance.now();
              w.__rows = rows;
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        },
        { capture: true, once: true },
      );
    },
    { eventType, mode },
  );
}

async function collect(page: Page): Promise<Sample> {
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__visible !== undefined,
    undefined,
    { timeout: 120_000 },
  );
  await waitForQuiet(page);
  return await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const t0 = w.__t0 as number;
    const tasks = (w.__navLongTasks as Array<{ start: number; duration: number }>).filter(
      (t) => t.start + t.duration >= t0,
    );
    const durations = tasks.map((t) => Math.round(t.duration));
    return {
      ms: Math.round((w.__visible as number) - t0),
      longestTaskMs: Math.max(0, ...durations),
      totalBlockingMs: durations.reduce((s, d) => s + Math.max(0, d - 50), 0),
      longTasks: durations,
      rows: w.__rows as number,
    };
  });
}

function summarize(samples: Sample[]) {
  const pick = (k: "ms" | "longestTaskMs" | "totalBlockingMs") =>
    samples.map((s) => s[k]).sort((a, b) => a - b);
  const median = (xs: number[]) => xs[Math.floor(xs.length / 2)]!;
  return {
    ms: { median: median(pick("ms")), max: pick("ms").at(-1) },
    longestTaskMs: { median: median(pick("longestTaskMs")), max: pick("longestTaskMs").at(-1) },
    totalBlockingMs: {
      median: median(pick("totalBlockingMs")),
      max: pick("totalBlockingMs").at(-1),
    },
    samples,
  };
}

test("perf: Annotations destination on the heavy library", async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Chromium-only: trace + longtask APIs");
  test.skip(test.info().project.name !== "chromium", "desktop profile only");
  test.setTimeout(900_000);

  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  const loadBefore = loadavg();
  const lib = await seedHeavyLibrary(page);
  mkdirSync(TRACE_DIR, { recursive: true });

  const open: Sample[] = [];
  const keystroke: Sample[] = [];
  const commit: Sample[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    // (a) Library → Annotations.
    await page.goto(`${BASE}/#/`);
    await expect(page.locator(".library-list > li").first()).toBeVisible({ timeout: 120_000 });
    await installRecorder(page);
    await waitForQuiet(page);
    await arm(page, "click", "open");
    if (i === 0) {
      await browser.startTracing(page, {
        path: resolve(TRACE_DIR, "open.json"),
        categories: TRACE_CATEGORIES,
      });
    }
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Notebook" })
      .click();
    open.push(await collect(page));
    if (i === 0) await browser.stopTracing();

    // (b) one search keystroke on the settled panel.
    const search = page.getByRole("searchbox", { name: "Search annotations" });
    await search.focus();
    await waitForQuiet(page);
    await arm(page, "keydown", "update");
    if (i === 0) {
      await browser.startTracing(page, {
        path: resolve(TRACE_DIR, "keystroke.json"),
        categories: TRACE_CATEGORIES,
      });
    }
    await page.keyboard.press(KEY);
    keystroke.push(await collect(page));
    if (i === 0) await browser.stopTracing();

    // (c) a curation commit from the panel: Remove on a highlight with no
    // note (immediate — no confirm dialog). Click → the row is gone, i.e.
    // the write landed, the snapshot reloaded and the fresh rows rendered
    // (spec #100: "a fresh, never-stale row").
    const target = page
      .locator("li.review-item", { hasNot: page.locator(".review-note-preview") })
      .getByRole("button", { name: /^Remove highlight:/ })
      .first();
    await target.scrollIntoViewIfNeeded();
    await waitForQuiet(page);
    await arm(page, "click", "update");
    if (i === 0) {
      await browser.startTracing(page, {
        path: resolve(TRACE_DIR, "commit.json"),
        categories: TRACE_CATEGORIES,
      });
    }
    await target.click();
    commit.push(await collect(page));
    if (i === 0) await browser.stopTracing();
  }

  const summary = {
    measuredAt: new Date().toISOString(),
    loadavg: { before: loadBefore, after: loadavg() },
    seed: HEAVY_LIBRARY_DEFAULTS,
    rows: {
      articles: lib.articles.length,
      highlights: lib.highlights.length,
      notes: lib.notes.length,
      articleNotes: lib.articleNotes.length,
    },
    openToVisible: summarize(open),
    keyToUpdated: { key: KEY, ...summarize(keystroke) },
    removeToFreshRows: summarize(commit),
    traces: [
      resolve(TRACE_DIR, "open.json"),
      resolve(TRACE_DIR, "keystroke.json"),
      resolve(TRACE_DIR, "commit.json"),
    ],
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "review-panel.json"), JSON.stringify(summary, null, 2));
  console.log(
    `[review-panel] ${JSON.stringify(
      {
        loadavg: summary.loadavg,
        open: { ...summary.openToVisible, samples: open.map((s) => s.longTasks) },
        keystroke: { ...summary.keyToUpdated, samples: keystroke.map((s) => s.longTasks) },
        commit: { ...summary.removeToFreshRows, samples: commit.map((s) => s.longTasks) },
      },
      null,
      2,
    )}`,
  );

  expect(open).toHaveLength(SAMPLES);
  expect(keystroke).toHaveLength(SAMPLES);
  expect(commit).toHaveLength(SAMPLES);
  expect(pageErrors, "no uncaught errors during measurement").toEqual([]);
});
