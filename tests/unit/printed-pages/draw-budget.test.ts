// Issue #252 — Printed pages draw within a pixel budget. A page's canvas is
// never larger than MAX_CANVAS_PIXELS: past it the page is drawn at fewer
// canvas pixels per CSS pixel, and when that falls below one the page is
// soft and the view says so.
import { describe, expect, it } from "vitest";
import { MAX_CANVAS_PIXELS, drawResolution } from "../../../src/reader/printedPages/printedPdf";

describe("drawResolution", () => {
  it("caps a canvas at 8,388,608 pixels (half iOS Safari's blank-canvas limit)", () => {
    expect(MAX_CANVAS_PIXELS).toBe(8_388_608);
  });

  it("draws at the device's pixel ratio while the canvas fits the budget", () => {
    // A phone page fitted to 360×466 CSS px at 3× density: 1,509,840 px.
    expect(drawResolution(360, 466, 3)).toEqual({ ratio: 3, soft: false });
  });

  it("lowers the ratio so the canvas stays within budget, still sharp above one", () => {
    // 2048×2048 CSS px at 2×: 16.8M px, twice the budget → ratio √2.
    const { ratio, soft } = drawResolution(2048, 2048, 2);
    expect(ratio).toBeCloseTo(Math.SQRT2, 6);
    expect(2048 * ratio * 2048 * ratio).toBeLessThanOrEqual(8_388_608 + 1e-6);
    expect(soft).toBe(false);
  });

  it("is soft when the page is larger than the budget even at one pixel per CSS pixel", () => {
    // A 4K screen at 3× zoom: 8192×4096 CSS px, four times the budget → ratio 0.5.
    expect(drawResolution(8192, 4096, 1)).toEqual({ ratio: 0.5, soft: true });
  });

  it("treats a missing device pixel ratio as one", () => {
    expect(drawResolution(100, 100, 0)).toEqual({ ratio: 1, soft: false });
  });
});
