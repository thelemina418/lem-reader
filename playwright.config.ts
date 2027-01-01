import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { BASE } from "./tests/e2e/_base";
import { planWorkers, readAvailableMemoryPct } from "./playwright.workers";
import { E2E_READY_MESSAGE } from "./dev-server/e2e-identity.mjs";

// macOS 27 protects the installed Firefox app-data directory. The bundled
// browser still consults it despite its temporary -profile, hanging at launch.
// Keep CoreFoundation's app-data home disposable and separate from the real
// browser; only Firefox inherits this override (Playwright upstream #42768).
const firefoxAppDataHome = join(tmpdir(), "lem-reader-playwright-firefox");
if (process.platform === "darwin") mkdirSync(firefoxAppDataHome, { recursive: true });

// The quiet-load-aware worker cap reads load once, at config evaluation —
// load at startup is the best predictor of the window a full run lands in.
const [load1min, load5min] = loadavg();
const availableMemoryPct = readAvailableMemoryPct();
const plannedWorkers = planWorkers(cpus().length, load1min, load5min, availableMemoryPct);
// CI logs the decision beside its inputs so the tier thresholds can be
// checked against real runs (worker count alone hides why it was chosen).
// stderr, never stdout: `playwright test --list --reporter=json` consumers
// (scripts/check-e2e-coverage.mjs) parse stdout as JSON.
if (process.env.CI) {
  console.error(
    `[workers] ${plannedWorkers} (cores ${cpus().length}, load ${load1min.toFixed(2)}/${load5min.toFixed(2)}, ` +
      `memory available ${availableMemoryPct ?? "unknown"}%)`,
  );
}

