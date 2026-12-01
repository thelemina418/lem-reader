#!/usr/bin/env node
// Issue #101 (spec #100) — attribute a Chromium performance trace's LONG
// TASKS to the JavaScript that ran inside them. Reusable by #102/#103.
//
//   node tests/e2e/perf/trace-attribution.mjs <trace.json> [--min=50] [--top=15]
//
// For every main-thread task longer than --min ms, prints its duration and
// the --top functions by SELF time and by INCLUSIVE time, from the V8 CPU
// profile samples recorded inside the task window (the trace must include
// the "disabled-by-default-v8.cpu_profiler" category — the library-nav
// harness records it). Function labels are `name (file:line)`; src/ paths
// are shortened.

import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: trace-attribution.mjs <trace.json> [--min=50] [--top=15]");
  process.exit(2);
}
const opt = (name, dflt) =>
  Number(args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt);
const MIN_MS = opt("min", 50);
const TOP = opt("top", 15);

const raw = JSON.parse(readFileSync(file, "utf8"));
const events = Array.isArray(raw) ? raw : raw.traceEvents;

// The renderer main thread: the thread named CrRendererMain that ran the most tasks.
const mainThreads = events
  .filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain")
  .map((e) => `${e.pid}:${e.tid}`);
const taskCount = new Map();
for (const e of events) {
  if (e.name !== "RunTask" || e.ph !== "X") continue;
  const key = `${e.pid}:${e.tid}`;
  if (mainThreads.includes(key)) taskCount.set(key, (taskCount.get(key) ?? 0) + 1);
}
const main = [...taskCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
if (!main) {
  console.error("no CrRendererMain RunTask events in trace");
  process.exit(1);
}
const [mainPid, mainTid] = main.split(":").map(Number);

const tasks = events
  .filter(
    (e) =>
      e.name === "RunTask" &&
      e.ph === "X" &&
      e.pid === mainPid &&
      e.tid === mainTid &&
      e.dur / 1000 > MIN_MS,
  )
  .sort((a, b) => a.ts - b.ts);

// Rebuild the CPU profile(s): nodes + (timestamp, nodeId) samples.
const nodes = new Map();
const samples = [];
const profiles = new Map();
for (const e of events) {
  if (e.name === "Profile" && e.pid === mainPid) profiles.set(e.id, { t: e.args.data.startTime });
}
for (const e of events) {
  if (e.name !== "ProfileChunk" || e.pid !== mainPid) continue;
  const p = profiles.get(e.id);
  if (!p) continue;
  const cpu = e.args.data.cpuProfile ?? {};
  for (const n of cpu.nodes ?? [])
    nodes.set(`${e.id}:${n.id}`, {
      ...n,
      key: `${e.id}:${n.id}`,
      pkey: n.parent === undefined ? undefined : `${e.id}:${n.parent}`,
    });
  const deltas = e.args.data.timeDeltas ?? [];
  (cpu.samples ?? []).forEach((id, i) => {
    p.t += deltas[i] ?? 0;
    samples.push({ ts: p.t, node: `${e.id}:${id}` });
  });
}
// Parent links may arrive only on the child's chunk; also index by parent field.
for (const n of nodes.values()) {
  if (n.pkey === undefined && n.parent !== undefined) n.pkey = n.key.split(":")[0] + ":" + n.parent;
}

const label = (n) => {
  const cf = n.callFrame ?? {};
  const name = cf.functionName || "(anonymous)";
  if (!cf.url) return name;
  const path = cf.url.replace(/^.*?\/(src|node_modules)\//, "$1/").replace(/\?.*$/, "");
  return `${name} (${path}:${(cf.lineNumber ?? 0) + 1})`;
};

console.log(`trace: ${file}`);
console.log(
  `main thread ${main}; ${tasks.length} task(s) > ${MIN_MS} ms; ${samples.length} CPU samples\n`,
);
for (const task of tasks) {
  const start = task.ts;
  const end = task.ts + task.dur;
  const inside = samples.filter((s) => s.ts >= start && s.ts <= end);
  const self = new Map();
  const incl = new Map();
  for (const s of inside) {
    const leaf = nodes.get(s.node);
    if (!leaf) continue;
    const l = label(leaf);
    self.set(l, (self.get(l) ?? 0) + 1);
    const seen = new Set();
    for (let n = leaf; n; n = nodes.get(n.pkey)) {
      const ln = label(n);
      if (seen.has(ln)) continue;
      seen.add(ln);
      incl.set(ln, (incl.get(ln) ?? 0) + 1);
    }
  }
  const total = inside.length || 1;
  const fmt = (m) =>
    [...m.entries()]
      .filter(([l]) => !/^\((root|program|idle)\)$/.test(l))
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP)
      .map(([l, c]) => `    ${((100 * c) / total).toFixed(1).padStart(5)}%  ${l}`)
      .join("\n");
  console.log(
    `── task @${((start - tasks[0].ts) / 1000).toFixed(0)} ms: ${(task.dur / 1000).toFixed(0)} ms, ${inside.length} samples`,
  );
  console.log("  self:");
  console.log(fmt(self));
  console.log("  inclusive:");
  console.log(fmt(incl));
  console.log("");
}
