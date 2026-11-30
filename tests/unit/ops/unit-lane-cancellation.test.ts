// tests/unit/ops/unit-lane-cancellation.test.ts
// lem-reader #109 — the factory-validation (unit) lane's cancellation path.
//
// Both wrappers are EXECUTED against fakes: a test-local copy with the
// trusted control-plane constants rewritten to temp dirs and the
// root-ownership / pinned-revision boundary checks removed (they need a
// root-owned pin and checkout; verify-boundary.sh covers them on the host).
// Everything else, including the signal and cancel handling under test, is
// the reviewed source verbatim.
//   - factory-validate (runner side): INT/TERM or the whole-wait deadline
//     writes <id>.cancel and exits 5, without waiting out a poll interval.
//   - factory-validate-inner (driver side): a cancel marker stops the
//     harness's process group with SIGINT, so a harness that started its
//     guest in a separate session (as run.py does) runs its teardown; the
//     lease is released and the wrapper exits 5.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const runnerDir = resolve(import.meta.dirname, "..", "..", "..", "ops", "lemcentre-runner");
const HEAD = "a".repeat(40);

const roots: string[] = [];
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "lem-unit-cancel-"));
  roots.push(root);
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The reviewed wrapper with constants swapped and the boundary checks
 * (from the root check through the tracked-changes refusal) replaced by a
 * fixed harness revision. */
