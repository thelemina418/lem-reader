// Issue #101 — the heavy-library seed's contract (tests/fixtures/heavyLibrary.ts).
// #102 and #103 measure against the same rows, so the seed must stay
// deterministic, at its documented scale, and anchor every highlight to a
// unique passage (an ambiguous/orphan highlight would measure a different
// code path than a real library's).
import { describe, expect, it } from "vitest";
import { heavyLibrary } from "../../fixtures/heavyLibrary";
import { resolveQuoteSelector } from "../../../src/content/normalizeText";

describe("heavyLibrary seed", () => {
  const small = { articles: 12, longArticles: 2, paragraphsPerLongArticle: 60, highlights: 80 };

  it("is deterministic: the same options build byte-identical rows", () => {
    expect(JSON.stringify(heavyLibrary(small))).toBe(JSON.stringify(heavyLibrary(small)));
  });

  it("builds the documented default scale", () => {
    const lib = heavyLibrary();
    expect(lib.articles).toHaveLength(300);
    expect(lib.highlights.length).toBeGreaterThanOrEqual(2900);
    expect(lib.notes.length).toBeGreaterThan(1000);
    expect(lib.articleNotes).toHaveLength(400);
    expect(lib.readingSessions).toHaveLength(2000);
    expect(lib.locations).toHaveLength(200);
    // Book-length articles first: the natural one to open in a measurement.
    expect(lib.articleIds[0]).toBe("heavy-000");
    expect(JSON.stringify(lib.articles[0]).length).toBeGreaterThan(200_000);
  }, 60_000);

  it("anchors every highlight to exactly its own passage", () => {
    const lib = heavyLibrary(small);
    const byId = new Map(lib.articles.map((a) => [a.id, a]));
    for (const h of lib.highlights) {
      const article = byId.get(h.articleId)!;
      expect(resolveQuoteSelector(article, h.quote, h.position)).toEqual(h.position);
      expect(h.quote.exact).toMatch(/^The a\d+p\d+s\d+ .*\.$/);
    }
  });

  it("attaches notes to seeded highlights only", () => {
    const lib = heavyLibrary(small);
    const ids = new Set(lib.highlights.map((h) => h.id));
    for (const note of lib.notes) expect(ids.has(note.highlightId)).toBe(true);
  });
});
