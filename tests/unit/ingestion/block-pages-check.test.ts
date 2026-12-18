// Issue #234 (ADR 0027) — a PDF article's page evidence crosses the network
// boundary only when it names one page per block; otherwise it is dropped
// whole and the article still saves.
import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import { withCheckedBlockPages } from "../../../src/ingestion/IngestionClient";

const base = {
  id: "pdf-0123456789ab",
  revision: 1,
  lang: "en",
  provenance: {
    title: "A Calm PDF",
    retrievedAt: "2026-12-01T00:00:00.000Z",
    originalHtmlHash: "sha256:calm",
  },
  blocks: [
    { kind: "paragraph", content: [{ text: "One.", marks: [] }] },
    { kind: "paragraph", content: [{ text: "Two.", marks: [] }] },
  ],
  footnotes: [],
};
const meta = {
  source: "pdf",
  origin: "upload",
  originalHtmlHash: "sha256:calm",
  extractionConfidence: "high",
};

describe("withCheckedBlockPages", () => {
  it("keeps evidence with one page per block", () => {
    const article = ArticleSchema.parse({
      ...base,
      ingestionMeta: { ...meta, blockPages: [1, 2] },
    });
    expect(withCheckedBlockPages(article)).toBe(article);
  });

  it("drops evidence whose length does not match the blocks", () => {
    const article = ArticleSchema.parse({ ...base, ingestionMeta: { ...meta, blockPages: [1] } });
    const checked = withCheckedBlockPages(article);
    expect(Object.keys(checked.ingestionMeta!)).not.toContain("blockPages");
    expect(checked.blocks).toEqual(article.blocks);
  });

  it("leaves an article with no evidence untouched", () => {
    const article = ArticleSchema.parse({ ...base, ingestionMeta: meta });
    expect(withCheckedBlockPages(article)).toBe(article);
  });
});
