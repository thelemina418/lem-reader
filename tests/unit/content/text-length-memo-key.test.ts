// Issue #101 review — the content-keyed length memo must never hand one
// article another article's totals. The key is a 53-bit fingerprint, so a
// collision is possible in principle; scoping the key to the article id
// means a collision could only ever be within one article's own history.
// Forced here by making every fingerprint collide.
import { describe, expect, it, vi } from "vitest";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";

vi.mock("../../../src/content/sameText", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/content/sameText")>()),
  fingerprintText: () => "collide",
}));

const { textLengthsOf } = await import("../../../src/content/textLengthMemo");

function article(id: string, text: string): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: { title: id, retrievedAt: "2026-01-01T00:00:00Z", originalHtmlHash: "h" },
    blocks: [{ kind: "paragraph", content: [{ text, marks: [] }] }],
  });
}

describe("textLengthsOf under a fingerprint collision", () => {
  it("two different articles with equal-length content keep their own totals", () => {
    // Same serialized length ("aaaa" vs "aéaa" would differ in graphemes
    // only if lengths matched; use combining marks: "é" is ONE grapheme
    // in TWO code units, so "éab" (3 graphemes) and "abcd" (4) serialize
    // to the same length.)
    const plain = article("memo-a", "abcd");
    const combining = article("memo-b", "éab");
    expect(textLengthsOf(plain).total).toBe(4);
    expect(textLengthsOf(combining).total).toBe(3);
  });
});
