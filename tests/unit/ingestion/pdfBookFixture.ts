// Issue #208 — a PDF ingested as one article, built in code for the PDF book
// split and Contents review suites (the shape server/ingest.ts produces).
import {
  ArticleSchema,
  type Block,
  type CanonicalArticle,
  type UnplacedOutlineEntry,
} from "../../../src/content/schema";
import type { PdfEvidence } from "../../../src/ingestion/types";

export const h = (level: 2 | 3 | 4, text: string): Block => ({
  kind: "heading",
  level,
  content: [{ text, marks: [] }],
});
export const p = (text: string): Block => ({ kind: "paragraph", content: [{ text, marks: [] }] });
export const unsupported: Block = {
  kind: "unsupported",
  originalKind: "non-text-region",
  plainDescription: "A page or region with no extractable text.",
};

/** Blocks with the page each came from. */
export const BOOK: { block: Block; page: number }[] = [
  { block: p("A Calm Book, printed for its readers."), page: 1 },
  { block: h(2, "The River"), page: 2 },
  { block: p("The river runs past the town in the first chapter of the book."), page: 2 },
  { block: h(3, "At the ford"), page: 3 },
  { block: p("Cattle cross at the ford when the water is low in late summer."), page: 3 },
  { block: unsupported, page: 3 },
  { block: h(2, "The Sea"), page: 4 },
  { block: p("The sea is where the river ends, past the salt marsh and the dunes."), page: 4 },
  { block: h(2, "Notes on Sources"), page: 5 },
  { block: p("Every source for these chapters is listed at the end, page by page."), page: 5 },
];

export function pdfArticle(
  blocks: readonly Block[] = BOOK.map((b) => b.block),
  meta: {
    readingOrderUncertainPages?: number[];
    extractionConfidence?: "high" | "low";
    unplacedOutlineEntries?: UnplacedOutlineEntry[];
    blockPages?: number[];
  } = {},
): CanonicalArticle {
  return ArticleSchema.parse({
    id: "pdf-0123456789ab",
    revision: 1,
    lang: "en",
    provenance: {
      title: "A Calm Book",
      author: "Ada Okafor",
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: "sha256:calmbook",
    },
    blocks,
    footnotes: [],
    ingestionMeta: {
      source: "pdf",
      origin: "upload",
      originalHtmlHash: "sha256:calmbook",
      extractionConfidence: meta.extractionConfidence ?? "high",
      extractionWarnings: ["1 part of the original could not be displayed"],
      ...(meta.readingOrderUncertainPages
        ? { readingOrderUncertainPages: meta.readingOrderUncertainPages }
        : {}),
      ...(meta.unplacedOutlineEntries
        ? { unplacedOutlineEntries: meta.unplacedOutlineEntries }
        : {}),
      ...(meta.blockPages ? { blockPages: meta.blockPages } : {}),
    },
  });
}

export const OUTLINE: PdfEvidence["outline"] = [
  { blockIndex: 1, title: "The River", depth: 0 },
  { blockIndex: 3, title: "At the ford", depth: 1 },
  { blockIndex: 6, title: "The Sea", depth: 0 },
  { blockIndex: 8, title: "Notes on Sources", depth: 0 },
];

export const evidence = (outline = OUTLINE): PdfEvidence => ({
  outline,
  blockPages: BOOK.map((b) => b.page),
});
