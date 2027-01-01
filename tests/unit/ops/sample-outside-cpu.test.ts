// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  cgroupDelta,
  cgroupSeconds,
  hostBusySeconds,
} from "../../../ops/lemcentre-runner/sample-outside-cpu.mjs";

const tool = resolve(import.meta.dirname, "../../../ops/lemcentre-runner/sample-outside-cpu.mjs");

describe("reading the counters", () => {
  test("host busy time leaves out idle and iowait, and counts guest time once", () => {
    // user nice system idle iowait irq softirq steal guest guest_nice
    const stat = "cpu  1000 100 200 90000 5000 10 20 30 900 0\ncpu0 1 1 1 1 1 1 1 1 1 1\n";
    expect(hostBusySeconds(stat)).toBe(13.6);
  });

  test("cgroup time comes from usage_usec", () => {
    expect(cgroupSeconds("usage_usec 2500000\nuser_usec 2000000\n")).toBe(2.5);
  });

  test("a unit that stopped and restarted between readings counts from zero", () => {
    expect(cgroupDelta(10, 14)).toBe(4);
    expect(cgroupDelta(10, 3)).toBe(3);
    expect(cgroupDelta(null, 3)).toBe(3);
    expect(cgroupDelta(10, null)).toBe(0);
  });
});

test.runIf(process.platform === "linux")(
  "samples a real host and closes the file when stopped",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "lem-outside-cpu-"));
    const out = join(dir, "samples.jsonl");
    const child = spawn(process.execPath, [tool, "--out", out, "--interval-ms", "100"]);
    try {
      const lines = () =>
        existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean) : [];
      await expect.poll(() => lines().length, { timeout: 10_000 }).toBeGreaterThan(2);
      const exit = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      expect(await exit).toBe(0);

      const parsed = lines().map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(parsed.pop()).toEqual({ end: expect.any(String) });
      for (const sample of parsed) expect(sample.outsideCores).toBeGreaterThanOrEqual(0);
    } finally {
      child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
