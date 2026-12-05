import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { availableParallelism, loadavg } from "node:os";
import { configuredMaxWorkers } from "./vitest.workers";
import { checkNodeRuntime, renderPreflightFailure } from "./scripts/lib/runtime.mjs";
// The runtime gate for direct `npx vitest` runs, which skip the npm scripts'
// scripts/preflight.mjs. Same contract, same message (docs/setup.md).
const runtimeFailure = renderPreflightFailure(checkNodeRuntime(process.version));
if (runtimeFailure)
    throw new Error(`\n${runtimeFailure}`);
// Issue #135 — the shared box under load. The worker cap reads load once, at
// config evaluation (vitest.workers.ts; thresholds shared with
// playwright.workers.ts). An explicit `--maxWorkers` / `--pool` /
// `--no-file-parallelism` / VITEST_MAX_WORKERS leaves it to Vitest. Root-level
// `maxWorkers` governs every project (Vitest 4 resolves a project's workers
// from the root config when the project sets none).
const [load1min, load5min] = loadavg();
const maxWorkers = configuredMaxWorkers({
    cores: availableParallelism(),
    load1min,
    load5min,
    argv: process.argv,
    env: process.env,
});
// Issue #135 — the one place the per-test timeout is raised. Vitest's 5 s
// default failed load-only (no test checks elapsed time) at load 20–25.
// Inline projects do not inherit root `test` options without
// `extends: true`, so both projects spread this shared block. Tests that
// deliberately need more keep their own, higher override. Testing Library's
// async wait is raised in the same spirit in tests/setup.ts.
const shared = {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    testTimeout: 15000,
};
// Phase 7 extends Vitest into a workspace (Vitest 4 `test.projects` form) so
// the new `/server` pipeline code (jsdom + isomorphic-dompurify +
// @mozilla/readability + node:dns) runs under the same Vitest runner as the
// v1.0 unit suite, in a dedicated `server` project. Both projects share the
// `shared` block above (jsdom env + globals + setupFiles + testTimeout); they
// differ only in their `include` globs
// (RESEARCH.md §Validation Architecture L996; 07-PATTERNS.md §vitest.config.ts
// L427-444).
//
// jsdom is NOT authoritative for layout (STACK.md "What NOT to Use"). Layout /
// reading-order / focus assertions still run in Playwright, not here. The
// `/server` project uses jsdom only as the DOM substrate for the extraction +
// sanitize unit tests (mirroring how jsdom is used in production via
// isomorphic-dompurify).
export default defineConfig({
    plugins: [react()],
    test: {
        ...(maxWorkers === undefined ? {} : { maxWorkers }),
        projects: [
            // Project 1 — the v1.0 unit + component suite. Excludes the new
            // tests/unit/server/** specs (owned by the `server` project below) and
            // the Playwright e2e tree.
            {
                test: {
                    name: "unit",
                    ...shared,
                    include: [
                        "tests/unit/**/*.test.ts",
                        "tests/unit/**/*.test.tsx",
                        // Phase 20 (20-03): the `*.spec.ts` arm picks up
                        // tests/unit/persistence/assets-cascade.spec.ts — the `unit`
                        // project excluded tests/unit/server/** wholesale below, so
                        // without this arm the spec would match NEITHER project and
                        // silently never run (the 11-06 harness precedent).
                        "tests/unit/**/*.spec.ts",
                        "tests/component/**/*.test.tsx",
                    ],
                    exclude: ["tests/unit/server/**", "tests/e2e", "node_modules"],
                },
            },
            // Project 2 — the Phase 7 `/server` pipeline specs (mXSS, extraction,
            // normalization, confidence, slugify, spike) + the Phase 11 calibration
            // harness tests. Same jsdom env + globals + setupFiles; includes only
            // tests/unit/server/**. The `*.test.ts` arm (11-06) picks up the
            // calibration harness behavior table — the `unit` project excludes
            // tests/unit/server/** wholesale, so without this arm the harness spec
            // would match NEITHER project and silently never run.
            {
                test: {
                    name: "server",
                    ...shared,
                    include: ["tests/unit/server/**/*.spec.ts", "tests/unit/server/**/*.test.ts"],
                    exclude: ["tests/e2e", "node_modules"],
                },
            },
        ],
    },
});
