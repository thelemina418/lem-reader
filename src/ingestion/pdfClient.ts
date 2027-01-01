// src/ingestion/pdfClient.ts
// Issue #208 — the two things the browser reads from a PDF itself, with
// pdf.js (bundled by unpdf, loaded only when a PDF is picked):
//
//   - peekPdfOutline: the outline's titles and depths, so the Add dialog can
//     suggest "Add as: Book" before anything is uploaded. A suggestion only:
//     the server's ingest decides what is saved.
//   - renderPdfCover: the first page drawn as an image — a PDF book's cover
//     (CONTEXT.md "Cover"), scaled down like an EPUB's declared cover.
//
// Both answer null when the PDF can't be read here (a damaged or encrypted
// file, a browser with no canvas, a time limit passed): the dialog then
// suggests nothing and the book gets a typeset cover. Nothing read here is
// rendered as HTML; the outline titles are only counted and the page is
// only pixels.
import type { ValidatedAsset } from "./IngestionClient";
import { COVER_MAX_HEIGHT, downscaleCover } from "./coverImage";
import { sha256Hex } from "../portability/manifest";

/** One outline entry as the dialog needs it. */
export interface PeekedOutlineEntry {
  readonly title: string;
  readonly depth: number;
}

const PEEK_MAX_ENTRIES = 5000;
const PEEK_MAX_DEPTH = 8;
const TIME_LIMIT_MS = 15_000;

interface OutlineNode {
  title?: unknown;
  items?: OutlineNode[];
}

function withTimeLimit<T>(work: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), TIME_LIMIT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** pdf.js takes ownership of the buffer it is given: always hand it a copy. */
async function openPdf(bytes: Uint8Array) {
  const { getDocumentProxy } = await import("unpdf");
  return getDocumentProxy(new Uint8Array(bytes));
}

/** The PDF's outline, flattened in reading order; [] when it has none;
 * null when the PDF can't be read here. */
export async function peekPdfOutline(bytes: Uint8Array): Promise<PeekedOutlineEntry[] | null> {
  return withTimeLimit(
    (async () => {
      const pdf = await openPdf(bytes);
      try {
        const outline = ((await pdf.getOutline()) ?? []) as OutlineNode[];
        const out: PeekedOutlineEntry[] = [];
        const walk = (nodes: readonly OutlineNode[], depth: number) => {
          for (const node of nodes) {
            if (out.length >= PEEK_MAX_ENTRIES) return;
            const title = typeof node.title === "string" ? node.title.trim() : "";
            if (title.length > 0) out.push({ title, depth });
            if (depth < PEEK_MAX_DEPTH && Array.isArray(node.items)) walk(node.items, depth + 1);
          }
        };
        walk(outline, 0);
        return out;
      } finally {
        await pdf.loadingTask.destroy();
      }
    })(),
  );
}

/** The first page drawn twice the cover's stored height, then scaled down
 * to it (a WebP or JPEG where the browser can encode one). */
const RENDER_HEIGHT = COVER_MAX_HEIGHT * 2;
/** A page far wider than tall would make a huge canvas; such a "page" is
 * no cover. */
const MAX_ASPECT = 3;

export async function renderPdfCover(bytes: Uint8Array): Promise<ValidatedAsset | null> {
  if (typeof document === "undefined" && typeof OffscreenCanvas === "undefined") return null;
  return withTimeLimit(
    (async () => {
      const pdf = await openPdf(bytes);
      try {
        if (pdf.numPages < 1) return null;
        const page = await pdf.getPage(1);
        const base = page.getViewport({ scale: 1 });
        if (base.width <= 0 || base.height <= 0 || base.width / base.height > MAX_ASPECT) {
          return null;
        }
        const viewport = page.getViewport({ scale: RENDER_HEIGHT / base.height });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const context = canvas.getContext("2d");
        if (!context) return null;
        // A white page under the drawing: PDF pages are paper, and a
        // transparent background would take the shelf's colour.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        );
        if (!blob || blob.size === 0) return null;
        const png = new Uint8Array(await blob.arrayBuffer());
        const asset: ValidatedAsset = {
          assetId: "img-" + (await sha256Hex(png)).slice(0, 12),
          contentType: "image/png",
          byteLength: png.byteLength,
          bytes: png,
        };
        return downscaleCover(asset);
      } finally {
        await pdf.loadingTask.destroy();
      }
    })(),
  );
}
