// src/reader/printedPages/printedPdf.ts
// Issue #234 (ADR 0027) — drawing a kept PDF's pages with pdf.js (bundled by
// unpdf, imported only when Printed pages open).
//
// Pixels and plain text only. pdf.js draws each page onto a canvas with its
// annotation layer disabled (no links, no form fields, no widgets), scripts
// off (pdf.js runs no document JavaScript without a scripting manager),
// and XFA forms off. The page's text comes back as plain
// strings with positions, which the view renders as ordinary React text: no
// pdf.js DOM layer and no HTML from the file is ever inserted.

/** One piece of a page's text, in page units at scale 1 (top-left origin). */
export interface PrintedTextPiece {
  readonly str: string;
  readonly hasEOL: boolean;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PrintedPageText {
  readonly width: number;
  readonly height: number;
  readonly pieces: readonly PrintedTextPiece[];
}

/** Issue #252 — the most pixels one page's canvas may hold: 2²³ (32 MB of
 * RGBA), half the 2²⁴ past which iOS Safari silently draws a blank canvas,
 * leaving room for pdf.js's own scratch canvases. */
export const MAX_CANVAS_PIXELS = 2 ** 23;

/** Canvas pixels per CSS pixel for a page drawn `cssWidth`×`cssHeight`: the
 * device's pixel ratio, lowered until the canvas fits the budget. `soft`
 * when that is below one canvas pixel per CSS pixel — the page is visibly
 * less sharp, and the reader is told. */
export function drawResolution(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxPixels: number = MAX_CANVAS_PIXELS,
): { ratio: number; soft: boolean } {
  const device = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const area = cssWidth * cssHeight;
  const ratio = area > 0 ? Math.min(device, Math.sqrt(maxPixels / area)) : device;
  return { ratio, soft: ratio < 1 };
}

/** pdf.js's AnnotationMode.DISABLE: no annotation is drawn or made live. */
const ANNOTATION_MODE_DISABLE = 0;

export type DrawResult = "drawn" | "soft" | "replaced";

type PdfDocument = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

export interface PrintedPdf {
  readonly numPages: number;
  /** Width and height of a page at scale 1. */
  size(page: number): Promise<{ width: number; height: number }>;
  /** Draw a page onto a canvas, `scale` CSS pixels per page unit, sharp at
   * the device's pixel ratio within the pixel budget. Resolves "soft" when
   * the budget held it below one canvas pixel per CSS pixel, "replaced"
   * when a newer draw on the same canvas took over; rejects when the page
   * can't be drawn, leaving the canvas blank. Drawing a page frees the page
   * drawn before it, on whichever canvas (one canvas per document). */
  draw(page: number, canvas: HTMLCanvasElement, scale: number): Promise<DrawResult>;
  text(page: number): Promise<PrintedPageText>;
  destroy(): Promise<void>;
}

/** Bytes pdf.js asks for at a time (its own default). Small: opening a PDF
 * visits every page's dictionary, and each visit reads a whole chunk. */
const RANGE_CHUNK_SIZE = 2 ** 16;

/** Open a kept PDF from its Blob (issue #252). pdf.js reads only the byte
 * ranges it needs — the cross-reference table, every page's dictionary,
 * and each page's contents as it is read or drawn — as Blob slices, and
 * never fetches the rest in the background: a 100 MB magazine is not loaded
 * whole, and its images are read only for the pages drawn. A slice that
 * can't be read after opening stops the document and calls `onUnreadable`. */
export async function openPrintedPdf(file: Blob, onUnreadable?: () => void): Promise<PrintedPdf> {
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument, PDFDataRangeTransport } = await getResolvedPDFJS();
  const transport = new PDFDataRangeTransport(file.size, null);
  let readFailed: (cause: unknown) => void = () => {};
  const unreadable = new Promise<never>((_, reject) => {
    readFailed = reject;
  });
  transport.requestDataRange = (begin: number, end: number) => {
    file
      .slice(begin, end)
      .arrayBuffer()
      .then(
        (buffer) => transport.onDataRange(begin, new Uint8Array(buffer)),
        (cause: unknown) => readFailed(cause),
      );
  };
  const loadingTask = getDocument({
    range: transport,
    rangeChunkSize: RANGE_CHUNK_SIZE,
    disableAutoFetch: true,
    disableStream: true,
    useSystemFonts: true,
    enableXfa: false,
  });
  // A slice that can't be read (the kept file went away underneath) would
  // leave pdf.js waiting for it forever: stop the document instead, which
  // fails whatever was waiting.
  let opened = false;
  unreadable.catch(() => {
    void loadingTask.destroy();
    if (opened) onUnreadable?.();
  });
  const pdf: PdfDocument = await Promise.race([loadingTask.promise, unreadable]);
  opened = true;
  // Each canvas's latest draw. The entry is that draw's token: a draw that
  // finds another entry in its place has been replaced.
  const drawing = new WeakMap<HTMLCanvasElement, { task?: { cancel(): void } }>();
  // Its decoded images and fonts are freed once another page is drawn.
  let lastDrawnPage: number | null = null;

