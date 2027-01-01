// tests/e2e/library/_pdfBook.ts
// Issue #208 — the PDFs the "add a PDF as a book" specs upload, built in
// memory with the committed synthetic generator's own writer (no forked PDF
// writer, no new committed binary). NON-SPEC filename: importing it
// registers nothing.
import {
  buildContentStream,
  serializePdf,
  type OutlineEntry,
  type TextLine,
} from "../../fixtures/pdf/generate-synthetic-pdfs";

const X = 60;

/** One page: a bold heading line, then body lines (each short enough to
 * stay one PDF line). */
function page(heading: string | null, body: readonly string[]): string {
  const lines: TextLine[] = [];
  let y = 740;
  if (heading !== null) {
    lines.push({ x: X, y, font: "F2", size: 18, text: heading });
    y -= 34;
  }
  for (const text of body) {
    lines.push({ x: X, y, font: "F1", size: 12, text });
    y -= 16;
  }
  return buildContentStream(lines);
}

const PAGES = [
  page("A Calm Book", [
    "This little book is about water, written for quiet reading.",
    "It is printed in a few short chapters, one to a page.",
  ]),
  page("The River", [
    "The river runs past the town and under the old stone bridge.",
    "In the first chapter we follow it from the hills to the plain.",
  ]),
  page("At the Ford", [
    "Cattle cross at the ford when the water is low in late summer.",
    "Children wade there too, holding their shoes above the current.",
  ]),
  page("The Sea", [
    "The sea is where the river ends, past the marsh and the dunes.",
    "Its tides come twice a day, and the gulls follow every one.",
  ]),
  page("Notes on Sources", [
    "Every source for these chapters is listed here, page by page.",
    "The maps came from the town library, which keeps them still.",
  ]),
];

const OUTLINE: OutlineEntry[] = [
  { title: "The River", pageIndex: 1, children: [{ title: "At the Ford", pageIndex: 2 }] },
  { title: "The Sea", pageIndex: 3 },
  { title: "Notes on Sources", pageIndex: 4 },
];

/** A five-page PDF whose outline lists three chapters (one with a
 * section): the shape that suggests "Add as: Book". */
export function outlinedBookPdf(): Buffer {
  return serializePdf({ pages: PAGES, outlines: OUTLINE });
}

/** The same pages with no outline: headings uncertain, so Contents review
 * is suggested. */
export function unoutlinedPdf(): Buffer {
  return serializePdf({ pages: PAGES });
}
