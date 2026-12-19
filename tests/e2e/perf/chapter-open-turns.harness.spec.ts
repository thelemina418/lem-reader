// tests/e2e/perf/chapter-open-turns.harness.spec.ts
// Issue #204 — measure the first page turns after opening a book chapter.
// Run with:
//
//   npm run perf:chapter-open-turns
//
// Seeds the HEAVY LIBRARY (tests/e2e/_heavyLibrary.ts — 300+ articles, so a
// whole-library snapshot reload costs what it costs in a real library) plus
// a small EPUB-shaped book whose chapters run about ten pages at 360×640
// (tests/e2e/_chapterBook.ts). Each sample starts on the Library, clears the
// chapter's saved position (so every open lands on page 1), opens the
// chapter in-app (hash navigation — the surface mounts as it does from a
// Library click), waits ONLY for the first page to be visible, then turns
// three times with no settle wait:
//   - immediate: each turn fires as soon as the previous page is visible;
//   - paced: 450 ms gaps, so the turns straddle the 400 ms measurement
//     debounce and the 1200 ms first position save.
//
// Per sample it records
//   - openMs: hash change → first frame with the first page visible;
//   - per turn latencyMs (the keydown's timeStamp → the first animation
//     frame showing the NEW page; rAF cannot run during a long task) and
//     longestTaskMs (the longest Long Task overlapping that window);
//   - repaginations: `repagination` publications for the chapter in the
//     DEV pagination trail during the sample (an unchanged open should
//     publish one `initial` and no `repagination`);
//   - articleStoreReads: getAll/openCursor calls on the `articles` store
//     during the sample (a whole-library snapshot reload reads every
//     article; a position save should not).
// The sample window ends 1.5 s after the last turn so the first position
// save and its follow-up land inside it.
//
// Chromium only. Report-only: results land in
// .perf-interaction-tmp/chapter-open-turns.json and on stdout. Nothing is
// gated — a budget becomes a CI gate only after the numbers are stable on
// the reference Mac AND a maintainer approves it (budget.json is NOT touched
// here, and nothing is written to .perf-tmp/).

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { HEAVY_LIBRARY_DEFAULTS } from "../../fixtures/heavyLibrary";
import { LIBRARY_HEADING } from "../_library";

const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const SAMPLES = Number(process.env.LEM_PERF_SAMPLES ?? 6);
const SLOW_TASK_MS = 100;
/** Past the 400 ms debounce + a measurement pass AND the 1200 ms save. */
const TAIL_MS = 1_500;
const SCHEDULES = {
  immediate: [0, 0, 0],
  paced: [450, 450, 450],
} as const;
type Schedule = keyof typeof SCHEDULES;

interface Turn {
  gapMs: number;
  latencyMs: number;
  longestTaskMs: number;
}

interface Sample {
  schedule: Schedule;
  chapterId: string;
  openMs: number;
  turns: Turn[];
  repaginations: number;
  articleStoreReads: number;
  longTasksMs: number[];
}

test.skip(({ browserName }) => browserName !== "chromium", "Chromium-only: longtask API");

/** Installed before the app boots: the long-task log, the turn log (every
 * keydown stamps its timeStamp and watches for the new page's frame —
 * persistent, so a key queued behind a long task still counts), and the
 * `articles` store read counter. Measurement-only instrumentation. */
async function installRecorders(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const tasks: Array<{ start: number; duration: number }> = [];
    w.__coLongTasks = tasks;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });

    w.__coArticleReads = 0;
    const count = (name: string) => {
      if (name === "articles") w.__coArticleReads = (w.__coArticleReads as number) + 1;
    };
    for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
      for (const method of ["getAll", "openCursor"] as const) {
        const original = proto[method] as (...args: unknown[]) => unknown;
        (proto as unknown as Record<string, unknown>)[method] = function (
          this: IDBObjectStore | IDBIndex,
          ...args: unknown[]
        ) {
          count("objectStore" in this ? this.objectStore.name : this.name);
          return original.apply(this, args);
        };
      }
    }

    const log: Array<{ t0: number; visible?: number }> = [];
    w.__coTurnLog = log;
    const read = () => document.querySelector(".page-start-heading");
    window.addEventListener(
      "keydown",
      (e) => {
        const entry: { t0: number; visible?: number } = { t0: e.timeStamp };
        log.push(entry);
        const before = read();
        const tick = () => {
          if (read() !== before) {
            entry.visible = performance.now();
            return;
          }
          if (performance.now() - entry.t0 < 30_000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      { capture: true },
    );
  });
  // The DEV pagination trail (repagination evidence) records only when the
  // flag is set before boot.
  await page.addInitScript(() => window.localStorage.setItem("lem.paginationTrail", "1"));
}