  async function render(
    n: number,
    canvas: HTMLCanvasElement,
    scale: number,
    entry: { task?: { cancel(): void } },
  ): Promise<DrawResult> {
    const page = await pdf.getPage(n);
    if (drawing.get(canvas) !== entry) return "replaced";
    if (lastDrawnPage !== null && lastDrawnPage !== n) {
      // pdf.js holds the cleanup until any draw of that page settles.
      void pdf.getPage(lastDrawnPage).then((previous) => previous.cleanup());
    }
    lastDrawnPage = n;
    const unscaled = page.getViewport({ scale: 1 });
    const { ratio, soft } = drawResolution(
      unscaled.width * scale,
      unscaled.height * scale,
      window.devicePixelRatio,
    );
    const viewport = page.getViewport({ scale: scale * ratio });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const context = canvas.getContext("2d");
    // No context: the browser has no canvas memory left to give.
    if (!context) throw new Error("No canvas to draw this page on.");
    // Paper under the drawing: a transparent page would take the
    // reader's background colour.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({
      canvas,
      canvasContext: context,
      viewport,
      annotationMode: ANNOTATION_MODE_DISABLE,
    });
    entry.task = task;
    try {
      await task.promise;
    } catch (cause) {
      // A cancelled draw was replaced by a newer one.
      if ((cause as { name?: string } | null)?.name === "RenderingCancelledException") {
        return "replaced";
      }
      throw cause;
    }
    return soft ? "soft" : "drawn";
  }

  return {
    numPages: pdf.numPages,
    async size(n) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      return { width: viewport.width, height: viewport.height };
    },
    async draw(n, canvas, scale) {
      drawing.get(canvas)?.task?.cancel();
      const entry = {};
      drawing.set(canvas, entry);
      try {
        return await render(n, canvas, scale, entry);
      } catch (cause) {
        if (drawing.get(canvas) === entry) {
          // Nothing of this page, or of the page before it, stays on the
          // canvas under the note that it couldn't be drawn; one pixel
          // also gives its memory back.
          canvas.width = 1;
          canvas.height = 1;
        }
        throw cause;
      } finally {
        if (drawing.get(canvas) === entry) drawing.delete(canvas);
      }
    },
    async text(n) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const pieces: PrintedTextPiece[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const [, b, c, d, e, f] = multiply(viewport.transform, item.transform);
        // Rotated text has no place in a horizontal text layer.
        if (Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3) continue;
        const height = Math.hypot(c, d);
        if (!(height > 0)) continue;
        pieces.push({
          str: item.str,
          hasEOL: item.hasEOL,
          left: e,
          top: f - height,
          width: item.width * Math.abs(viewport.transform[0] ?? 1),
          height,
        });
      }
      return { width: viewport.width, height: viewport.height, pieces };
    },
    async destroy() {
      await pdf.loadingTask.destroy();
    },
  };
}

type Matrix = [number, number, number, number, number, number];

function multiply(m1: readonly number[], m2: readonly number[]): Matrix {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!,
  ];
}
