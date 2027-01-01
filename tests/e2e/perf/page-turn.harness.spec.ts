// tests/e2e/perf/page-turn.harness.spec.ts
// Issue #103 (spec #100) — measure page-turn latency while reading in the
// HEAVY LIBRARY seed (tests/e2e/_heavyLibrary.ts). Run with:
//
//   npm run perf:page-turn
//
// Opens the book-length annotated article (heavy-000, ~190 highlights) in
// paginated mode and makes a series of forward page turns (ArrowRight,
// dispatched as real input through CDP) at VARIED gaps. Every turn resets
// the reading-position save's debounce (useScrollSave SAVE_DEBOUNCE_MS =
// 1200 ms), so a gap ≥ 1200 ms means a position save LANDED before the next
// turn; the schedule deliberately puts many turns at debounce + 0–500 ms —
// inside the window where the save's follow-up work (the library snapshot
// invalidation broadcast) runs. The session recorder's 15 s ticker also
// fires several times during the run.
//
// Per turn it records
//   - latencyMs: the keydown's timeStamp → the first animation frame in
//     which the page indicator shows the NEW page (rAF cannot run during a
//     long task, so a blocked turn shows up here);
//   - longestTaskMs: the longest Long Task (PerformanceObserver "longtask")
//     overlapping [keydown, new page visible + one frame];
//   - msSinceSave: gap − 1200 when a save landed before the turn, else null.
// A turn is SLOW when it is blocked by a main-thread task > 100 ms (the
// issue's acceptance target) — slowTurns counts them.
//
// Each pass is recorded as a Chromium performance trace
// (test-results/page-turn/trace.json, and trace-scrolling.json for the
// scrolling pass; attribute either with
// `node tests/e2e/perf/trace-attribution.mjs <trace.json> --min=50`).
// A second, shorter pass covers scrolling mode (PageDown scrolls; the
// "new frame" there is the first rAF after the scroll position changed).
//
// Chromium only. Report-only: results land in .perf-interaction-tmp/page-turn.json
// and on stdout; the budget entry is proposed in the PR for maintainer
// approval (budget.json is NOT touched here, and nothing is written to
// .perf-tmp/, which budget.compare.ts merges as repagination samples).

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import { HEAVY_LIBRARY_DEFAULTS } from "../../fixtures/heavyLibrary";

const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const TRACE_DIR = resolve(process.cwd(), "test-results", "page-turn");
const SAVE_DEBOUNCE_MS = 1200;
const SLOW_TASK_MS = 100;

/** Gaps (ms) before each turn, measured from the previous turn's visible
 * frame. Bursts (< debounce: no save lands), post-save windows (debounce +
 * 0–500 ms: the save and its follow-up are in flight), and long rests. */
const GAPS = [
  300, 250, 1250, 1300, 400, 1400, 1500, 200, 1600, 1700, 350, 1350, 2500, 1250, 300, 1450, 1550,
  600, 1650, 1300, 3000, 1400, 250, 1500, 1200, 1350, 800, 1600, 1450, 1250,
  // Collision sweep: walk the turn through the first ~200 ms after the save
  // lands, where its follow-up work runs.
  1200, 1220, 1240, 1260, 1280, 1300, 1320, 1340, 1360, 1380,
];
const SCROLL_GAPS = [400, 1300, 1450, 300, 1600, 1350, 2000, 1250, 1500, 350, 1400, 1700];

interface Turn {
  gapMs: number;
  /** keydown − the last location-store write that landed after the
   * previous turn (stamped in-page), or null when none landed. */
  msSinceSave: number | null;
  latencyMs: number;
  longestTaskMs: number;
  /** Every long task overlapping the turn: [ms relative to keydown, duration]. */
  tasks: Array<[number, number]>;
}

/** Stamp every reading-position write as it is issued (the `location`
 * object store), so each turn knows whether — and how long ago — a save
 * landed. Measurement-only instrumentation, installed before the app boots. */
async function installSaveStamp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__turnSaves = [] as number[];
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
      if (this.name === "location") (w.__turnSaves as number[]).push(performance.now());
      return put.apply(this, args as Parameters<typeof put>);
    };
  });
}

async function installRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w.__turnLongTasks) return;
    const tasks: Array<{ start: number; duration: number }> = [];
    w.__turnLongTasks = tasks;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  });
}