// Issue #165 — the phone/touch lane. Specs under tests/e2e/mobile/ run ONLY
// under the `mobile-chromium` project (a Pixel 7: isMobile + hasTouch, the
// Chromium engine), and the desktop projects ignore them. The lane is scoped
// to those targeted specs, so it adds a handful of cases to the PR gate
// instead of a fourth full-suite pass; scripts/check-e2e-coverage.mjs fails
// if that scope widens. It rides the existing e2e-reference job — no new
// runner or routing (docs/specs/lemcentre-ci-migration.md).
const PHONE_SPECS = "**/mobile/**";
const SHARED_IGNORES = ["**/calibration/**", "**/perf/**", "**/guest-diagnostics-fixture.spec.ts"];
const DESKTOP_IGNORES = [...SHARED_IGNORES, PHONE_SPECS];

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  // calibration/perf run under their own configs; the #279 diagnostics
  // fixture is a deliberately-failing spec that runs ONLY through
  // playwright.diagnostics.config.ts (the browser-guest-diagnostics lane),
  // never in a PR gate.
  testIgnore: SHARED_IGNORES,
  // 13-10 honest-gate repair (the 09-07 starvation class, converged): the
  // default worker count (cores/2 = 5 on the 10-core reference machine)
  // oversubscribes the CPU under ordinary multi-user load (observed load
  // avg 6–10), and late-suite webkit contexts starved on the single Vite
  // dev server's module fetches — page.goto exceeded the 30s test budget
  // on a DIFFERENT moving set of tail specs each full-suite run (two runs,
  // 5 webkit goto-timeouts each, zero code-level failures). Per-spec
  // budget raises cannot converge against a moving target; the scheduling
  // cap removes the oversubscription at the source. The perf harness's
  // ACPT-04 ceilings are UPPER bounds — reduced contention keeps them
  // green (never tighter). Assertions, engines, and spec selection are
  // byte-unchanged; only concurrency drops (≈7m → ≈10m full suite).
  //
  // Issue #185 (quiet-load-aware cap): the 3-worker cap is sized for the
  // shared-machine WORST case, not a quiet box — the best serialized
  // quiet-load gate (2026-10-14 03:26, load 2.89/3.26/6.12) still took
  // 27.0m of wall for ≈4.8k worker-seconds, so the under-ten-minute goal is
  // unreachable at 3 workers. `planWorkers` keeps the loaded cap above and
  // raises to cores/2 (capped at the known-good pre-cap default, 5) only
  // when BOTH the 1- and 5-minute load averages are under 3 at startup —
  // the shape that ran for months before the cap with no starvation on a
  // quiet box. Rationale and the recorded dispatch loads:
  // playwright.workers.ts; the operating points are pinned by
  // tests/unit/worker-cap.test.ts. 2026-11-25: a MODERATE tier (4 workers
  // at both load averages under 6) and a memory guard on both raised tiers
  // — the box is the owner's working machine; see playwright.workers.ts.
  workers: plannedWorkers,
  // The same moving-target starvation class the worker cap above records
  // (full-suite load on the reference machine starves a DIFFERENT handful
  // of tail specs per run — two full runs, six distinct one-off sites,
  // zero code-level failures) converges here instead: the CI gate retries
  // each spec once, so a transient contention blip fails the gate only if
  // it reproduces. A real regression fails both attempts. `trace:
  // "on-first-retry"` keeps every absorbed blip auditable (flaky ≠ silent;
  // Playwright reports the count), and local runs stay retry-free so a
  // developer sees the blip raw.
  retries: process.env.CI ? 1 : 0,
  use: { trace: "on-first-retry" },
  projects: [
    { name: "chromium", testIgnore: DESKTOP_IGNORES, use: { ...devices["Desktop Chrome"] } },
    {
      name: "firefox",
      testIgnore: DESKTOP_IGNORES,
      use: {
        ...devices["Desktop Firefox"],
        ...(process.platform === "darwin"
          ? {
              launchOptions: {
                env: { ...process.env, CFFIXED_USER_HOME: firefoxAppDataHome },
              },
            }
          : {}),
      },
    },
    { name: "webkit", testIgnore: DESKTOP_IGNORES, use: { ...devices["Desktop Safari"] } },
    { name: "mobile-chromium", testMatch: PHONE_SPECS, use: { ...devices["Pixel 7"] } },
  ],
  // Phase 7 (07-06 HYBRID CONTINGENCY + 07-07 Rule 3 blocker fix): the
  // webServer is now a SINGLE entry — the Vite dev server on :5173. The
  // Vite Node dev middleware (vite.config.ts `lem-ingest-dev-middleware`
  // plugin → viteIngestMiddleware) serves POST /api/ingest natively in Node
  // (jsdom/DOMPurify/Readability work in Node), so the SSRF matrix + happy-
  // path e2e target :5173 directly. The previous `wrangler pages dev --port
  // 8788` second entry was REMOVED because wrangler's workerd runtime
  // crashes at startup on the `undici` transitive dep from /functions/*
  // (`ReferenceError: MessagePort is not defined` — the documented 07-01
  // spike verdict). The 07-01 spike regression spec
  // (tests/unit/server/spike-jsdom-workers.spec.ts) skips gracefully when
  // workerd is unreachable, so the regression-lock discipline is preserved
  // (the verdict is locked in 07-01-SUMMARY regardless of the spec's
  // runtime reachability). The functions/api/ingest.ts Pages Function is
  // preserved as the production-future shape (D7-05) per the 07-06
  // HYBRID CONTINGENCY adaptation.
  webServer: [
    {
      // Issue #253 — the managed launcher, not raw vite: scripts/e2e-server.mjs
      // (1) refuses an occupied port explicitly instead of letting Playwright
      // reuse whatever already answers on it (a prior session unknowingly
      // tested a different app this way), (2) bundles the app and serves it
      // with `vite preview --strictPort` on the resolved base's port (issue
      // #319: the dev server's per-file requests made page loads the main cost
      // of the suite), and (3) verifies the server's identity
      // endpoint echoes THIS run's token before any test starts. The default
      // base resolves to a stable per-worktree port (_server-port.mjs), so
      // concurrent worktrees never contend; an explicit LEM_E2E_BASE (CI:
      // 15173) wins verbatim. reuseExistingServer is false EVERYWHERE: a
      // leftover or foreign server on the port is an explicit conflict, never
      // a silent reuse. Wait only for the launcher's verified-identity message:
      // combining `url` and `wait` races the two in Playwright, letting ordinary
      // HTTP readiness bypass the token check.
      command: "node scripts/e2e-server.mjs",
      wait: { stdout: new RegExp(E2E_READY_MESSAGE) },
      reuseExistingServer: false,
      // Covers the bundle as well as the server start.
      timeout: 60_000,
      env: { ...process.env, LEM_E2E_BASE: BASE, LEM_E2E_TOKEN: randomUUID() },
    },
  ],
});