async function waitForQuiet(page: Page, quietMs = 1000, timeoutMs = 60_000): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const tasks = (window as unknown as Record<string, unknown>).__coLongTasks as Array<{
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

async function clearChapterPositions(page: Page): Promise<void> {
  const ids = CHAPTER_BOOK_CHAPTERS.map((c) => c.id);
  await page.evaluate(
    (ids) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("location", "readwrite");
          const store = tx.objectStore("location");
          const cursor = store.openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (!c) return;
            if (ids.includes((c.value as { articleId: string }).articleId)) c.delete();
            c.continue();
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    ids,
  );
}

async function runSample(page: Page, schedule: Schedule, chapterId: string): Promise<Sample> {
  await page.goto(`${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await clearChapterPositions(page);
  await waitForQuiet(page);

  const start = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      t: performance.now(),
      reads: w.__coArticleReads as number,
      turns: (w.__coTurnLog as unknown[]).length,
      trailSeq:
        (
          (w.__lemPaginationTrail as undefined | (() => { events: Array<{ seq: number }> }))?.()
            ?.events ?? []
        ).at(-1)?.seq ?? 0,
    };
  });

  // Open: hash change → the first frame with page 1 visible.
  const openMs = await page.evaluate(
    (id) =>
      new Promise<number>((resolve) => {
        const t0 = performance.now();
        window.location.hash = `#/article/${id}`;
        const tick = () => {
          const article = document.querySelector("article h1")?.textContent ?? "";
          if (document.querySelector(".page-start-heading") && article.length > 0) {
            resolve(performance.now() - t0);
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    chapterId,
  );

  const turns: Turn[] = [];
  let index = start.turns;
  for (const gapMs of SCHEDULES[schedule]) {
    if (gapMs > 0) await page.waitForTimeout(gapMs);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      (i) =>
        ((window as unknown as Record<string, unknown>).__coTurnLog as Array<{ visible?: number }>)[
          i
        ]?.visible !== undefined,
      index,
      { timeout: 30_000, polling: "raf" },
    );
    const measured = await page.evaluate((i) => {
      const w = window as unknown as Record<string, unknown>;
      const { t0, visible } = (w.__coTurnLog as Array<{ t0: number; visible: number }>)[i]!;
      const overlapping = (w.__coLongTasks as Array<{ start: number; duration: number }>).filter(
        (t) => t.start < visible && t.start + t.duration > t0,
      );
      return {
        latencyMs: Math.round(visible - t0),
        longestTaskMs: Math.round(Math.max(0, ...overlapping.map((t) => t.duration))),
      };
    }, index);
    turns.push({ gapMs, ...measured });
    index += 1;
  }

  await page.waitForTimeout(TAIL_MS);
  const end = await page.evaluate(
    ({ from, reads, trailSeq, chapterId }) => {
      const w = window as unknown as Record<string, unknown>;
      const trail = (
        w.__lemPaginationTrail as
          | undefined
          | (() => {
              events: Array<{ seq: number; kind: string; cause?: string; articleId: string }>;
            })
      )?.();
      return {
        articleStoreReads: (w.__coArticleReads as number) - reads,
        repaginations: (trail?.events ?? []).filter(
          (e) =>
            e.seq > trailSeq &&
            e.kind === "publication" &&
            e.cause === "repagination" &&
            e.articleId === chapterId,
        ).length,
        longTasksMs: (w.__coLongTasks as Array<{ start: number; duration: number }>)
          .filter((t) => t.start >= from)
          .map((t) => Math.round(t.duration)),
      };
    },
    { from: start.t, reads: start.reads, trailSeq: start.trailSeq, chapterId },
  );
  return { schedule, chapterId, openMs: Math.round(openMs), turns, ...end };
}

function summarize(samples: Sample[]) {
  const latencies = samples.flatMap((s) => s.turns.map((t) => t.latencyMs)).sort((a, b) => a - b);
  const q = (p: number) =>
    latencies[Math.min(latencies.length - 1, Math.ceil(p * latencies.length) - 1)]!;
  const byTurn = [0, 1, 2].map((i) => {
    const l = samples.map((s) => s.turns[i]!.latencyMs).sort((a, b) => a - b);
    return { turn: i + 1, medianMs: l[Math.floor(l.length / 2)], maxMs: l.at(-1) };
  });
  return {
    samples: samples.length,
    openMsMedian: samples.map((s) => s.openMs).sort((a, b) => a - b)[
      Math.floor(samples.length / 2)
    ],
    turnLatencyMs: { p50: q(0.5), p95: q(0.95), max: latencies.at(-1) },
    byTurn,
    longestTurnTaskMs: Math.max(0, ...samples.flatMap((s) => s.turns.map((t) => t.longestTaskMs))),
    slowTurns: samples.flatMap((s) => s.turns).filter((t) => t.longestTaskMs > SLOW_TASK_MS).length,
    repaginations: samples.reduce((n, s) => n + s.repaginations, 0),
    articleStoreReadsMax: Math.max(0, ...samples.map((s) => s.articleStoreReads)),
    longTaskMaxMs: Math.max(0, ...samples.flatMap((s) => s.longTasksMs)),
  };
}

test("perf: first page turns after opening a book chapter", async ({ page }) => {
  test.skip(test.info().project.name !== "chromium", "desktop profile only");
  test.setTimeout(600_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  const loadBefore = loadavg();
  await installRecorders(page);
  await seedHeavyLibrary(page);
  await seedChapterBook(page);
  await page.setViewportSize({ width: 360, height: 640 });
  // A full reload so every snapshot consumer's first load includes the book.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

  const results: Record<Schedule, Sample[]> = { immediate: [], paced: [] };
  for (let i = 0; i < SAMPLES; i++) {
    for (const schedule of Object.keys(SCHEDULES) as Schedule[]) {
      const chapter = CHAPTER_BOOK_CHAPTERS[i % CHAPTER_BOOK_CHAPTERS.length]!;
      results[schedule].push(await runSample(page, schedule, chapter.id));
    }
  }

  const summary = {
    measuredAt: new Date().toISOString(),
    loadavg: { before: loadBefore, after: loadavg() },
    seed: HEAVY_LIBRARY_DEFAULTS,
    viewport: { width: 360, height: 640 },
    immediate: { ...summarize(results.immediate), samples: results.immediate },
    paced: { ...summarize(results.paced), samples: results.paced },
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "chapter-open-turns.json"), JSON.stringify(summary, null, 2));
  console.log(
    `[chapter-open-turns] load ${loadBefore.map((l) => l.toFixed(2)).join("/")} → ${loadavg()
      .map((l) => l.toFixed(2))
      .join(
        "/",
      )}\n  immediate ${JSON.stringify(summarize(results.immediate))}\n  paced ${JSON.stringify(
      summarize(results.paced),
    )}\n  per-sample (schedule chapter open | turn latency/task … | repag reads): ${[
      ...results.immediate,
      ...results.paced,
    ]
      .map(
        (s) =>
          `${s.schedule} ${s.chapterId} ${s.openMs} | ${s.turns
            .map((t) => `${t.latencyMs}/${t.longestTaskMs}`)
            .join(" ")} | ${s.repaginations} ${s.articleStoreReads}`,
      )
      .join("; ")}`,
  );

  expect(results.immediate).toHaveLength(SAMPLES);
  expect(pageErrors, "no uncaught errors during measurement").toEqual([]);
});