async function waitForQuiet(page: Page, quietMs = 1500, timeoutMs = 60_000): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const tasks = (window as unknown as Record<string, unknown>).__turnLongTasks as Array<{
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

/** What "the visible page" is, per mode. */
type Probe = "paginated" | "scrolling";

/**
 * Install (once per document) the PERSISTENT turn recorder: every keydown
 * stamps its timeStamp (the browser's input-arrival time, so input queued
 * behind a long task counts) and starts a rAF watcher for the new page.
 * Persistent on purpose: arming per turn through page.evaluate would wait
 * for the main thread to be free and so synchronize every keypress to an
 * idle gap, hiding exactly the collisions this harness looks for.
 */
async function installTurnRecorder(page: Page, probe: Probe): Promise<void> {
  await page.evaluate((probe) => {
    const w = window as unknown as Record<string, unknown>;
    w.__turnProbe = probe;
    if (w.__turnLog) return;
    w.__turnLog = [] as Array<{ t0: number; visible?: number }>;
    // Paginated: the page-start heading is keyed by page index, so a new
    // page mounts a NEW element (works for exact-count and percent-only
    // works alike, and in production builds). Scrolling: the scroll offset.
    const read = (): unknown =>
      w.__turnProbe === "paginated"
        ? document.querySelector(".page-start-heading")
        : window.scrollY;
    window.addEventListener(
      "keydown",
      (e) => {
        const entry: { t0: number; visible?: number } = { t0: e.timeStamp };
        (w.__turnLog as Array<typeof entry>).push(entry);
        const before = read();
        const tick = () => {
          if (read() !== before) {
            entry.visible = performance.now();
            return;
          }
          // Not a turn (e.g. the M mode switch): stop watching.
          if (performance.now() - entry.t0 < 30_000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      { capture: true },
    );
  }, probe);
}

async function turnOnce(page: Page, key: string, index: number): Promise<Omit<Turn, "gapMs">> {
  await page.keyboard.press(key);
  await page.waitForFunction(
    (i) =>
      ((window as unknown as Record<string, unknown>).__turnLog as Array<{ visible?: number }>)[i]
        ?.visible !== undefined,
    index,
    { timeout: 30_000, polling: "raf" },
  );
  return await page.evaluate((i) => {
    const w = window as unknown as Record<string, unknown>;
    const log = w.__turnLog as Array<{ t0: number; visible: number }>;
    const { t0, visible } = log[i]!;
    const prev = i > 0 ? log[i - 1]!.t0 : -Infinity;
    const save = (w.__turnSaves as number[]).filter((s) => s > prev && s <= t0).at(-1);
    // A task that started before the visible frame and ended after the key
    // arrived delayed this turn (input queued behind it, or the render
    // itself).
    const overlapping = (w.__turnLongTasks as Array<{ start: number; duration: number }>).filter(
      (t) => t.start < visible && t.start + t.duration > t0,
    );
    return {
      msSinceSave: save === undefined ? null : Math.round(t0 - save),
      latencyMs: Math.round(visible - t0),
      longestTaskMs: Math.round(Math.max(0, ...overlapping.map((t) => t.duration))),
      tasks: overlapping.map((t) => [Math.round(t.start - t0), Math.round(t.duration)]),
    };
  }, index);
}

interface Series {
  turns: Turn[];
  /** Every long task (ms) during the series, overlapping a turn or not. */
  allTasks: number[];
}

async function runSeries(page: Page, probe: Probe, key: string, gaps: number[]): Promise<Series> {
  await installTurnRecorder(page, probe);
  const start = await page.evaluate(() => performance.now());
  let index = await page.evaluate(
    () => ((window as unknown as Record<string, unknown>).__turnLog as unknown[]).length,
  );
  const turns: Turn[] = [];
  for (const gapMs of gaps) {
    await page.waitForTimeout(gapMs);
    const r = await turnOnce(page, key, index++);
    turns.push({ gapMs, ...r });
  }
  // Let the last turn's save and its follow-up land inside the series.
  await page.waitForTimeout(SAVE_DEBOUNCE_MS + 500);
  const allTasks = await page.evaluate(
    (from) =>
      (
        (window as unknown as Record<string, unknown>).__turnLongTasks as Array<{
          start: number;
          duration: number;
        }>
      )
        .filter((t) => t.start >= from)
        .map((t) => Math.round(t.duration)),
    start,
  );
  return { turns, allTasks };
}

function summarize({ turns, allTasks }: Series) {
  const lat = turns.map((t) => t.latencyMs).sort((a, b) => a - b);
  const q = (p: number) => lat[Math.min(lat.length - 1, Math.ceil(p * lat.length) - 1)]!;
  // "After save": the turn's keydown came 0–500 ms after a position save
  // was issued (the issue's debounce + 0–500 ms window).
  const afterSave = turns.filter((t) => t.msSinceSave !== null && t.msSinceSave <= 500);
  const noSave = turns.filter((t) => !afterSave.includes(t));
  const maxTask = (ts: Turn[]) => Math.max(0, ...ts.map((t) => t.longestTaskMs));
  return {
    turnCount: turns.length,
    latencyMs: { p50: q(0.5), p95: q(0.95), max: lat.at(-1) },
    longestTaskMs: maxTask(turns),
    slowTurns: turns.filter((t) => t.longestTaskMs > SLOW_TASK_MS).length,
    afterSave: {
      turnCount: afterSave.length,
      slowTurns: afterSave.filter((t) => t.longestTaskMs > SLOW_TASK_MS).length,
      longestTaskMs: maxTask(afterSave),
    },
    noSave: {
      turnCount: noSave.length,
      slowTurns: noSave.filter((t) => t.longestTaskMs > SLOW_TASK_MS).length,
      longestTaskMs: maxTask(noSave),
    },
    allLongTasks: {
      count: allTasks.length,
      over100: allTasks.filter((d) => d > SLOW_TASK_MS).length,
      maxMs: Math.max(0, ...allTasks),
    },
  };
}

async function setMode(page: Page, mode: Probe): Promise<void> {
  const toggle = page.getByRole("button", { name: "Paginated reading" });
  if ((await toggle.getAttribute("aria-pressed")) !== String(mode === "paginated")) {
    await page.keyboard.press("m");
    await expect(toggle).toHaveAttribute("aria-pressed", String(mode === "paginated"));
  }
}

async function openArticle(page: Page, articleId: string, mode: Probe): Promise<void> {
  await page.goto(`${BASE}/#/article/${articleId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Heavy book-length");
  await setMode(page, mode);
  if (mode === "paginated") {
    await expect(page.locator(".page-start-heading")).toBeAttached();
  }
  await installRecorder(page);
  // Let the open settle: initial pagination, the first commit's save, and
  // its snapshot follow-up all finish before the series starts.
  await page.waitForTimeout(SAVE_DEBOUNCE_MS + 500);
  await waitForQuiet(page);
}

test("perf: page turns while reading in the heavy library", async ({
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
  await installSaveStamp(page);
  const lib = await seedHeavyLibrary(page);
  const articleId = lib.articleIds[0]!;

  mkdirSync(TRACE_DIR, { recursive: true });
  await openArticle(page, articleId, "paginated");
  const trace = (name: string) =>
    browser.startTracing(page, {
      path: resolve(TRACE_DIR, name),
      categories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "v8.execute",
        "disabled-by-default-v8.cpu_profiler",
        "blink.user_timing",
      ],
    });
  await trace("trace.json");
  const paginated = await runSeries(page, "paginated", "ArrowRight", GAPS);
  await browser.stopTracing();

  await openArticle(page, articleId, "scrolling");
  await trace("trace-scrolling.json");
  const scrolling = await runSeries(page, "scrolling", "PageDown", SCROLL_GAPS);
  await browser.stopTracing();

  const summary = {
    measuredAt: new Date().toISOString(),
    loadavg: { before: loadBefore, after: loadavg() },
    seed: HEAVY_LIBRARY_DEFAULTS,
    articleId,
    paginated: { ...summarize(paginated), ...paginated },
    scrolling: { ...summarize(scrolling), ...scrolling },
    traces: [resolve(TRACE_DIR, "trace.json"), resolve(TRACE_DIR, "trace-scrolling.json")],
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "page-turn.json"), JSON.stringify(summary, null, 2));
  const brief = (s: ReturnType<typeof summarize>) => JSON.stringify(s);
  console.log(
    `[page-turn] load ${loadBefore.map((l) => l.toFixed(2)).join("/")} → ${loadavg()
      .map((l) => l.toFixed(2))
      .join(
        "/",
      )}\n  paginated ${brief(summarize(paginated))}\n  scrolling ${brief(summarize(scrolling))}\n  per-turn (gap/sinceSave/latency/task): ${paginated.turns
      .map((t) => `${t.gapMs}/${t.msSinceSave ?? "-"}/${t.latencyMs}/${t.longestTaskMs}`)
      .join(" ")}`,
  );

  expect(paginated.turns).toHaveLength(GAPS.length);
  expect(pageErrors, "no uncaught errors during measurement").toEqual([]);
});
