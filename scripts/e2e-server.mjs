#!/usr/bin/env node
// scripts/e2e-server.mjs — the managed e2e server launcher (issue #253).
//
// Playwright's webServer entry runs THIS script instead of raw `vite`. The
// launcher makes server identity and isolation explicit:
//
//   1. It refuses an occupied port in milliseconds with actionable guidance
//      (assertPortAvailable) — Playwright never silently reuses whatever
//      already answers on the port (the prior "unknowingly tested FlowSynth"
//      class of failure).
//   2. It bundles the app and serves the bundle with `vite preview
//      --strictPort` on the configured base URL's port (issue #319). The dev
//      server sends every source file separately, about 373 requests per page
//      load, which took Firefox five seconds under three workers. The bundle is
//      a DEVELOPMENT build: import.meta.env.DEV and React's development checks
//      stay on, so the test hooks and what the specs exercise are unchanged.
//      LEM_E2E_SERVER=dev serves the dev server instead, for the measurement
//      harnesses, which import source modules and compare recorded thresholds.
//   3. It verifies the identity endpoint echoes THIS run's token before the
//      run proceeds, so the URL under test is provably the server we spawned.
//   4. It proxies the child's exit code and lifecycle signals.
//
// playwright.config.ts provides LEM_E2E_BASE and LEM_E2E_TOKEN via
// webServer.env. Run tests through `npx playwright test` / npm scripts —
// not this script directly.
import { assertPortAvailable } from "../tests/e2e/_server-port.mjs";
import {
  E2E_IDENTITY_PATH,
  E2E_READY_MESSAGE,
  isIdentityMatch,
} from "../dev-server/e2e-identity.mjs";

import { spawn, spawnSync } from "node:child_process";

const IDENTITY_TIMEOUT_MS = 25_000; // inside the webServer's budget, after the build
const IDENTITY_POLL_MS = 250;

function fail(message) {
  console.error(message);
  process.exit(2);
}

const base = process.env.LEM_E2E_BASE;
if (!base) {
  fail(
    "✗ scripts/e2e-server.mjs requires LEM_E2E_BASE.\n" +
      "  The managed webServer config sets it. Start tests via `npx playwright test`.",
  );
}
const url = new URL(base);
const port = Number(url.port);
if (!port) {
  fail(`✗ LEM_E2E_BASE must carry an explicit port (got "${base}").`);
}
const token = process.env.LEM_E2E_TOKEN ?? "";
// Vite can resolve localhost to ::1 while Node fetch selects 127.0.0.1
// (notably in Ubuntu containers). Bind the intended loopback explicitly;
// preserve explicit IPv6 URLs, without passing URL brackets to net.listen.
const host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname.replace(/^\[|\]$/g, "");

try {
  await assertPortAvailable(port, host);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const serveArgs = ["--host", host, "--port", String(port), "--strictPort"];
const bundled = process.env.LEM_E2E_SERVER !== "dev";
if (bundled) {
  // One directory per port, so concurrent runs in one checkout never share it.
  const outDir = `.e2e-build/${port}`;
  const build = spawnSync(npm, ["run", "build:e2e", "--silent", "--", "--outDir", outDir], {
    stdio: "inherit",
    // Vite reads import.meta.env.DEV from NODE_ENV, not from --mode.
    env: { ...process.env, NODE_ENV: "development" },
  });
  if (build.status !== 0) {
    fail(`✗ The e2e bundle did not build (code=${build.status} signal=${build.signal}).`);
  }
  serveArgs.push("--outDir", outDir);
}

const child = spawn(npm, ["run", bundled ? "preview" : "dev", "--silent", "--", ...serveArgs], {
  stdio: "inherit",
  env: process.env,
});

child.on("exit", (code, signal) => {
  if (!serverVerified) {
    fail(`✗ The e2e server exited before identity verification (code=${code} signal=${signal}).`);
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on("close", (code) => process.exit(code ?? 0));

let serverVerified = false;
const deadline = Date.now() + IDENTITY_TIMEOUT_MS;
let lastProblem = "no response";

while (Date.now() < deadline) {
  if (child.exitCode !== null || child.signalCode) break; // exit handler reports
  try {
    const response = await fetch(`${url.origin}${E2E_IDENTITY_PATH}`);
    const body = await response.json();
    if (isIdentityMatch(token, body)) {
      serverVerified = true;
      console.log(`${E2E_READY_MESSAGE} on ${base} — this run's server, token confirmed.`);
      break;
    }
    lastProblem = `identity mismatch: ${JSON.stringify(body).slice(0, 200)}`;
  } catch {
    lastProblem = "endpoint not reachable yet";
  }
  await new Promise((resolve) => setTimeout(resolve, IDENTITY_POLL_MS));
}

if (!serverVerified) {
  child.kill("SIGTERM");
  fail(
    `✗ Could not verify the e2e server identity on ${base} within ${IDENTITY_TIMEOUT_MS / 1000}s.\n` +
      `  Last problem: ${lastProblem}\n` +
      `  This run refuses to test a port whose server cannot be proven to be this run's\n` +
      `  (issue #253). If a foreign process holds the port: ss -ltnp 'sport = :${port}'.`,
  );
}
