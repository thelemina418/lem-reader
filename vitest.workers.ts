// vitest.workers.ts
// Issue #135 — the unit suite's load-aware worker cap.
//
// lemcentre is shared by concurrent agent sessions. Vitest's run-mode
// default (cores − 1 workers) is right on a quiet box, but on a loaded one it
// roughly doubled the load during triage (11 → 24 on 12 cores) and starved
// jsdom component tests past their wait budgets. vitest.config.ts asks
// `configuredMaxWorkers` once at startup, mirroring how playwright.config.ts
// asks `planWorkers`.
//
// The LOAD THRESHOLDS are the Playwright planner's — imported, not copied —
// so "quiet", "moderate" and "loaded" name the same box state for both
// runners and docs/agents/test-discipline.md can state one number (≈6).
// Only the worker counts differ, because a unit file is far lighter than a
// browser context:
//
//   - QUIET (both 1- and 5-min averages < 3): cores − 1, Vitest's own
//     run-mode default, so quiet wall time is unchanged.
//   - MODERATE (both < 6, not quiet): half the cores.
//   - LOADED (either ≥ 6): a quarter of the cores, at least 2.
//
// No memory guard (unlike Playwright): unit workers are small and the issue
// scopes the decision to (cores, load1, load5).
//
// An explicit choice always wins: a CLI `--maxWorkers` / `--pool` /
// `--no-file-parallelism`, or the `VITEST_MAX_WORKERS` env var, makes the
// config leave `maxWorkers` unset so Vitest resolves it exactly as before.

import { MODERATE_LOAD_THRESHOLD, QUIET_LOAD_THRESHOLD } from "./playwright.workers";

/** Worker count for the unit suite given the host's cores and load averages. */
export function planVitestWorkers(cores: number, load1min: number, load5min: number): number {
  const all = Math.max(1, cores - 1);
  const quiet = load1min < QUIET_LOAD_THRESHOLD && load5min < QUIET_LOAD_THRESHOLD;
  if (quiet) return all;
  const moderate = load1min < MODERATE_LOAD_THRESHOLD && load5min < MODERATE_LOAD_THRESHOLD;
  if (moderate) return Math.min(all, Math.max(1, Math.floor(cores / 2)));
  return Math.min(all, Math.max(2, Math.floor(cores / 4)));
}

const OVERRIDE_FLAGS = [
  "--maxWorkers",
  "--max-workers",
  "--pool",
  "--fileParallelism",
  "--file-parallelism",
  "--no-file-parallelism",
  "--no-fileParallelism",
];

function isOverrideFlag(arg: string): boolean {
  return OVERRIDE_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`));
}

/**
 * The `maxWorkers` value vitest.config.ts should set, or `undefined` when the
 * invocation made an explicit worker/pool choice that Vitest must honour.
 */
export function configuredMaxWorkers(input: {
  cores: number;
  load1min: number;
  load5min: number;
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
}): number | undefined {
  if (input.env.VITEST_MAX_WORKERS) return undefined;
  if (input.argv.some(isOverrideFlag)) return undefined;
  return planVitestWorkers(input.cores, input.load1min, input.load5min);
}
