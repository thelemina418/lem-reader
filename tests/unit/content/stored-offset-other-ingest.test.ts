// Issue #144 — a reading position saved against another device's ingest of
// the same address (same id, same revision number, different words) names
// other words: its offset must never be applied to this text. A position
// carries no quote to re-match, so it opens at the top. Positions saved
// before #144 (no textId) keep their single-device behaviour.
import { describe, expect, it } from "vitest";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { storedOffsetInShown } from "../../../src/content/corrections/positions";
import { textIdOf, textStamp } from "../../../src/content/sameText";

function ingest(words: string): CanonicalArticle {
  return ArticleSchema.parse({
    id: "same-address",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/post",
      title: "Post",
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: "0".repeat(64),
    },
    blocks: [
      { kind: "paragraph", content: [{ text: "An opening paragraph both copies share." }] },
      { kind: "paragraph", content: [{ text: words }] },
    ],
  });
}

const local = ingest("This device saved the page before the author rewrote its ending.");
const other = ingest("The other device saved it after, with a different ending entirely.");

function savedAt(article: CanonicalArticle, graphemeOffset: number) {
  return { articleId: article.id, graphemeOffset, ...textStamp(article) };
}

describe("storedOffsetInShown — #144 another device's ingest", () => {
  it("trusts a position saved against this text", () => {
    expect(storedOffsetInShown(savedAt(local, 50), local, [])).toBe(50);
  });

  it("opens at the top for a position saved against another ingest at the same revision", () => {
    expect(textIdOf(other)).not.toBe(textIdOf(local));
    expect(storedOffsetInShown(savedAt(other, 50), local, [])).toBe(0);
  });

  it("keeps a pre-#144 position (no textId) as before", () => {
    const legacy = { articleId: local.id, revision: 1, graphemeOffset: 50 };
    expect(storedOffsetInShown(legacy, local, [])).toBe(50);
  });
});
