// Issue #159 — the Vite build plugin that ships Keepbook's service worker.
//
// It builds src/serviceWorker/sw.ts as its own self-contained /sw.js (an
// extra entry chunk in the app build), then, once the whole out dir is
// written — public files (fonts, icons, the manifest) included — it lists
// what to precache (./sw-manifest.mjs) and writes that list and the build
// version into /sw.js. A hand-written worker, not a PWA plugin dependency:
// the worker is ~80 lines and docs/stack.md prefers browser primitives.
//
// The plugin fails the build, loudly, if /sw.js would import another chunk
// (a classic service worker cannot) or if the manifest placeholder is
// missing — a worker with no precache list would install and cache nothing.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";
import { serviceWorkerManifest } from "./sw-manifest.mjs";

const SW_ENTRY = "src/serviceWorker/sw.ts";
const SW_FILE = "sw.js";
const PLACEHOLDER = /(["'`])__KEEPBOOK_SW_MANIFEST__\1/g;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

export function keepbookServiceWorker(): Plugin {
  let outDir = "";
  let root = "";
  return {
    name: "keepbook-service-worker",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      this.emitFile({ type: "chunk", id: resolve(root, SW_ENTRY), fileName: SW_FILE });
    },
    generateBundle(_options, bundle) {
      const sw = bundle[SW_FILE];
      if (sw?.type !== "chunk") {
        this.error(`${SW_FILE} was not emitted as a chunk`);
      }
      if (sw.imports.length > 0 || sw.dynamicImports.length > 0) {
        this.error(
          `${SW_FILE} must be self-contained but imports ${[...sw.imports, ...sw.dynamicImports].join(", ")}`,
        );
      }
    },
    closeBundle() {
      const files = listFiles(outDir).map((path) => ({
        path: relative(outDir, path).split(sep).join("/"),
        bytes: readFileSync(path),
      }));
      const manifest = serviceWorkerManifest(files);
      const swPath = join(outDir, SW_FILE);
      const source = readFileSync(swPath, "utf-8");
      const found = source.match(PLACEHOLDER)?.length ?? 0;
      if (found !== 1) {
        throw new Error(`${SW_FILE}: expected one manifest placeholder, found ${found}`);
      }
      writeFileSync(swPath, source.replace(PLACEHOLDER, JSON.stringify(JSON.stringify(manifest))));
    },
  };
}
