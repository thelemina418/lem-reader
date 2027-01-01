import { defineConfig } from "@playwright/test";
import functional from "./playwright.config";

// Measurement commands select one harness; ordinary e2e excludes both.
export default defineConfig({
  ...functional,
  testIgnore: [],
  testMatch:
    /(?:calibration|library-nav|review-panel|page-turn|selection-start|toc-panel|chapter-open-turns)\.harness\.spec\.ts/,
  // Pinned: measurements must run under the same concurrency wherever they
  // execute, so a quiet box's load-aware functional cap (issue #185) never
  // changes calibration/perf conditions. Comparisons stay like-for-like
  // with the recorded thresholds.
  workers: 3,
  // The dev server, not the functional suite's bundle (issue #319): the
  // calibration harness imports source modules by URL, and the recorded
  // thresholds were measured against it.
  webServer: [functional.webServer!].flat().map((server) => ({
    ...server,
    env: { ...server.env, LEM_E2E_SERVER: "dev" },
  })),
});
