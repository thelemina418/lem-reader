#!/usr/bin/env node
// ops/lemcentre-runner/sample-outside-cpu.mjs — records how much CPU the
// lemcentre host spends on work that is NOT the nightly lane, for as long as
// the lane runs (contract: docs/specs/lemcentre-nightly-linux.md §Contention
// policy). Load average cannot answer that: the guest's own six vCPUs are in
// it, and the launcher reads it only once, as each phase starts.
//
//   node ops/lemcentre-runner/sample-outside-cpu.mjs --out FILE [--interval-ms N]
//
// outside = host busy CPU − the driver plane's cgroup (the guest) − the
// runner's own cgroup, in cores. FILE is JSON Lines: one sample per interval,
// then an `end` line when SIGTERM/SIGINT stops it. record-contention.mjs
// refuses a file without the `end` line, so a sampler that died early can
// never read as a quiet host.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

/** The lane's own work: the guest's driver plane and the Actions runner. */
const LANE_CGROUPS = ["lemcentre-factory.service", "lemcentre-runner.service"];
/** USER_HZ: /proc/stat counts in hundredths of a second. */
const TICKS_PER_SECOND = 100;
/** A cgroup's last counts are lost when its unit stops, so read often. */
const POLL_MS = 1000;

/** Busy CPU seconds since boot, from /proc/stat. Guest time is part of `user`. */
export function hostBusySeconds(stat) {
  const fields = /^cpu +([\d ]+)$/m.exec(stat)?.[1].split(" ").map(Number);
  if (!fields || fields.length < 8) throw new Error("no aggregate cpu line in /proc/stat");
  const [user, nice, system, , , irq, softirq, steal] = fields;
  return (user + nice + system + irq + softirq + steal) / TICKS_PER_SECOND;
}

/** CPU seconds a cgroup has used, from its cpu.stat. */
export function cgroupSeconds(cpuStat) {
  const usec = /^usage_usec (\d+)$/m.exec(cpuStat)?.[1];
  if (usec === undefined) throw new Error("no usage_usec line in cpu.stat");
  return Number(usec) / 1e6;
}

/**
 * CPU seconds a cgroup used between two readings. `null` means the cgroup did
 * not exist: the driver plane's unit stops between phases and restarts from 0.
 */
export function cgroupDelta(before, after) {
  if (after === null) return 0;
  return before === null || after < before ? after : after - before;
}

function readLane() {
  return LANE_CGROUPS.map((unit) => {
    let text;
    try {
      text = readFileSync(`/sys/fs/cgroup/system.slice/${unit}/cpu.stat`, "utf8");
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENODEV") return null;
      throw error;
    }
    return cgroupSeconds(text);
  });
}

function read() {
  const lane = readLane();
  return {
    at: Date.now(),
    clock: performance.now(),
    host: hostBusySeconds(readFileSync("/proc/stat", "utf8")),
    lane,
  };
}

function main(argv) {
  let out;
  let intervalMs = 10_000;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out") out = argv[(i += 1)];
    else if (argv[i] === "--interval-ms") intervalMs = Number(argv[(i += 1)]);
    else out = undefined;
  }
  if (!out || !(intervalMs > 0)) {
    console.error("usage: sample-outside-cpu.mjs --out FILE [--interval-ms N]");
    process.exit(2);
  }

  let previous = read();
  let start = previous;
  let laneSeconds = 0;
  writeFileSync(out, "");
  const write = (line) => appendFileSync(out, `${JSON.stringify(line)}\n`);

  const poll = () => {
    const now = read();
    now.lane.forEach((after, i) => {
      laneSeconds += cgroupDelta(previous.lane[i], after);
    });
    previous = now;
  };
  const flush = () => {
    const seconds = (previous.clock - start.clock) / 1000;
    if (seconds <= 0) return;
    const hostCores = (previous.host - start.host) / seconds;
    const laneCores = laneSeconds / seconds;
    write({
      from: new Date(start.at).toISOString(),
      to: new Date(previous.at).toISOString(),
      hostCores: Number(hostCores.toFixed(2)),
      laneCores: Number(laneCores.toFixed(2)),
      // The two counters tick apart, so an idle host can land just under 0.
      outsideCores: Number(Math.max(0, hostCores - laneCores).toFixed(2)),
    });
    start = previous;
    laneSeconds = 0;
  };

  setInterval(
    () => {
      poll();
      if (previous.clock - start.clock >= intervalMs) flush();
    },
    Math.min(POLL_MS, intervalMs),
  );
  const stop = () => {
    poll();
    flush();
    write({ end: new Date(previous.at).toISOString() });
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
