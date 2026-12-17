// src/ingestion/library/coverCrop.ts
// A reader-chosen cover (CONTEXT.md "Cover") — the crop of an uploaded
// picture. The frame is fixed at the shelf's 2:3 cover shape; the reader
// moves and zooms the picture behind it. At zoom 1 the picture just fills
// the frame (the largest 2:3 window that fits); zooming in narrows the
// window. The window never leaves the picture, so a crop has no empty
// edges to explain.
//
// Pure geometry (no DOM): the editor renders from cropWindow, and the
// stored cover is drawn from the same window by renderCoverCrop, so what
// the reader sees in the frame is what is saved.
import { COVER_MAX_HEIGHT, encodeCover, makeCoverCanvas } from "../coverImage";
import type { ValidatedAsset } from "../IngestionClient";

/** The cover shape, width over height (the shelf's `aspect-ratio: 2 / 3`). */
export const COVER_ASPECT = 2 / 3;

/** The smallest window, in source pixels tall, zooming may reach. */
const MIN_WINDOW_HEIGHT = 48;
/** The most a picture may be zoomed in. */
const MAX_ZOOM = 6;

/** Where the crop sits: `zoom` ≥ 1, and the window's centre as fractions of
 * the picture's width and height. */
export interface CoverCrop {
  zoom: number;
  centerX: number;
  centerY: number;
}

