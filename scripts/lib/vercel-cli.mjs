// scripts/lib/vercel-cli.mjs — run the pinned Vercel CLI with a raised V8
// stack. Shared by the CI deploy jobs (scripts/vercel-cli.mjs) and the
// emergency `npm run deploy:vercel` path (scripts/deploy-vercel.mjs).
//
// Debug session vercel-ingest-500 (fix 2): api/ingest.js is a fully
// self-contained ~16MB esbuild bundle, and @vercel/node's dependency analysis
// recurses proportionally to the bundle — Node's default ~984KB stack
// overflows ("Maximum call stack size exceeded") during the CLI's local
// function collection (empirical: 16MB needs ~4MB stack; 8.9MB minified
// still >984KB). `--stack-size` cannot travel via NODE_OPTIONS (blocked
// flag), so the CLI is spawned directly with the flag. This is also why
// Vercel's cloud builder never builds Lem Reader (ADR 0013): CI runs
// `vercel build` here and deploys the prebuilt output. The CLI itself is
// pinned as an exact devDependency for deterministic deploys.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

export const STACK_SIZE_FLAG = "--stack-size=8000";

function resolveVercelCliEntry() {
  const pkgJsonPath = require.resolve("vercel/package.json");
  const pkg = require("vercel/package.json");
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vercel;
  if (!bin) throw new Error("vercel package exposes no bin");
  return path.join(path.dirname(pkgJsonPath), bin);
}

/**
 * Run `vercel <args…>` with the raised stack, inheriting stdio (so a
 * deployment URL on stdout can be captured by the caller's shell).
 * @param {string[]} args
 * @returns {number} the CLI's exit status
 */
export function runVercel(args) {
  const result = spawnSync(process.execPath, [STACK_SIZE_FLAG, resolveVercelCliEntry(), ...args], {
    stdio: "inherit",
  });
  return result.status ?? (result.signal ? 1 : 0);
}
