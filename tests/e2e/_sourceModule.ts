// tests/e2e/_sourceModule.ts
// Browser tests are served a bundle, so a spec can't import an app module by
// its source URL (issue #319). This bundles the one module and puts its exports
// on a window global, so the spec still runs the app's own code in the page.
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { build } from "vite";

const repoRoot = resolve(import.meta.dirname, "../..");

export async function addSourceModule(page: Page, path: string, global: string): Promise<void> {
  const result = await build({
    configFile: false,
    root: repoRoot,
    publicDir: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: { entry: resolve(repoRoot, path), name: global, formats: ["iife"] },
    },
  });
  const [bundle] = [result].flat();
  if (!bundle || !("output" in bundle)) throw new Error(`addSourceModule: ${path} did not build`);
  await page.addScriptTag({ content: bundle.output[0].code });
}