/** The crop window in source pixels. */
export interface CropWindow {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A picture's size in pixels. */
export interface PictureSize {
  width: number;
  height: number;
}

export const INITIAL_CROP: CoverCrop = { zoom: 1, centerX: 0.5, centerY: 0.5 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The window at zoom 1: the largest 2:3 rectangle inside the picture. */
function fullWindow({ width, height }: PictureSize): { width: number; height: number } {
  return width / height > COVER_ASPECT
    ? { width: height * COVER_ASPECT, height }
    : { width, height: width / COVER_ASPECT };
}

/** maxZoom — how far this picture may zoom in: up to 6×, but never to a
 * window under 48 source pixels tall (a tiny picture does not zoom). */
export function maxZoom(size: PictureSize): number {
  return Math.max(1, Math.min(MAX_ZOOM, fullWindow(size).height / MIN_WINDOW_HEIGHT));
}

/** clampCrop — the crop with its zoom in range and its window inside the
 * picture. */
export function clampCrop(size: PictureSize, crop: CoverCrop): CoverCrop {
  const zoom = clamp(Number.isFinite(crop.zoom) ? crop.zoom : 1, 1, maxZoom(size));
  const full = fullWindow(size);
  const halfW = full.width / zoom / 2;
  const halfH = full.height / zoom / 2;
  const cx = clamp(
    (Number.isFinite(crop.centerX) ? crop.centerX : 0.5) * size.width,
    halfW,
    size.width - halfW,
  );
  const cy = clamp(
    (Number.isFinite(crop.centerY) ? crop.centerY : 0.5) * size.height,
    halfH,
    size.height - halfH,
  );
  return { zoom, centerX: cx / size.width, centerY: cy / size.height };
}

/** cropWindow — the source rectangle the crop shows. */
export function cropWindow(size: PictureSize, crop: CoverCrop): CropWindow {
  const c = clampCrop(size, crop);
  const full = fullWindow(size);
  const width = full.width / c.zoom;
  const height = full.height / c.zoom;
  return {
    x: c.centerX * size.width - width / 2,
    y: c.centerY * size.height - height / 2,
    width,
    height,
  };
}

/** panCrop — move the PICTURE by fractions of the frame: dx = 0.1 moves the
 * picture a tenth of the frame's width to the right (so the window moves
 * left over it). */
export function panCrop(size: PictureSize, crop: CoverCrop, dx: number, dy: number): CoverCrop {
  const w = cropWindow(size, crop);
  const c = clampCrop(size, crop);
  return clampCrop(size, {
    zoom: c.zoom,
    centerX: c.centerX - (dx * w.width) / size.width,
    centerY: c.centerY - (dy * w.height) / size.height,
  });
}

/** zoomCrop — the crop at a new zoom, about the window's centre. */
export function zoomCrop(size: PictureSize, crop: CoverCrop, zoom: number): CoverCrop {
  return clampCrop(size, { ...clampCrop(size, crop), zoom });
}

/** cropPosition — where the window sits along each axis, 0 (left / top
 * edge) to 1 (right / bottom edge). An axis with no room to move reads 0.5;
 * `room` says which axes can move at all. */
export function cropPosition(
  size: PictureSize,
  crop: CoverCrop,
): { x: number; y: number; room: { x: boolean; y: boolean } } {
  const w = cropWindow(size, crop);
  const travelX = size.width - w.width;
  const travelY = size.height - w.height;
  const roomX = travelX >= 1;
  const roomY = travelY >= 1;
  return {
    x: roomX ? clamp(w.x / travelX, 0, 1) : 0.5,
    y: roomY ? clamp(w.y / travelY, 0, 1) : 0.5,
    room: { x: roomX, y: roomY },
  };
}

/** withPosition — the crop with its window moved to `value` (0..1) along
 * one axis (cropPosition's scale). */
export function withPosition(
  size: PictureSize,
  crop: CoverCrop,
  axis: "x" | "y",
  value: number,
): CoverCrop {
  const c = clampCrop(size, crop);
  const w = cropWindow(size, c);
  const v = clamp(Number.isFinite(value) ? value : 0.5, 0, 1);
  if (axis === "x") {
    const x = v * (size.width - w.width);
    return clampCrop(size, { ...c, centerX: (x + w.width / 2) / size.width });
  }
  const y = v * (size.height - w.height);
  return clampCrop(size, { ...c, centerY: (y + w.height / 2) / size.height });
}

/** The size a stored cover is drawn at: the window's own height, capped at
 * the stored cover height (never scaled up), in the 2:3 shape. */
export function coverOutputSize(win: CropWindow): { width: number; height: number } {
  const height = Math.max(1, Math.round(Math.min(COVER_MAX_HEIGHT, win.height)));
  return { width: Math.max(1, Math.round(height * COVER_ASPECT)), height };
}

/**
 * A chosen picture, decoded and ready to draw: an image element over a local
 * object URL (never a network URL). An image element is the drawing source
 * every engine supports with a source rectangle; WebKit drew nothing from
 * an ImageBitmap made from the chosen File. `close` lets the URL go.
 */
export interface CoverPicture {
  source: HTMLImageElement;
  width: number;
  height: number;
  close: () => void;
}

/**
 * renderCoverCrop — draw the crop of `picture` as a stored cover asset (WebP,
 * or JPEG where there is no WebP encoder). The bytes are the canvas's own
 * output, never the uploaded file's. Null when the browser cannot draw or
 * encode.
 */
export async function renderCoverCrop(
  picture: CoverPicture,
  crop: CoverCrop,
): Promise<ValidatedAsset | null> {
  try {
    const size = { width: picture.width, height: picture.height };
    const win = cropWindow(size, crop);
    const out = coverOutputSize(win);
    const surface = makeCoverCanvas(out.width, out.height);
    if (!surface) return null;
    surface.ctx.drawImage(
      picture.source,
      win.x,
      win.y,
      win.width,
      win.height,
      0,
      0,
      out.width,
      out.height,
    );
    return await encodeCover(surface);
  } catch {
    return null;
  }
}

/** The largest picture file the cover picker accepts. */
export const COVER_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** The picture types the cover picker accepts (still pictures the browser
 * can decode; the stored cover is re-drawn either way). */
export const COVER_UPLOAD_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";

const ACCEPTED_TYPES = new Set(COVER_UPLOAD_ACCEPT.split(","));

/** Why a chosen file can't be a cover, in the reader's words. */
export type CoverPictureRefusal = "too-large" | "not-a-picture";

/**
 * openCoverPicture — decode a chosen file into a picture to crop. Refuses a
 * file over the size cap, of a type outside the accepted set, or one that
 * does not decode.
 */
export async function openCoverPicture(
  file: File,
): Promise<{ ok: true; picture: CoverPicture } | { ok: false; reason: CoverPictureRefusal }> {
  if (file.size > COVER_UPLOAD_MAX_BYTES) return { ok: false, reason: "too-large" };
  if (file.type !== "" && !ACCEPTED_TYPES.has(file.type))
    return { ok: false, reason: "not-a-picture" };
  if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function")
    return { ok: false, reason: "not-a-picture" };
  const url = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.decoding = "async";
    source.src = url;
    await source.decode();
    const width = source.naturalWidth;
    const height = source.naturalHeight;
    if (width < 1 || height < 1) throw new Error("empty picture");
    return { ok: true, picture: { source, width, height, close: () => URL.revokeObjectURL(url) } };
  } catch {
    URL.revokeObjectURL(url);
    return { ok: false, reason: "not-a-picture" };
  }
}
