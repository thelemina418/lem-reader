import { defineConfig, devices } from "@playwright/test";
import functional from "./playwright.config";
import { BASE } from "./tests/e2e/_base";

const port = new URL(BASE).port;

// `npm run perf` measures the bundle readers download, not the dev server: a
// dev page load is hundreds of unbundled module requests, so its time tracks
// the module count, and a throttled one takes over a minute. `--mode perf` is
// the production build plus the one readiness hook the harness reads
// (useMeasurement.ts).
export default defineConfig({
  ...functional,
  testIgnore: [],
  testMatch: /\/perf\.harness\.spec\.ts/,
  // Pinned, like playwright.measurements.config.ts: every run measures under
  // the same concurrency.
  workers: 3,
  // A retry would hide a slow run.
  retries: 0,
  projects: [
    ...functional.projects!.filter((p) => ["chromium", "firefox", "webkit"].includes(p.name!)),
    { name: "chromium-throttled-mobile", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    command: `npx vite build --mode perf --outDir .perf-build && npx vite preview --outDir .perf-build --host localhost --port ${port} --strictPort`,
    url: BASE,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
