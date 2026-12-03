// tests/unit/vitest-worker-cap.test.ts
// Issue #135 — the unit suite's load-aware worker cap. vitest.config.ts asks
// `planVitestWorkers` for `maxWorkers` at startup. The load thresholds are
// the Playwright planner's (playwright.workers.ts), so "quiet", "moderate"
// and "loaded" mean the same box state for both runners; only the worker
// counts differ (unit files are lighter than e2e contexts).
//
// Triage evidence (lemcentre, 12 cores): at load 11–12 Vitest's default
// cores−1 = 11 workers took the box from 11 to 24 and 3–5 tests timed out.
import { describe, expect, test } from "vitest";
import { MODERATE_LOAD_THRESHOLD, QUIET_LOAD_THRESHOLD } from "../../playwright.workers";
import { configuredMaxWorkers, planVitestWorkers } from "../../vitest.workers";

describe("planVitestWorkers — the unit suite's load-aware cap", () => {
  test("a quiet box keeps Vitest's own run-mode default (cores − 1)", () => {
    expect(planVitestWorkers(12, 0.28, 0.8)).toBe(11);
    expect(planVitestWorkers(10, 2.3, 2.1)).toBe(9);
  });

  test("a loaded box (either average at/above 6) drops to a quarter of the cores, at least 2", () => {
    // The #135 triage loads on lemcentre.
    expect(planVitestWorkers(12, 11.4, 9.8)).toBe(3);
    expect(planVitestWorkers(12, 24.0, 20.0)).toBe(3);
    // A busy 5-min tail is still loaded even if the 1-min dipped.
    expect(planVitestWorkers(12, 4.0, 7.5)).toBe(3);
    expect(planVitestWorkers(12, MODERATE_LOAD_THRESHOLD, 1.0)).toBe(3);
    expect(planVitestWorkers(4, 12.0, 12.0)).toBe(2);
  });

  test("a moderate box (both averages under 6, not quiet) runs half the cores", () => {
    expect(planVitestWorkers(12, 4.5, 5.2)).toBe(6);
    // Settling window: 1-min quiet but the 5-min still at the quiet threshold.
    expect(planVitestWorkers(12, 2.89, 3.26)).toBe(6);
    expect(planVitestWorkers(12, QUIET_LOAD_THRESHOLD, 1.0)).toBe(6);
  });

  test("the cores − 1 ceiling beats every floor: tiny boxes get one worker", () => {
    expect(planVitestWorkers(1, 0.1, 0.1)).toBe(1);
    expect(planVitestWorkers(2, 4.0, 4.0)).toBe(1);
    expect(planVitestWorkers(2, 9.0, 9.0)).toBe(1);
  });
});

describe("configuredMaxWorkers — an explicit choice always wins", () => {
  const loaded = { cores: 12, load1min: 11.4, load5min: 9.8 };

  test("with no explicit choice the config applies the plan", () => {
    expect(configuredMaxWorkers({ ...loaded, argv: ["--run"], env: {} })).toBe(3);
    expect(
      configuredMaxWorkers({ ...loaded, argv: ["--run", "tests/unit/a.test.ts"], env: {} }),
    ).toBe(3);
  });

  test.each([
    [["--run", "--maxWorkers=8"]],
    [["--run", "--maxWorkers", "8"]],
    [["--max-workers=50%"]],
    [["--no-file-parallelism"]],
    [["--fileParallelism=false"]],
    [["--pool=forks"]],
    [["--pool", "threads"]],
  ])("CLI %j leaves maxWorkers to Vitest (undefined)", (argv) => {
    expect(configuredMaxWorkers({ ...loaded, argv, env: {} })).toBeUndefined();
  });

  test("VITEST_MAX_WORKERS in the environment also wins", () => {
    expect(
      configuredMaxWorkers({ ...loaded, argv: ["--run"], env: { VITEST_MAX_WORKERS: "2" } }),
    ).toBeUndefined();
  });

  test("a test path that merely mentions 'pool' is not an override", () => {
    expect(
      configuredMaxWorkers({ ...loaded, argv: ["--run", "tests/unit/pool.test.ts"], env: {} }),
    ).toBe(3);
  });
});
