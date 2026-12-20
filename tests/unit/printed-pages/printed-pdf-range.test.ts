// Issue #252 — a kept PDF opens in printed pages by reading the parts of its
// Blob that pdf.js asks for, never the whole file at once: a 100 MB PDF
// must not land in browser memory just to show its first page.
// Real pdf.js (unpdf) over a synthetic PDF; drawing stays with the e2e.
import { describe, expect, it, vi } from "vitest";
import { buildContentStream, serializePdf } from "../../fixtures/pdf/generate-synthetic-pdfs";
import { openPrintedPdf } from "../../../src/reader/printedPages/printedPdf";

/** A PDF of heavy pages, each ~240 KB — the weight a magazine's images give
 * its pages. pdf.js visits every page's (small) dictionary as it opens, so
 * what it can skip is the weight between them. */
function largePdf(pages: number): Blob {
  const filler = "Calm words fill this page so that it weighs something. ".repeat(22);
  const spec = {
    pages: Array.from({ length: pages }, (_, i) =>
      buildContentStream(
        Array.from({ length: 200 }, (_, line) => ({
          x: 72,
          y: 760 - line * 11,
          font: "F1" as const,
          size: 9,
          text: line === 0 ? `Page ${i + 1} begins here.` : filler,
        })),
      ),
    ),
  };
  return new Blob([new Uint8Array(serializePdf(spec))], { type: "application/pdf" });
}

describe("openPrintedPdf over a kept Blob", () => {
  it("shows the first page's words after reading only a small part of a large file", async () => {
    const blob = largePdf(20);
    expect(blob.size).toBeGreaterThan(4_000_000);
    const slice = vi.spyOn(blob, "slice");
    const arrayBuffer = vi.spyOn(blob, "arrayBuffer");

    const pdf = await openPrintedPdf(blob);
    try {
      expect(pdf.numPages).toBe(20);
      const text = await pdf.text(1);
      expect(text.pieces.map((p) => p.str).join(" ")).toContain("Page 1 begins here.");

      expect(arrayBuffer).not.toHaveBeenCalled();
      const read = slice.mock.calls.reduce(
        (sum, [start = 0, end = blob.size]) => sum + (end - start),
        0,
      );
      expect(read).toBeLessThan(blob.size / 3);
    } finally {
      await pdf.destroy();
    }
  });

  it("reads a later page's words on demand", async () => {
    const pdf = await openPrintedPdf(largePdf(12));
    try {
      const text = await pdf.text(11);
      expect(text.pieces.map((p) => p.str).join(" ")).toContain("Page 11 begins here.");
    } finally {
      await pdf.destroy();
    }
  });

  it("refuses a file that is not a PDF rather than waiting forever", async () => {
    await expect(
      openPrintedPdf(new Blob([new TextEncoder().encode("not a pdf at all")])),
    ).rejects.toThrow();
  });
});
