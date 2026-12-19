// tests/e2e/perf/library-nav.harness.spec.ts
// Issue #101 (spec #100) — measure reader → library navigation on the HEAVY
// LIBRARY seed (tests/e2e/_heavyLibrary.ts). Run with:
//
//   npm run perf:library-nav
//
// Per sample: open a book-length annotated article, let the reader settle,
// click the Primary nav "Library" link, and record
//   - clickToVisibleMs: the click event's timeStamp → the first animation
//     frame in which the Library h1 AND its rows are in the DOM (rAF cannot
//     run during a long task, so this frame is at or after the first
//     meaningful paint the reader can see);
//   - longestTaskMs / totalBlockingMs: Long Tasks (PerformanceObserver
//     "longtask") from the click until the main thread has been quiet for
//     a second — departure-side work (reader unmount, position save) and
//     arrival-side work (snapshot loads, LibraryView render) both count.
// The first sample is recorded as a Chromium performance trace
// (test-results/library-nav/trace.json; attribute it with
// `node tests/e2e/perf/trace-attribution.mjs <trace.json>`).
//
// Chromium only: the trace API and the longtask entry type are Chromium's.
// Report-only for now: results land in .perf-interaction-tmp/library-nav.json and
// on stdout; the budget entry is proposed in the PR for maintainer approval
// (the CI budget is user-approved — budget.json is NOT touched here).

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import { HEAVY_LIBRARY_DEFAULTS } from "../../fixtures/heavyLibrary";
import { LIBRARY_HEADING } from "../_library";

const SAMPLES = 5;
const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const TRACE_DIR = resolve(process.cwd(), "test-results", "library-nav");

interface NavSample {
  clickToVisibleMs: number;
  longestTaskMs: number;
  totalBlockingMs: number;
  longTasks: number[];
}

/** Install (once per document) the longtask recorder. */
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

/** Resolve once no long task has started or ended for `quietMs`. */
async function waitForQuiet(page: Page, quietMs = 1000, timeoutMs = 60_000): Promise<void> {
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

async function openArticle(page: Page, articleId: string): Promise<void> {
  await page.goto(`${BASE}/#/article/${articleId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Heavy book-length");
  await installRecorder(page);
  await waitForQuiet(page);
}

async function measureOnce(page: Page): Promise<NavSample> {
  // Arm: capture-phase click stamp + a rAF watcher for the Library.
  await page.evaluate((libraryHeading) => {
    const w = window as unknown as Record<string, unknown>;
    w.__navT0 = undefined;
    w.__navVisible = undefined;
    document.addEventListener(
      "click",
      (e) => {
        w.__navT0 = e.timeStamp;
        const tick = () => {
          const h1 = document.querySelector("h1");
          const rows = document.querySelectorAll(".library-list > li").length;
          if (h1?.textContent?.includes(libraryHeading) && rows > 0) {
            w.__navVisible = performance.now();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      { capture: true, once: true },
    );
  }, LIBRARY_HEADING);
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Library" })
    .click();
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__navVisible !== undefined,
    undefined,
    { timeout: 60_000 },
  );
  await waitForQuiet(page);
  return await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const t0 = w.__navT0 as number;
    const visible = w.__navVisible as number;
    const tasks = (w.__navLongTasks as Array<{ start: number; duration: number }>).filter(
      (t) => t.start + t.duration >= t0,
    );
    const durations = tasks.map((t) => Math.round(t.duration));
    return {
      clickToVisibleMs: Math.round(visible - t0),
      longestTaskMs: Math.max(0, ...durations),
      totalBlockingMs: durations.reduce((s, d) => s + Math.max(0, d - 50), 0),
      longTasks: durations,
    };
  });
}

test("perf: reader → library navigation on the heavy library", async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Chromium-only: trace + longtask APIs");
  test.skip(test.info().project.name !== "chromium", "desktop profile only");
  test.setTimeout(600_000);

  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  const loadBefore = loadavg();
  const lib = await seedHeavyLibrary(page);
  const articleId = lib.articleIds[0]!;

  mkdirSync(TRACE_DIR, { recursive: true });
  const samples: NavSample[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    await openArticle(page, articleId);
    if (i === 0) {
      await browser.startTracing(page, {
        path: resolve(TRACE_DIR, "trace.json"),
        categories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "v8.execute",
          "disabled-by-default-v8.cpu_profiler",
          "blink.user_timing",
        ],
      });
    }
    samples.push(await measureOnce(page));
    if (i === 0) await browser.stopTracing();
  }

  const sorted = (k: keyof Omit<NavSample, "longTasks">) =>
    samples.map((s) => s[k]).sort((a, b) => a - b);
  const median = (xs: number[]) => xs[Math.floor(xs.length / 2)]!;
  const summary = {
    measuredAt: new Date().toISOString(),
    loadavg: { before: loadBefore, after: loadavg() },
    seed: HEAVY_LIBRARY_DEFAULTS,
    rows: {
      articles: lib.articles.length,
      highlights: lib.highlights.length,
      notes: lib.notes.length,
      articleNotes: lib.articleNotes.length,
      readingSessions: lib.readingSessions.length,
    },
    clickToVisibleMs: {
      median: median(sorted("clickToVisibleMs")),
      max: sorted("clickToVisibleMs").at(-1),
    },
    longestTaskMs: { median: median(sorted("longestTaskMs")), max: sorted("longestTaskMs").at(-1) },
    totalBlockingMs: {
      median: median(sorted("totalBlockingMs")),
      max: sorted("totalBlockingMs").at(-1),
    },
    samples,
    trace: resolve(TRACE_DIR, "trace.json"),
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "library-nav.json"), JSON.stringify(summary, null, 2));
  console.log(`[library-nav] ${JSON.stringify({ ...summary, seed: undefined }, null, 2)}`);

  expect(samples).toHaveLength(SAMPLES);
  expect(pageErrors, "no uncaught errors during measurement").toEqual([]);
});
