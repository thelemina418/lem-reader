import { ArticleSchema } from "../../src/content/schema";

/** Issue #182 — synthetic, network-free article with exactly `entries`
 * body headings (so `entries + 1` contents entries, Top included), shaped
 * like the reported PDF import: mostly h2 sections with an h3 every few,
 * each followed by short prose, and long enough (~1,000 headings × ~330
 * graphemes) to open on the windowed paginated surface. Every heading text
 * is unique so a spec can target any entry by name. */
export function manyHeadingsArticle(entries = 1000) {
  const blocks: unknown[] = [];
  for (let i = 1; i <= entries; i++) {
    const sub = i % 4 === 0;
    blocks.push({
      kind: "heading",
      level: sub ? 3 : 2,
      content: [{ text: `${sub ? "Subsection" : "Section"} ${i}`, marks: [] }],
    });
    blocks.push({
      kind: "paragraph",
      content: [
        {
          text:
            `Passage ${i}. ` +
            "The letters crossed the ocean slowly and each answer arrived weeks late. ".repeat(4),
          marks: [],
        },
      ],
    });
  }
  return ArticleSchema.parse({
    id: `many-headings-${entries}`,
    revision: 1,
    lang: "en",
    provenance: {
      title: `A work with ${entries} sections`,
      retrievedAt: "2026-01-01T00:00:00Z",
      originalHtmlHash: `synthetic-many-headings-${entries}-v1`,
    },
    blocks,
  });
}
