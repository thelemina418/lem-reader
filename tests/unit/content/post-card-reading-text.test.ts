// tests/unit/content/post-card-reading-text.test.ts
// Spec #81 / issue #84 — a post card's text is reading text: it counts
// toward the estimated reading time (which reads mainTextLength), while the
// card's provider label, author line and link text do not.
import { describe, expect, it } from "vitest";
import { mainTextLength, normalizeText } from "../../../src/content/normalizeText";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";

const article = (blocks: unknown[]): CanonicalArticle =>
  ArticleSchema.parse({
    id: "post-card-reading",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.org/post",
      title: "A post",
      retrievedAt: "2026-11-28T09:00:00Z",
      originalHtmlHash: "0".repeat(64),
    },
    blocks,
    footnotes: [],
  });

const intro = { kind: "paragraph", content: [{ text: "Before.", marks: [] }] };
const post = {
  kind: "embed-card",
  embedKind: "post",
  provider: { id: "bluesky", name: "Bluesky" },
  url: "https://bsky.app/profile/did:plc:abc/post/3kgk",
  author: { name: "Rowan Vale", handle: "@rowan.example" },
  text: [[{ text: "First thought.", marks: [] }], [{ text: "Second thought.", marks: [] }]],
  capture: "from-markup",
};

describe("post card text and the estimated reading time (issue #84)", () => {
  it("counts the post's paragraphs and nothing of the card's chrome", () => {
    const withPost = article([intro, post]);
    expect(normalizeText(withPost)).toBe("Before.\nFirst thought.\nSecond thought.");
    expect(mainTextLength(withPost)).toBe("Before.\nFirst thought.\nSecond thought.".length);
    expect(mainTextLength(withPost)).toBeGreaterThan(mainTextLength(article([intro])));
  });
});
