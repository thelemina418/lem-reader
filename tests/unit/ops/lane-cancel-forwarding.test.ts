import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";

// Every lemcentre lane whose trusted launcher waits on a driver-plane verdict.
// `output` lanes record the launcher exit for later steps; the smoke and
// factory-validation lanes exit with it.
const lanes = [
  { workflow: "browser-guest-diagnostics.yml", launcher: "browser-diagnostics", output: true },
  { workflow: "e2e-linux-shadow.yml", launcher: "browser-suite", output: true },
  { workflow: "nightly-linux-shadow.yml", launcher: "browser-nightly", output: true },
  { workflow: "browser-guest-smoke.yml", launcher: "browser-smoke", output: false },
  { workflow: "factory-validation.yml", launcher: "factory-validate", output: false },
] as const;

function launchStep(workflow: string, launcher: string, fake: string): string {
  const path = resolve(import.meta.dirname, "../../../.github/workflows", workflow);
  const installed = `/usr/local/libexec/factory-ci/${launcher}`;
  const body = readFileSync(path, "utf8").match(
    /^ {8}id: launch\n[\s\S]*?^ {8}run: \|\n((?:^ {10}[^\n]*\n)+)/m,
  )?.[1];
  if (!body?.includes(installed)) throw new Error(`missing ${launcher} launch step in ${workflow}`);
  return body.replace(/^ {10}/gm, "").replace(installed, fake);
}

function stepEnv(dir: string, extra: Record<string, string> = {}) {
  return {
    ...process.env,
    HEAD_SHA: "a".repeat(40),
    SHARD: "1/3",
    GITHUB_WORKSPACE: dir,
    GITHUB_OUTPUT: join(dir, "output"),
    ...extra,
  };
}

function stopFixture(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

describe.each(lanes)("$workflow", ({ workflow, launcher, output }) => {
  // Actions first signals the step shell, not the launcher's process group.
  // The launcher is a real subprocess here; a signal handler stands in for its
  // public cancellation behavior (request a cancel marker, then exit 5).
  test.each(["SIGINT", "SIGTERM"] as const)(
    `the launch step forwards %s to ${launcher}`,
    async (signal) => {
      const dir = mkdtempSync(join(tmpdir(), "lem-lane-cancel-"));
      const fake = join(dir, "launcher");
      const ready = join(dir, "ready");
      const cancelled = join(dir, "cancelled");
      writeFileSync(
        fake,
        `#!/usr/bin/env python3
from pathlib import Path
import os
import signal

def cancel(*_):
    Path(os.environ['CANCELLED']).touch()
    raise SystemExit(5)

signal.signal(signal.SIGTERM, cancel)
Path(os.environ['READY']).touch()
while True:
    signal.pause()
`,
        { mode: 0o755 },
      );
      const child = spawn("bash", ["-e", "-c", launchStep(workflow, launcher, fake)], {
        detached: true,
        env: stepEnv(dir, { READY: ready, CANCELLED: cancelled }),
        stdio: "ignore",
      });
      const exit = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      try {
        await expect.poll(() => existsSync(ready), { timeout: 2000 }).toBe(true);
        expect(child.kill(signal)).toBe(true);
        await expect.poll(() => existsSync(cancelled), { timeout: 1500 }).toBe(true);
        await expect.poll(() => child.exitCode, { timeout: 1500 }).toBe(130);
        expect(existsSync(join(dir, "output"))).toBe(false);
      } finally {
        if (child.pid) stopFixture(child.pid);
        await exit;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // Forwarding cancellation must not change the workflow's ordinary verdict.
  test.each([0, 2, 5])("preserves a normal launcher exit of %s", (code) => {
    const dir = mkdtempSync(join(tmpdir(), "lem-lane-exit-"));
    try {
      const fake = join(dir, "launcher");
      writeFileSync(fake, `#!/usr/bin/env bash\nexit ${code}\n`, { mode: 0o755 });
      const step = spawnSync("bash", ["-e", "-c", launchStep(workflow, launcher, fake)], {
        env: stepEnv(dir),
      });
      if (output) {
        expect(step.status).toBe(0);
        expect(readFileSync(join(dir, "output"), "utf8")).toBe(`exit=${code}\n`);
      } else {
        expect(step.status).toBe(code);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
