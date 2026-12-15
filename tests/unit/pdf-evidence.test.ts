// Issue #208 — the PDF book evidence crosses the network boundary like every
// other response field: Zod-parsed, then checked against the article it rides
// with. Evidence that doesn't fit is dropped whole, never trusted in part.
import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../src/content/schema";
import { pdfEvidenceFor } from "../../src/ingestion/IngestionClient";

const article = ArticleSchema.parse({
  id: "pdf-abc",
  revision: 1,
  lang: "en",
  provenance: {
    title: "A PDF",
    retrievedAt: "2026-12-01T00:00:00.000Z",
    originalHtmlHash: "sha256:x",
  },
  blocks: [
    { kind: "heading", level: 2, content: [{ text: "One", marks: [] }] },
    { kind: "paragraph", content: [{ text: "Text.", marks: [] }] },
  ],
});

describe("pdfEvidenceFor", () => {
  it("keeps evidence that fits the article", () => {
    const evidence = { outline: [{ blockIndex: 0, title: "One", depth: 0 }], blockPages: [1, 1] };
    expect(pdfEvidenceFor(evidence, article)).toEqual(evidence);
  });

  it("is absent when the response carried none", () => {
    expect(pdfEvidenceFor(undefined, article)).toBeUndefined();
  });

  it("drops evidence whose landing names a block the article doesn't have", () => {
    const evidence = { outline: [{ blockIndex: 2, title: "Gone", depth: 0 }], blockPages: [1, 1] };
    expect(pdfEvidenceFor(evidence, article)).toBeUndefined();
  });

  it("drops evidence without exactly one page per block", () => {
    expect(pdfEvidenceFor({ outline: [], blockPages: [1] }, article)).toBeUndefined();
  });

  it("drops malformed evidence", () => {
    expect(pdfEvidenceFor({ outline: [{ blockIndex: -1 }], blockPages: [] }, article)).toBe(
      undefined,
    );
  });
});
