// tests/e2e/perf/selection-start.harness.spec.ts
// Issue #177 — measure the START of a pointer text selection while the
// previous selection's toolbar is still mounted, against the same start with
// the toolbar already closed. Run with:
//
//   npm run perf:selection-start
//
// Per rep: drag-select a passage (the toolbar mounts on pointer-up), then
// either leave the toolbar up or Escape it, let the page go quiet, and start
// a NEW mouse drag elsewhere. The recorded latency is the main thread's busy
// time for that pointerdown, from its dispatch to the first task after both
// the event's own task (listeners, React's discrete commit, MutationObserver
// callbacks) and the next animation frame (rAF work such as a margin-note
// re-placement, then style/layout). Idle waits for vsync are excluded. React
// commits between pointerdown and that task are counted through a minimal
// devtools-hook shim (dev build only).
//
// Cells: a 50-highlight article (~half noted) in paginated and scrolling
// mode, plus the heavy-library book-length article (heavy-000, ~190
// highlights) in scrolling mode. Optional CPU throttle via
// LEM_PERF_CPU_RATE=4.
//
// Chromium only. Report-only: results land in
// .perf-interaction-tmp/selection-start.json and on stdout; no budget.

import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { BASE } from "../_base";
import { seedHeavyLibrary } from "../_heavyLibrary";
import type { HeavyLibraryOptions } from "../../fixtures/heavyLibrary";

const OUT_DIR = resolve(process.cwd(), ".perf-interaction-tmp");
const REPS = Number(process.env.LEM_PERF_REPS ?? 12);
const CPU_RATE = Number(process.env.LEM_PERF_CPU_RATE ?? 1);

/** One article, ~50 highlights, ~45% noted, short enough that a page holds
 * several highlights. */
const SMALL: HeavyLibraryOptions = {
  articles: 1,
  longArticles: 1,
  paragraphsPerLongArticle: 40,
  highlights: 50,
  noteRatio: 0.45,
  articleNotes: 0,
  readingSessions: 0,
  locations: 0,
};

type Mode = "paginated" | "scrolling";

/** Installed before the app boots: the pointerdown → next-frame probe and a
 * React devtools-hook shim that counts commits. */
async function installProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__selCommits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: () => {
        w.__selCommits = (w.__selCommits as number) + 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
    const log: Array<{
      t0: number;
      start: number;
      commitsAtDown: number;
      sync?: number;
      raf?: number;
      done?: number;
      commits?: number;
    }> = [];
    w.__selLog = log;
    window.addEventListener(
      "pointerdown",
      (e) => {
        const entry: (typeof log)[number] = {
          t0: e.timeStamp,
          start: performance.now(),
          commitsAtDown: w.__selCommits as number,
        };
        log.push(entry);
        // The event's own work (every listener, React's discrete commit,
        // MutationObserver callbacks) ends with its microtasks; the bubbling
        // window listener below runs last and chains past them. (A posted
        // task would not do: after discrete input Chromium runs the next
        // frame first, so a task would also count the idle vsync wait.)
        // The next frame's work (rAF callbacks such as a scheduled
        // re-placement, then style/layout/paint): a message posted from the
        // first rAF callback runs after it.
        requestAnimationFrame(() => {
          entry.raf = performance.now();
          const after = new MessageChannel();
          after.port1.onmessage = () => {
            entry.done = performance.now();
            entry.commits = (w.__selCommits as number) - entry.commitsAtDown;
          };
          after.port2.postMessage(null);
        });
      },
      { capture: true },
    );
    window.addEventListener("pointerdown", () => {
      const entry = log.at(-1)!;
      // React's commit microtask was queued by an earlier listener, and the
      // MutationObserver delivery it triggers is queued during that commit:
      // a three-deep chain runs after both.
      queueMicrotask(() =>
        queueMicrotask(() =>
          queueMicrotask(() => {
            entry.sync = performance.now();
          }),
        ),
      );
    });
  });
}

async function setMode(page: Page, mode: Mode): Promise<void> {
  const toggle = page.getByRole("button", { name: "Paginated reading" });
  if ((await toggle.getAttribute("aria-pressed")) !== String(mode === "paginated")) {
    await page.keyboard.press("m");
    await expect(toggle).toHaveAttribute("aria-pressed", String(mode === "paginated"));
  }
}

/** Drag endpoints for `count` distinct unmarked runs of text on screen. */
async function dragTargets(
  page: Page,
  count: number,
): Promise<Array<{ x0: number; y0: number; x1: number; y1: number }>> {
  return await page.evaluate((count) => {
    const out: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const vh = window.innerHeight;
    // The first match is the live surface (the paged fragment sits inside
    // the article body, so querying both would visit it twice).
    const root = document.querySelector(
      ".page-fragment, .article-body:not(.article-body-measurement)",
    );
    if (!root) return out;
    {
      for (const p of root.querySelectorAll("p")) {
        if (p.closest(".article-body-measurement")) continue;
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (n.parentElement?.closest("mark") || (n.textContent ?? "").length < 60) continue;
          const at = (i: number) => {
            const r = document.createRange();
            r.setStart(n!, i);
            r.setEnd(n!, i + 1);
            return r.getBoundingClientRect();
          };
          const a = at(3);
          const b = at(40);
          if (a.top < 80 || b.bottom > vh - 40 || a.height === 0 || b.height === 0) continue;
          out.push({
            x0: a.left + 1,
            y0: a.top + a.height / 2,
            x1: b.right - 1,
            y1: b.top + b.height / 2,
          });
          break;
        }
        if (out.length >= count) return out;
      }
    }
    return out;
  }, count);
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(250);
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
}

