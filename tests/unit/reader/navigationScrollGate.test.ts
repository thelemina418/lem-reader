// Issue #296 — the navigation-scroll gate counts quiet in drawn frames.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNavigationScrollGate } from "../../../src/reader/navigationScrollGate";

let now = 0;
let callbacks = new Map<number, FrameRequestCallback>();
let nextId = 1;

/** Draw one frame `ms` after the previous one. */
function frame(ms: number) {
  now += ms;
  const due = [...callbacks.values()];
  callbacks = new Map();
  for (const callback of due) callback(now);
}

beforeEach(() => {
  now = 1000;
  callbacks = new Map();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(nextId, callback);
    return nextId++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createNavigationScrollGate", () => {
  it("opens after 250ms of drawn quiet", () => {
    const gate = createNavigationScrollGate();
    expect(gate.isArmed()).toBe(false);
    gate.arm();
    for (let i = 0; i < 15; i++) frame(16);
    expect(gate.isArmed()).toBe(true); // 240ms
    frame(16);
    expect(gate.isArmed()).toBe(false);
    expect(callbacks.size).toBe(0); // no frame loop left running
  });

  it("stays armed across a stall longer than the quiet interval", () => {
    const gate = createNavigationScrollGate();
    gate.arm();
    frame(16);
    frame(2000);
    expect(gate.isArmed()).toBe(true);
  });

  it("restarts the count while the navigation keeps scrolling", () => {
    const gate = createNavigationScrollGate();
    gate.arm();
    for (let i = 0; i < 40; i++) {
      frame(16);
      gate.arm();
    }
    expect(gate.isArmed()).toBe(true);
  });

  it("opens at once on reading input, and can be armed again", () => {
    const gate = createNavigationScrollGate();
    gate.arm();
    gate.release();
    expect(gate.isArmed()).toBe(false);
    expect(callbacks.size).toBe(0);
    gate.arm();
    expect(gate.isArmed()).toBe(true);
  });
});
