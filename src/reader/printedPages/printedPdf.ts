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

/** pdf.js's AnnotationMode.DISABLE: no annotation is drawn or made live. */
const ANNOTATION_MODE_DISABLE = 0;

type PdfDocument = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

export interface PrintedPdf {
  readonly numPages: number;
  /** Width and height of a page at scale 1. */
  size(page: number): Promise<{ width: number; height: number }>;
  /** Draw a page onto a canvas, `scale` page units per CSS pixel, sharp at
   * the device's pixel ratio. A newer draw on the same canvas cancels this
   * one. */
  draw(page: number, canvas: HTMLCanvasElement, scale: number): Promise<void>;
  text(page: number): Promise<PrintedPageText>;
  destroy(): Promise<void>;
}

/** Open a kept PDF. pdf.js takes ownership of what it is given: a copy. */
export async function openPrintedPdf(bytes: Uint8Array): Promise<PrintedPdf> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf: PdfDocument = await getDocumentProxy(new Uint8Array(bytes), { enableXfa: false });
  const running = new WeakMap<HTMLCanvasElement, { cancel(): void }>();
  return {
    numPages: pdf.numPages,
    async size(n) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      return { width: viewport.width, height: viewport.height };
    },
    async draw(n, canvas, scale) {
      running.get(canvas)?.cancel();
      const page = await pdf.getPage(n);
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const context = canvas.getContext("2d");
      if (!context) return;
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
      running.set(canvas, task);
      try {
        await task.promise;
      } catch (cause) {
        // A cancelled draw was replaced by a newer one.
        if ((cause as { name?: string } | null)?.name !== "RenderingCancelledException") {
          throw cause;
        }
      } finally {
        if (running.get(canvas) === task) running.delete(canvas);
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
