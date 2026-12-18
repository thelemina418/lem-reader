// src/ingestion/coverImage.ts
// Issue #207 (CONTEXT.md "Cover") — the ingest-time size cap for a book's
// cover. The server sniffs and caps the declared cover like any chapter
// figure (type, bytes, pixels, animation); the client, which has a canvas,
// then scales it down to about COVER_MAX_HEIGHT px tall before it is stored
// as an asset of the book. A cover already that small, or a browser
// without a usable canvas, keeps the original validated bytes: the cap is a
// storage courtesy, never a reason to lose the cover.
//
// The re-encoded bytes take a fresh content-hash id (img-<12hex> over the
// stored bytes — the D7-07 identity every asset row keeps), and their type
// is checked against the same closed raster set the store accepts.
import { sha256Hex } from "../portability/manifest";
import type { ValidatedAsset } from "./IngestionClient";

/** The stored cover's height cap in CSS px (about twice the shelf's largest
 * tile and the book page's cover, so it stays crisp on dense displays). */
export const COVER_MAX_HEIGHT = 600;

type Encodable = OffscreenCanvas | HTMLCanvasElement;
type Context2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** A drawing surface of the given size and its 2D context, or null when the
 * browser has no usable canvas. Smoothing is set to high quality. */
export function makeCoverCanvas(
  width: number,
  height: number,
): { canvas: Encodable; ctx: Context2D } | null {
  const canvas = makeCanvas(width, height);
  const ctx = canvas?.getContext("2d") as Context2D | null | undefined;
  if (!canvas || !ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { canvas, ctx };
}

function makeCanvas(width: number, height: number): Encodable | null {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

function encode(canvas: Encodable, type: string, quality: number): Promise<Blob | null> {
  if ("convertToBlob" in canvas) {
    return canvas.convertToBlob({ type, quality }).catch(() => null);
  }
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

const STORABLE = new Set<string>(["image/webp", "image/jpeg"]);

/**
 * downscaleCover — the cover at most `maxHeight` px tall. Returns the input
 * unchanged when it is already short enough, or when decoding or encoding
 * is unavailable or fails.
 */
export async function downscaleCover(
  asset: ValidatedAsset,
  maxHeight: number = COVER_MAX_HEIGHT,
): Promise<ValidatedAsset> {
  if (typeof createImageBitmap !== "function") return asset;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(
      new Blob([new Uint8Array(asset.bytes)], { type: asset.contentType }),
    );
  } catch {
    return asset;
  }
  try {
    if (bitmap.height <= maxHeight) return asset;
    const height = maxHeight;
    const width = Math.max(1, Math.round((bitmap.width * maxHeight) / bitmap.height));
    const surface = makeCoverCanvas(width, height);
    if (!surface) return asset;
    surface.ctx.drawImage(bitmap, 0, 0, width, height);
    return (await encodeCover(surface)) ?? asset;
  } catch {
    return asset;
  } finally {
    bitmap.close();
  }
}

/**
 * encodeCover — what was drawn on `surface` as a stored cover asset: WebP,
 * or JPEG where the browser has no WebP encoder, under a fresh content-hash
 * id. Null when encoding is unavailable or yields nothing storable.
 */
export async function encodeCover(surface: {
  canvas: Encodable;
  ctx: Context2D;
}): Promise<ValidatedAsset | null> {
  const { canvas, ctx } = surface;
  let blob = await encode(canvas, "image/webp", 0.86);
  if (!blob || blob.type !== "image/webp") {
    // No WebP encoder (Safari): JPEG has no alpha, so paint a white
    // ground under the art first — a cover's transparent corners must
    // not turn black.
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "source-over";
    blob = await encode(canvas, "image/jpeg", 0.88);
  }
  if (!blob || !STORABLE.has(blob.type) || blob.size === 0) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    assetId: "img-" + (await sha256Hex(bytes)).slice(0, 12),
    contentType: blob.type as ValidatedAsset["contentType"],
    byteLength: bytes.byteLength,
    bytes,
  };
}