interface Cell {
  latencyMs: number[];
  commits: number[];
}

async function runCell(page: Page, toolbarUp: boolean): Promise<Cell> {
  const targets = await dragTargets(page, 4);
  expect(targets.length, "at least two unmarked drag targets on screen").toBeGreaterThanOrEqual(2);
  const toolbar = page.getByRole("toolbar", { name: "Highlight actions" });
  const drag = async (t: (typeof targets)[number]) => {
    await page.mouse.move(t.x0, t.y0);
    await page.mouse.down();
    await page.mouse.move((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, { steps: 2 });
    await page.mouse.move(t.x1, t.y1, { steps: 2 });
    await page.mouse.up();
  };
  const cell: Cell = { latencyMs: [], commits: [] };
  // Prime: one selection so the first measured rep starts from a toolbar.
  await drag(targets[0]!);
  for (let rep = 0; rep < REPS; rep++) {
    await expect(toolbar).toBeVisible();
    if (!toolbarUp) {
      await page.keyboard.press("Escape");
      await expect(toolbar).toHaveCount(0);
    }
    await settle(page);
    const index = await page.evaluate(
      () => ((window as unknown as Record<string, unknown>).__selLog as unknown[]).length,
    );
    await drag(targets[(rep + 1) % targets.length]!);
    await page.waitForFunction(
      (i) =>
        ((window as unknown as Record<string, unknown>).__selLog as Array<{ done?: number }>)[i]
          ?.done !== undefined,
      index,
    );
    const r = await page.evaluate((i) => {
      const e = (
        (window as unknown as Record<string, unknown>).__selLog as Array<{
          start: number;
          sync: number;
          raf: number;
          done: number;
          commits: number;
        }>
      )[i]!;
      // Main-thread busy time: the event's dispatch (start → its last
      // microtask) plus the next frame (first rAF → the task after it). The
      // idle wait for vsync between them is excluded — it is ~16 ms either
      // way and would hide the difference.
      const latency = e.sync - e.start + (e.done - e.raf);
      return { latency, commits: e.commits };
    }, index);
    cell.latencyMs.push(Math.round(r.latency * 10) / 10);
    cell.commits.push(r.commits);
  }
  await page.keyboard.press("Escape");
  return cell;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

async function openAndMeasure(page: Page, articleId: string, mode: Mode) {
  await page.goto(`${BASE}/#/article/${articleId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await setMode(page, mode);
  if (mode === "paginated") await expect(page.locator(".page-start-heading")).toBeAttached();
  else await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
  const notesOnScreen = await page.locator(".margin-note:not([hidden])").count();
  const up = await runCell(page, true);
  const closed = await runCell(page, false);
  return {
    notesOnScreen,
    toolbarUp: { medianMs: median(up.latencyMs), medianCommits: median(up.commits), ...up },
    closed: {
      medianMs: median(closed.latencyMs),
      medianCommits: median(closed.commits),
      ...closed,
    },
  };
}

// Wide enough that the inline-end margin has room for margin notes.
test.use({ viewport: { width: 1600, height: 1000 } });

test("perf: selection start with the previous toolbar mounted vs closed", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Chromium-only: CPU throttle + dev hook");
  test.skip(test.info().project.name !== "chromium", "desktop profile only");
  test.setTimeout(600_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  const loadBefore = loadavg();

  await installProbe(page);
  if (CPU_RATE > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });
  }

  const small = await seedHeavyLibrary(page, SMALL);
  const smallId = small.articleIds[0]!;
  const results: Record<string, unknown> = {};
  results["paged, 50 hl"] = await openAndMeasure(page, smallId, "paginated");
  results["scroll, 50 hl"] = await openAndMeasure(page, smallId, "scrolling");

  if (process.env.LEM_PERF_SKIP_HEAVY !== "1") {
    const heavy = await seedHeavyLibrary(page);
    results["heavy-000, scroll"] = await openAndMeasure(page, heavy.articleIds[0]!, "scrolling");
  }

  const summary = {
    measuredAt: new Date().toISOString(),
    loadavg: { before: loadBefore, after: loadavg() },
    cpuRate: CPU_RATE,
    reps: REPS,
    results,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "selection-start.json"), JSON.stringify(summary, null, 2));
  const lines = Object.entries(results).map(([name, r]) => {
    const c = r as Awaited<ReturnType<typeof openAndMeasure>>;
    return `  ${name} (notes on screen ${c.notesOnScreen}): toolbar-up ${c.toolbarUp.medianMs} ms / ${c.toolbarUp.medianCommits} commits; closed ${c.closed.medianMs} ms / ${c.closed.medianCommits} commits`;
  });
  console.log(
    `[selection-start] cpu ${CPU_RATE}x, load ${loadBefore.map((l) => l.toFixed(2)).join("/")} → ${loadavg()
      .map((l) => l.toFixed(2))
      .join("/")}\n${lines.join("\n")}`,
  );
  expect(pageErrors, "no uncaught errors during measurement").toEqual([]);
});
