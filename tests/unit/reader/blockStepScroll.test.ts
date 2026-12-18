// tests/unit/reader/blockStepScroll.test.ts
// Where a Block stepping step in scrolling puts the current block
// (src/reader/blockStepScroll.ts). Layout truth lives in
// tests/e2e/block-stepping.spec.ts.
import { describe, expect, it } from "vitest";
import {
  blockStepScroll,
  blockStepScrollDelta,
  screenfulGapPx,
} from "../../../src/reader/blockStepScroll";

const band = { top: 100, bottom: 900 }; // 800px tall
const gap = screenfulGapPx(800);

describe("blockStepScroll", () => {
  it("reads absence as a screenful at a time", () => {
    expect(blockStepScroll(undefined)).toBe("screenful");
    expect(blockStepScroll("center")).toBe("center");
  });
});

describe("blockStepScrollDelta — a screenful at a time", () => {
  it("does not scroll while the block is fully in view", () => {
    expect(blockStepScrollDelta({ top: 400, bottom: 500 }, band, "screenful")).toBe(0);
  });

  it("does not scroll a tall block that is fully in view", () => {
    // Taller than the band minus the gap, yet wholly visible.
    expect(blockStepScrollDelta({ top: 120, bottom: 880 }, band, "screenful")).toBe(0);
  });

  it("brings a block past the bottom in near the top", () => {
    const rect = { top: 880, bottom: 980 };
    const dy = blockStepScrollDelta(rect, band, "screenful");
    expect(rect.top - dy).toBe(band.top + gap);
  });

  it("brings a block past the top in near the bottom", () => {
    const rect = { top: 40, bottom: 140 };
    const dy = blockStepScrollDelta(rect, band, "screenful");
    expect(rect.bottom - dy).toBe(band.bottom - gap);
  });

  it("puts a block taller than the band with its top on the band's top", () => {
    expect(blockStepScrollDelta({ top: 950, bottom: 1900 }, band, "screenful")).toBe(850);
    expect(blockStepScrollDelta({ top: -900, bottom: 50 }, band, "screenful")).toBe(-1000);
  });
});

describe("blockStepScrollDelta — in the middle", () => {
  it("centers the block even when it is already in view", () => {
    const rect = { top: 200, bottom: 300 };
    const dy = blockStepScrollDelta(rect, band, "center");
    expect((rect.top + rect.bottom) / 2 - dy).toBe(500);
  });

  it("puts a block taller than the band with its top on the band's top", () => {
    expect(blockStepScrollDelta({ top: 300, bottom: 1200 }, band, "center")).toBe(200);
  });
});
