// tests/unit/library/cover-crop.test.ts
// A reader-chosen cover (CONTEXT.md "Cover") — the crop geometry: a fixed
// 2:3 window that never leaves the picture, moved and zoomed by the reader,
// and the order a cover's assets are tried in.
import { describe, expect, it } from "vitest";
import {
  COVER_ASPECT,
  INITIAL_CROP,
  clampCrop,
  coverOutputSize,
  cropPosition,
  cropWindow,
  maxZoom,
  panCrop,
  withPosition,
  zoomCrop,
} from "../../../src/ingestion/library/coverCrop";
import { bookCoverAssetIds } from "../../../src/ingestion/library/effectiveMetadata";

const WIDE = { width: 1200, height: 600 }; // landscape photo
const TALL = { width: 400, height: 1000 }; // taller than a cover

describe("cropWindow", () => {
  it("at zoom 1 is the largest centred 2:3 window", () => {
    expect(cropWindow(WIDE, INITIAL_CROP)).toEqual({ x: 400, y: 0, width: 400, height: 600 });
    expect(cropWindow(TALL, INITIAL_CROP)).toEqual({ x: 0, y: 200, width: 400, height: 600 });
  });

  it("always has the cover's shape", () => {
    const w = cropWindow(WIDE, { zoom: 2.5, centerX: 0.1, centerY: 0.9 });
    expect(w.width / w.height).toBeCloseTo(COVER_ASPECT);
  });

  it("never leaves the picture, however far the crop is pushed", () => {
    for (const crop of [
      { zoom: 1, centerX: -5, centerY: 9 },
      { zoom: 3, centerX: 2, centerY: -1 },
      { zoom: 99, centerX: 0, centerY: 0 },
    ]) {
      const w = cropWindow(WIDE, crop);
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeGreaterThanOrEqual(0);
      expect(w.x + w.width).toBeLessThanOrEqual(WIDE.width + 1e-9);
      expect(w.y + w.height).toBeLessThanOrEqual(WIDE.height + 1e-9);
    }
  });

  it("treats a non-finite crop as the initial one", () => {
    expect(cropWindow(WIDE, { zoom: NaN, centerX: NaN, centerY: Infinity })).toEqual(
      cropWindow(WIDE, { zoom: 1, centerX: 0.5, centerY: 1 }),
    );
  });
});

describe("zoom", () => {
  it("caps at 6x, and at a window 48 source pixels tall", () => {
    expect(maxZoom({ width: 4000, height: 6000 })).toBe(6);
    expect(maxZoom({ width: 100, height: 150 })).toBeCloseTo(150 / 48);
    expect(maxZoom({ width: 20, height: 30 })).toBe(1);
  });

  it("zooms about the window's centre", () => {
    const before = cropWindow(WIDE, INITIAL_CROP);
    const after = cropWindow(WIDE, zoomCrop(WIDE, INITIAL_CROP, 2));
    expect(after.width).toBeCloseTo(before.width / 2);
    expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2);
    expect(after.y + after.height / 2).toBeCloseTo(before.y + before.height / 2);
  });

  it("zooming out from an edge keeps the window inside", () => {
    const atEdge = withPosition(WIDE, zoomCrop(WIDE, INITIAL_CROP, 3), "x", 1);
    const out = cropWindow(WIDE, zoomCrop(WIDE, atEdge, 1));
    expect(out.x + out.width).toBeLessThanOrEqual(WIDE.width + 1e-9);
  });
});

describe("panCrop", () => {
  it("moves the picture: right shows more of its left side", () => {
    const moved = cropWindow(WIDE, panCrop(WIDE, INITIAL_CROP, 0.5, 0));
    // Half the frame's width (200 source px) further left over the picture.
    expect(moved.x).toBeCloseTo(200);
  });

  it("stops at the picture's edge", () => {
    expect(cropWindow(WIDE, panCrop(WIDE, INITIAL_CROP, 10, 0)).x).toBe(0);
    // No room up or down at zoom 1 on a wide picture.
    expect(cropWindow(WIDE, panCrop(WIDE, INITIAL_CROP, 0, 1)).y).toBe(0);
  });
});

describe("cropPosition / withPosition", () => {
  it("reports where the window sits and which axes can move", () => {
    expect(cropPosition(WIDE, INITIAL_CROP)).toEqual({
      x: 0.5,
      y: 0.5,
      room: { x: true, y: false },
    });
  });

  it("round-trips a position along each axis", () => {
    const zoomed = zoomCrop(WIDE, INITIAL_CROP, 2);
    const placed = withPosition(WIDE, withPosition(WIDE, zoomed, "x", 0.25), "y", 0.8);
    const p = cropPosition(WIDE, placed);
    expect(p.x).toBeCloseTo(0.25);
    expect(p.y).toBeCloseTo(0.8);
    expect(clampCrop(WIDE, placed).zoom).toBe(2);
  });
});

describe("coverOutputSize", () => {
  it("caps the stored cover at 600 px tall and never scales up", () => {
    expect(coverOutputSize({ x: 0, y: 0, width: 2000, height: 3000 })).toEqual({
      width: 400,
      height: 600,
    });
    expect(coverOutputSize({ x: 0, y: 0, width: 100, height: 150 })).toEqual({
      width: 100,
      height: 150,
    });
  });
});

describe("bookCoverAssetIds", () => {
  it("tries the reader's cover first, then the book's own", () => {
    expect(
      bookCoverAssetIds({
        coverAssetId: "img-000000000001",
        readerCoverAssetId: "img-000000000002",
      }),
    ).toEqual(["img-000000000002", "img-000000000001"]);
    expect(bookCoverAssetIds({ coverAssetId: "img-000000000001" })).toEqual(["img-000000000001"]);
    expect(bookCoverAssetIds({ readerCoverAssetId: "img-000000000002" })).toEqual([
      "img-000000000002",
    ]);
    expect(bookCoverAssetIds({})).toEqual([]);
  });

  it("names a cover once when both are the same picture", () => {
    expect(
      bookCoverAssetIds({
        coverAssetId: "img-000000000001",
        readerCoverAssetId: "img-000000000001",
      }),
    ).toEqual(["img-000000000001"]);
  });
});