function testCopy(name: string, swaps: Record<string, string>, dest: string): string {
  let text = readFileSync(join(runnerDir, name), "utf8");
  const boundary = /^\[ "\$\(id -u\)" != 0 \][\s\S]*?has tracked changes[^\n]*\n/m;
  if (!boundary.test(text)) throw new Error(`boundary checks not found in ${name}`);
  text = text.replace(boundary, 'ACTUAL="test-rev"\n');
  for (const [constant, value] of Object.entries(swaps)) {
    const line = new RegExp(`^${constant}=.*$`, "m");
    if (!line.test(text)) throw new Error(`${constant} not found in ${name}`);
    text = text.replace(line, `${constant}=${JSON.stringify(value)}`);
  }
  const path = join(dest, name);
  writeFileSync(path, text, { mode: 0o755 });
  return path;
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((done) => setTimeout(done, 50));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function exited(child: ReturnType<typeof spawn>) {
  const output = { stderr: "" };
  child.stderr?.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
  const code = new Promise<number | null>((done) => child.on("exit", (status) => done(status)));
  return { code, output };
}

describe("factory-validate (runner side) requests cancellation", () => {
  function setup(deadlineSeconds = 5580, pollSeconds = 10) {
    const base = makeRoot();
    const spool = join(base, "spool");
    const checkout = join(base, "checkout");
    mkdirSync(spool);
    mkdirSync(checkout);
    const wrapper = testCopy(
      "factory-validate",
      {
        JOBS: spool,
        DEADLINE_SECONDS: String(deadlineSeconds),
        POLL_SECONDS: String(pollSeconds),
      },
      base,
    );
    return { spool, checkout, wrapper };
  }

  const job = (spool: string) => readdirSync(spool).find((name) => name.endsWith(".job"));

  test.each(["SIGTERM", "SIGINT"] as const)(
    "%s writes this envelope's cancel marker and exits 5 promptly",
    async (signal) => {
      const { spool, checkout, wrapper } = setup();
      const child = spawn("bash", [wrapper, HEAD, checkout], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      const { code, output } = exited(child);
      await until(() => job(spool) !== undefined);
      const id = job(spool)!.slice(0, -".job".length);
      const sent = Date.now();
      child.kill(signal);
      expect(await code).toBe(5);
      // Not after the 10 s poll interval: the wait is interruptible.
      expect(Date.now() - sent).toBeLessThan(5_000);
      expect(existsSync(join(spool, `${id}.cancel`))).toBe(true);
      expect(output.stderr).toMatch(/interrupted; cancellation requested \(exit 5\)/);
    },
  );

  test(
    "an expired whole-wait deadline also marks the envelope cancelled",
    { timeout: 30_000 },
    () => {
      const { spool, checkout, wrapper } = setup(1, 1);
      const run = spawnSync("bash", [wrapper, HEAD, checkout], {
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(run.status).toBe(5);
      const markers = readdirSync(spool).filter((name) => name.endsWith(".cancel"));
      expect(markers).toHaveLength(1);
      expect(run.stderr).toMatch(/did not return a verdict/);
      expect(run.stderr).toMatch(/wrapper deadline; cancellation requested/);
    },
  );

  test("a verdict still ends the wait with its exit code", async () => {
    const { spool, checkout, wrapper } = setup();
    const child = spawn("bash", [wrapper, HEAD, checkout], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const { code } = exited(child);
    await until(() => job(spool) !== undefined);
    const id = job(spool)!.slice(0, -".job".length);
    writeFileSync(join(spool, `${id}.result`), '{"exit": 2}\n');
    expect(await code).toBe(2);
    expect(existsSync(join(spool, `${id}.cancel`))).toBe(false);
  }, 30_000);
});

describe("factory-validate-inner (driver side) honours the cancel marker", () => {
  function setup() {
    const base = makeRoot();
    const ciDir = join(base, "ci");
    const fleet = join(base, "fleet");
    const scratch = join(base, "scratch");
    const checkout = join(base, "checkout");
    for (const dir of [ciDir, join(fleet, "proof", "f4a"), scratch, checkout]) {
      mkdirSync(dir, { recursive: true });
    }
    const files = {
      marker: join(base, "job.cancel"),
      ready: join(base, "harness-ready"),
      guestPid: join(base, "guest.pid"),
      tornDown: join(base, "torn-down"),
      harnessExit: join(base, "harness.exit"),
      holderPid: join(base, "holder.pid"),
    };
    // The lease holder: `acquire --hold --json` prints its record, then holds
    // until its stdin closes or it is signalled (the wrapper does both).
    const node = join(base, "node");
    writeFileSync(
      node,
      `#!/usr/bin/env python3
import json, sys
import os
open(${JSON.stringify(files.holderPid)}, "w").write(str(os.getpid()))
print(json.dumps({"owner": "test"}), flush=True)
sys.stdin.read()
`,
    );
    chmodSync(node, 0o755);
    writeFileSync(join(ciDir, "heavy-lease.mjs"), "");
    // The harness: like run.py, it starts its guest in a separate session
    // and kills it in `finally`; SIGKILL to the harness alone would orphan it.
    writeFileSync(
      join(fleet, "proof", "f4a", "ci_validate.py"),
      `import os, signal, subprocess
exit_file = ${JSON.stringify(files.harnessExit)}
if os.path.exists(exit_file):
    raise SystemExit(int(open(exit_file).read()))
guest = subprocess.Popen(["sleep", "300"], start_new_session=True)
open(${JSON.stringify(files.guestPid)}, "w").write(str(guest.pid))
open(${JSON.stringify(files.ready)}, "w").close()
try:
    guest.wait()
finally:
    os.killpg(guest.pid, signal.SIGKILL)
    guest.wait()
    open(${JSON.stringify(files.tornDown)}, "w").close()
`,
    );
    const inner = testCopy(
      "factory-validate-inner",
      {
        CI_DIR: ciDir,
        FLEET: fleet,
        SCRATCH: scratch,
        NODE: node,
        HEAVY_LEASE_DIR: join(base, "lease"),
        HARNESS_STOP_SECONDS: "10",
      },
      base,
    );
    return { inner, checkout, files };
  }

  test("a marker during the run stops the harness group, tears the guest down, releases the lease", async () => {
    const { inner, checkout, files } = setup();
    const child = spawn("bash", [inner, HEAD, checkout, "--cancel-file", files.marker], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const { code, output } = exited(child);
    await until(() => existsSync(files.ready));
    const guest = Number(readFileSync(files.guestPid, "utf8"));
    expect(alive(guest)).toBe(true);

    writeFileSync(files.marker, "");
    expect(await code).toBe(5);
    expect(existsSync(files.tornDown), "harness teardown ran (SIGINT, not SIGKILL)").toBe(true);
    expect(alive(guest)).toBe(false);
    expect(alive(Number(readFileSync(files.holderPid, "utf8")))).toBe(false);
    expect(output.stderr).toMatch(/harness stopped after cancellation \(exit 5\)/);
  }, 30_000);

  test("a marker present before the run never takes the lease or starts the harness", () => {
    const { inner, checkout, files } = setup();
    writeFileSync(files.marker, "");
    const run = spawnSync("bash", [inner, HEAD, checkout, "--cancel-file", files.marker], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status).toBe(5);
    expect(existsSync(files.holderPid)).toBe(false);
    expect(existsSync(files.ready)).toBe(false);
    expect(run.stderr).toMatch(/cancelled before the lease was taken/);
  });

  test.each([0, 2, 3])("without a marker the harness verdict %i passes through", (verdict) => {
    const { inner, checkout, files } = setup();
    writeFileSync(files.harnessExit, String(verdict));
    const run = spawnSync("bash", [inner, HEAD, checkout, "--cancel-file", files.marker], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status, run.stderr).toBe(verdict);
    expect(alive(Number(readFileSync(files.holderPid, "utf8")))).toBe(false);
  });

  test("the legacy argument list (no --cancel-file) still runs", () => {
    const { inner, checkout, files } = setup();
    writeFileSync(files.harnessExit, "0");
    const run = spawnSync("bash", [inner, HEAD, checkout], { encoding: "utf8", timeout: 30_000 });
    expect(run.status, run.stderr).toBe(0);
  });
});
