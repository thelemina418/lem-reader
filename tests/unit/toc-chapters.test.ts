import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../src/content/schema";
import { resolveWorkStructure } from "../../src/content/chapterTargets";
import { currentTocRowKey, deriveToc, tocRowKey } from "../../src/content/toc";
import type { CanonicalArticle } from "../../src/content/types";

/**
 * Issue #189 — an article (not a book) that carries its author's own
 * chapters lists them in Contents, each with its headings nested beneath it
 * (CONTEXT.md **Contents entry**).
 */

const para = (text: string) => ({ kind: "paragraph", content: [{ text }] });
const heading = (level: number, text: string) => ({ kind: "heading", level, content: [{ text }] });

function makeArticle(
  blocks: unknown[],
  outlineChapters?: { blockIndex: number; title: string }[],
): CanonicalArticle {
  return ArticleSchema.parse({
    id: "toc-chapters",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/work.pdf",
      title: "A Work",
      retrievedAt: "2026-01-01T00:00:00Z",
      originalHtmlHash: "sha256:deadbeef",
    },
    blocks,
    ...(outlineChapters !== undefined
      ? {
          ingestionMeta: {
            source: "pdf",
            originalHtmlHash: "sha256:deadbeef",
            extractionConfidence: "high",
            extractionWarnings: [],
            outlineChapters,
          },
        }
      : {}),
  });
}

/** The rows as `depth:text` lines — the shape a reader hears. */
const shape = (article: CanonicalArticle) =>
  deriveToc(article, resolveWorkStructure(article)).map(
    (e) => `${e.depth}:${e.chapterId !== undefined ? "[ch] " : ""}${e.text}`,
  );

describe("deriveToc with publisher chapters", () => {
  it("lists the chapters in order with each chapter's headings nested beneath it", () => {
    const article = makeArticle(
      [
        para("Chapter one opens without a printed heading."),
        heading(2, "Rivers"),
        para("Body."),
        heading(3, "Upstream"),
        para("Body."),
        para("Chapter two opens without a printed heading."),
        heading(2, "Trains"),
        para("Body."),
      ],
      [
        { blockIndex: 0, title: "The River Keepers" },
        { blockIndex: 5, title: "Night Trains" },
      ],
    );
    expect(shape(article)).toEqual([
      "0:Top of article",
      "0:[ch] The River Keepers",
      "1:Rivers",
      "2:Upstream",
      "0:[ch] Night Trains",
      "1:Trains",
    ]);
  });

  it("a chapter whose first heading reads as its title stands for that heading", () => {
    const article = makeArticle(
      [
        heading(2, "Chapter 1: The River Keepers"),
        para("Body."),
        heading(3, "Upstream"),
        para("Body."),
        heading(5, "A note"),
        heading(2, "CHAPTER 2 —  Night trains."),
        para("Body."),
      ],
      [
        { blockIndex: 0, title: "Chapter 1. The river keepers" },
        { blockIndex: 5, title: "Chapter 2: Night Trains" },
      ],
    );
    expect(shape(article)).toEqual([
      "0:Top of article",
      "0:[ch] Chapter 1. The river keepers",
      "1:Upstream",
      "3:A note",
      "0:[ch] Chapter 2: Night Trains",
    ]);
    // The row stands for its printed heading: same start, same block.
    const rows = deriveToc(article, resolveWorkStructure(article));
    expect(rows[1]).toMatchObject({ blockIndex: 0, offset: 0 });
  });

  it("a chapter whose title differs from its first heading keeps that heading nested", () => {
    const article = makeArticle(
      [heading(2, "Prologue at the weir"), para("Body."), heading(2, "Second"), para("Body.")],
      [
        { blockIndex: 0, title: "Part One" },
        { blockIndex: 2, title: "Part Two" },
      ],
    );
    expect(shape(article)).toEqual([
      "0:Top of article",
      "0:[ch] Part One",
      "1:Prologue at the weir",
      "0:[ch] Part Two",
      "1:Second",
    ]);
  });

  it("headings before the first chapter stay top-level rows, never an invented chapter", () => {
    const article = makeArticle(
      [
        heading(2, "Foreword"),
        heading(3, "Thanks"),
        para("Front matter."),
        heading(2, "The River Keepers"),
        para("Body."),
        heading(2, "Night Trains"),
        para("Body."),
      ],
      [
        { blockIndex: 3, title: "The River Keepers" },
        { blockIndex: 5, title: "Night Trains" },
      ],
    );
    expect(shape(article)).toEqual([
      "0:Top of article",
      "0:Foreword",
      "1:Thanks",
      "0:[ch] The River Keepers",
      "0:[ch] Night Trains",
    ]);
  });
});

describe("deriveToc without authored chapters is today's flat list", () => {
  it("heading-derived chapters add no rows", () => {
    const article = makeArticle([
      heading(2, "Alpha"),
      para("Alpha body ".repeat(40)),
      heading(3, "Alpha sub"),
      para("Body."),
      heading(2, "Beta"),
      para("Beta body ".repeat(40)),
    ]);
    const structure = resolveWorkStructure(article);
    expect(structure?.destinations.some((d) => d.kind === "chapter")).toBe(true);
    expect(deriveToc(article, structure)).toEqual(deriveToc(article));
  });

  it("generated reading parts add no rows", () => {
    const article = makeArticle(
      Array.from({ length: 400 }, (_, i) =>
        i % 100 === 50 ? heading(3, `Aside ${i}`) : para(`Paragraph ${i} `.repeat(30)),
      ),
    );
    const structure = resolveWorkStructure(article);
    expect(structure?.destinations.some((d) => d.titleSource === "generated")).toBe(true);
    expect(deriveToc(article, structure)).toEqual(deriveToc(article));
  });
});

describe("currentTocRowKey: exactly one row marks the reader's place", () => {
  const article = makeArticle(
    [
      heading(2, "Foreword"), // 0
      para("Front matter."), // 1
      para("Chapter one opens on prose."), // 2
      heading(2, "Rivers"), // 3
      para("Body."), // 4
      heading(2, "Night Trains"), // 5
      para("Body."), // 6
    ],
    [
      { blockIndex: 2, title: "The River Keepers" },
      { blockIndex: 5, title: "Night Trains" },
    ],
  );
  const rows = deriveToc(article, resolveWorkStructure(article));
  const marked = (reported: number | null) => {
    const key = currentTocRowKey(rows, reported);
    const hits = rows.filter((r) => tocRowKey(r) === key);
    expect(hits).toHaveLength(1);
    return hits[0]!.text;
  };

  it("marks Top before anything is reached", () => {
    expect(marked(null)).toBe("Top of article");
  });
  it("marks the heading the reader is in", () => {
    expect(marked(0)).toBe("Foreword");
    expect(marked(3)).toBe("Rivers");
  });
  it("marks the chapter row inside a chapter before its first heading", () => {
    expect(marked(2)).toBe("The River Keepers");
  });
  it("marks the chapter row that stands for its printed heading", () => {
    expect(marked(5)).toBe("Night Trains");
  });
});
