import { defineConfig } from "@playwright/test";
import functional from "./playwright.config";
import { readFileSync } from "node:fs";

const chromiumOnlySpecs = JSON.parse(
  readFileSync(new URL("./tests/e2e/pr-coverage.json", import.meta.url), "utf8"),
) as Record<string, string>;

// Chromium runs every functional case. Other engines omit only reviewed
// application-state/API specs; unknown specs remain browser contracts.
export default defineConfig({
  ...functional,
  projects: functional.projects!.map((project) => ({
    ...project,
    ...(project.name === "chromium"
      ? {}
      : {
          // Keep the project's own ignores (the desktop projects drop the
          // phone-lane specs, issue #165); fall back to the shared list.
          testIgnore: [
            ...((project.testIgnore ?? functional.testIgnore) as string[]),
            ...Object.keys(chromiumOnlySpecs).map((path) => `**/${path}`),
          ],
        }),
  })),
});
