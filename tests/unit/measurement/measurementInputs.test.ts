// @vitest-environment jsdom
// Issue #205 — a scope's measured inputs (fonts, images) settle before its
// first pass, within a bounded wait.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  measurementInputsSettled,
  whenMeasurementInputsReady,
} from "../../../src/measurement/measurementInputs";

afterEach(() => {
  vi.useRealTimers();
});

function imageThatDecodes(decode: () => Promise<void>): HTMLImageElement {
  const img = document.createElement("img");
  Object.defineProperty(img, "complete", { value: false });
  img.decode = decode;
  return img;
}

describe("measurement inputs", () => {
  it("is settled at once with no fonts API and no images", async () => {
    const root = document.createElement("div");
    expect(measurementInputsSettled(root)).toBe(true);
    await expect(whenMeasurementInputsReady(root)).resolves.toBeUndefined();
  });

  it("waits for every image in the subtree to decode", async () => {
    const root = document.createElement("div");
    let finish!: () => void;
    root.appendChild(imageThatDecodes(() => new Promise<void>((resolve) => (finish = resolve))));
    expect(measurementInputsSettled(root)).toBe(false);
    let done = false;
    const ready = whenMeasurementInputsReady(root).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await ready;
    expect(done).toBe(true);
  });

  it("does not let a broken image or a slow one hold the scope past the bound", async () => {
    vi.useFakeTimers();
    const root = document.createElement("div");
    root.appendChild(imageThatDecodes(() => Promise.reject(new Error("broken"))));
    root.appendChild(imageThatDecodes(() => new Promise<void>(() => {})));
    let done = false;
    const ready = whenMeasurementInputsReady(root, 500).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await ready;
    expect(done).toBe(true);
  });
});
