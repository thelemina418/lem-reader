// Issue #236 — the pure work-structure seam (src/content/structure.ts).
//
// Derivation turns the canonical article into stable chapter/reading-part
// destinations; validation accepts a persisted snapshot only when its
// revision and ranges match the row's canonical content exactly; resolution
// maps a canonical offset onto its chapter/part. These are the honesty
// guarantees the reader orientation (and, later, Collections chapter
// targets) stand on: destinations are source ranges — never page indices or
// title uniqueness — and generated reading parts never masquerade as
// author-written chapters.

import { describe, expect, it } from "vitest";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import {
  deriveWorkStructure,
  formatOrientationLabel,
  resolveWorkPosition,
  structureLeaves,
  validateWorkStructure,
  PART_TARGET_GRAPHEMES,
  structureSourceOf,
} from "../../../src/content/structure";
import { articleGraphemeIndex } from "../../../src/content/normalizeText";

const paragraph = (text: string): Block => ({
  kind: "paragraph",
  content: [{ text, marks: [] }],
});

const heading = (level: 2 | 3 | 4 | 5 | 6, text: string): Block => ({
  kind: "heading",
  level,
  content: [{ text, marks: [] }],
});

const makeArticle = (
  blocks: Block[],
  overrides: Partial<CanonicalArticle> = {},
): CanonicalArticle => ({
  id: "structure-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/structure",
    title: "Structure Article",
    retrievedAt: "2026-08-07T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks,
  footnotes: [],
  ...overrides,
});

describe("reader-facing source orientation", () => {
  it("hides generated parts without changing saved structural destinations", () => {
    const article = makeArticle([paragraph("x".repeat(PART_TARGET_GRAPHEMES * 3))]);
    const structure = deriveWorkStructure(article)!;
    const saved = JSON.stringify(structure);
    expect(structure.destinations.length).toBeGreaterThan(1);
    for (const destination of structure.destinations) {
      expect(
        formatOrientationLabel(resolveWorkPosition(article, structure, destination.startOffset)),
      ).toBe("");
    }
    expect(JSON.stringify(structure)).toBe(saved);
  });

  it("uses heading text, never invented authorial chapter or part counters", () => {
    const article = makeArticle([
      heading(2, "Origins"),
      paragraph("a".repeat(100)),
      heading(2, "Consequences"),
      paragraph("b".repeat(100)),
    ]);
    const structure = deriveWorkStructure(article)!;
    const position = resolveWorkPosition(article, structure, 0);
    expect(position?.chapter?.titleSource).toBe("heading");
    expect(formatOrientationLabel(position)).toBe("Origins");
  });
});

describe("deriveWorkStructure — derivation from canonical content", () => {
  it("derives a single generated part for a short headingless work", () => {
    const article = makeArticle([paragraph("Calm prose."), paragraph("More calm prose.")]);
    const structure = deriveWorkStructure(article)!;
    expect(structure.destinations).toHaveLength(1);
    const [only] = structure.destinations;
    expect(only?.kind).toBe("part");
    expect(only?.titleSource).toBe("generated");
    expect(only?.title).toBe("Part 1");
    expect(only?.parentChapterId).toBeUndefined();
    // Exact canonical coverage.
    expect(only?.startOffset).toBe(0);
    expect(only?.endOffset).toBe(articleGraphemeIndex(article).totalGraphemes);
  });

  it("derives chapters from the shallowest heading level", () => {
    const article = makeArticle([
      heading(2, "First chapter"),
      paragraph("Body one."),
      heading(3, "A subsection stays inside"),
      paragraph("Body two."),
      heading(2, "Second chapter"),
      paragraph("Body three."),
    ]);
    const structure = deriveWorkStructure(article)!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.title)).toEqual(["First chapter", "Second chapter"]);
    expect(chapters.map((c) => c.titleSource)).toEqual(["heading", "heading"]);
    // The h3 is NOT a chapter boundary: it stays inside the first chapter.
    expect(chapters).toHaveLength(2);
    // No parts: both chapters are small.
    expect(structure.destinations).toHaveLength(2);
  });

  it("subdivides a long chapter into honest generated reading parts", () => {
    const filler = (n: number) =>
      `Sentence ${n} carries the running prose of a genuinely long chapter.`;
    const long = Array.from({ length: 700 }, (_, i) => paragraph(filler(i)));
    const article = makeArticle([heading(2, "One long chapter"), ...long]);
    const structure = deriveWorkStructure(article)!;
    const parts = structure.destinations.filter((d) => d.kind === "part");
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) {
      expect(part.titleSource).toBe("generated");
      expect(part.title).toBe(
        `Part ${structure.destinations.filter((d) => d.kind === "part").indexOf(part) + 1}`,
      );
      expect(part.parentChapterId).toBe(structure.destinations[0]?.id);
    }
    // Parts keep each destination near the target, except the last remainder.
    for (const part of parts.slice(0, -1)) {
      const length = part.endOffset - part.startOffset;
      expect(length).toBeGreaterThanOrEqual(PART_TARGET_GRAPHEMES * 0.5);
    }
  });

  it("keeps duplicate headings distinct destinations", () => {
    const article = makeArticle([
      heading(2, "Reflections"),
      paragraph("First reflections."),
      heading(2, "Reflections"),
      paragraph("Second reflections."),
    ]);
    const structure = deriveWorkStructure(article)!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters).toHaveLength(2);
    // Distinct source ranges, not title-derived identity.
    expect(chapters[0]?.startBlock).not.toBe(chapters[1]?.startBlock);
    expect(chapters[0]?.id).not.toBe(chapters[1]?.id);
    expect(chapters[1]?.startOffset).toBeGreaterThan(chapters[0]!.endOffset - 1);
  });

  it("covers leading text, zero-text visual blocks, and trailing text", () => {
    const article = makeArticle([
      paragraph("Lead-in prose before any heading."),
      { kind: "figure", alt: "A chart", caption: [] },
      heading(2, "Only chapter"),
      paragraph("Body."),
      { kind: "figure", alt: "Trailing image", caption: [] },
      paragraph("Trailing prose."),
    ]);
    const structure = deriveWorkStructure(article)!;
    const index = articleGraphemeIndex(article);
    expect(structure.destinations[0]?.startOffset).toBe(0);
    expect(structure.destinations.at(-1)?.endOffset).toBe(index.totalGraphemes);
    // Chapter boundary sits AT the heading block's offset: the chapter owns
    // the leading text before it (its range starts at the work start), and
    // the heading offset maps inside the chapter range.
    const chapter = structure.destinations.find((d) => d.kind === "chapter");
    expect(chapter?.startBlock).toBe(0);
    expect(chapter?.startOffset).toBe(0);
    const headingOffset = index.blockStartOffsets[2]!;
    expect(chapter!.startOffset <= headingOffset && headingOffset < chapter!.endOffset).toBe(true);
  });

  it("keeps footnote bodies covered by the final destination", () => {
    const article = makeArticle([heading(2, "Chapter"), paragraph("Body text.")], {
      footnotes: [{ id: "fn-1", content: [{ text: "A footnote body.", marks: [] }] }],
    });
    const structure = deriveWorkStructure(article)!;
    const index = articleGraphemeIndex(article);
    expect(index.footnoteRows.length).toBe(1);
    const last = structure.destinations.at(-1)!;
    expect(last.endOffset).toBe(index.totalGraphemes);
    expect(last.endOffset).toBeGreaterThan(index.blockStartOffsets[article.blocks.length]!);
  });

  it("is deterministic: same content derives byte-identical structures", () => {
    const blocks = [
      heading(2, "One"),
      paragraph("Prose."),
      heading(2, "Two"),
      paragraph("More prose."),
    ];
    const a = deriveWorkStructure(makeArticle(blocks))!;
    const b = deriveWorkStructure(makeArticle(blocks, { id: "another-id", revision: 3 }))!;
    // Range identity is content-derived: same ranges (ids differ only by
    // nothing — ids encode ranges; revision rides the structure record).
    expect(b.destinations.map((d) => [d.id, d.startOffset, d.endOffset])).toEqual(
      a.destinations.map((d) => [d.id, d.startOffset, d.endOffset]),
    );
    expect(b.revision).toBe(3);
    expect(a.revision).toBe(1);
  });
});

describe("deriveWorkStructure — publisher outline evidence", () => {
  it("prefers publisher evidence matched in source order", () => {
    const article = makeArticle([
      heading(3, "Preface"), // shallowest-level noise: not a publisher chapter
      paragraph("Front matter."),
      heading(2, "The Stalin School"), // publisher chapter 1 — evidence wins over h3 depth logic
      paragraph("Body."),
      heading(2, "Falsification"),
      paragraph("Body."),
      heading(3, "Study"),
      paragraph("Body."),
      heading(2, "Trotsky"),
      paragraph("Body."),
    ]);
    // Without evidence the shallowest level (h3) would divide; with it the
    // publisher's h2 chapters are the honest divisions.
    const structure = deriveWorkStructure(article, [
      "The Stalin School",
      "Falsification",
      "Trotsky",
    ])!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.title)).toEqual(["The Stalin School", "Falsification", "Trotsky"]);
    expect(chapters.map((c) => c.titleSource)).toEqual(["publisher", "publisher", "publisher"]);
    // Chapter 1 owns the preface (leading text).
    expect(chapters[0]?.startOffset).toBe(0);
  });

  it("falls back to heading-derived sections when evidence does not reconcile", () => {
    const article = makeArticle([
      heading(2, "One"),
      paragraph("A."),
      heading(2, "Two"),
      paragraph("B."),
    ]);
    // A missing chapter: the index lists a title the body never carries.
    const structure = deriveWorkStructure(article, ["One", "Never Published"])!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.titleSource)).toEqual(["heading", "heading"]);
    expect(chapters.map((c) => c.title)).toEqual(["One", "Two"]);
  });

  it("falls back when a publisher label also names an earlier subsection", () => {
    const article = makeArticle([
      heading(2, "One"),
      paragraph("First chapter."),
      heading(3, "Repeat"),
      paragraph("A subsection, not the publisher's second chapter."),
      heading(2, "Repeat"),
      paragraph("Second chapter."),
      heading(2, "Last"),
      paragraph("Final chapter."),
    ]);
    const structure = deriveWorkStructure(article, ["One", "Repeat", "Last"])!;
    expect(structure).toEqual(deriveWorkStructure(article));
    expect(structure.destinations.map((d) => d.startBlock)).toEqual([0, 4, 6]);
    expect(structure.destinations.every((d) => d.titleSource === "heading")).toBe(true);
  });

  it("does not guess publisher chapters from repeated index labels", () => {
    const article = makeArticle([
      heading(2, "Reflections"),
      paragraph("First reflections."),
      heading(2, "Reflections"),
      paragraph("Second reflections."),
    ]);
    expect(deriveWorkStructure(article, ["Reflections", "Reflections"])).toEqual(
      deriveWorkStructure(article),
    );
  });

  it("refuses single-entry evidence (one chapter divides nothing)", () => {
    const article = makeArticle([
      heading(2, "One"),
      paragraph("A."),
      heading(2, "Two"),
      paragraph("B."),
    ]);
    const withEvidence = deriveWorkStructure(article, ["One"]);
    const withoutEvidence = deriveWorkStructure(article);
    expect(withEvidence).toEqual(withoutEvidence);
  });
});

describe("deriveWorkStructure — PDF outline chapters (issue #121)", () => {
  // A magazine issue: three articles, each with display-size pull quotes
  // (which ingest makes level-2 headings) inside it.
  const issueBlocks = (): Block[] => [
    paragraph("Cover lines and the contents page."),
    heading(2, "THE RIVER KEEPERS"),
    paragraph("First article body."),
    heading(2, "\u201cWe waited all night.\u201d"),
    paragraph("More of the first article."),
    heading(2, "Night Trains of the North"),
    paragraph("Second article body."),
    heading(2, "\u201cThe line never closed.\u201d"),
    paragraph("Advertisement between articles."),
    paragraph("A third article begins without a heading."),
    paragraph("Third article body."),
  ];
  const issue = (
    outlineChapters: { blockIndex: number; title: string }[],
    blocks = issueBlocks(),
  ): CanonicalArticle =>
    makeArticle(blocks, {
      ingestionMeta: {
        source: "pdf",
        originalHtmlHash: "sha256:x",
        extractionConfidence: "high",
        extractionWarnings: [],
        outlineChapters,
      },
    });
  const chaptersOf = (article: CanonicalArticle) =>
    deriveWorkStructure(structureSourceOf(article))!.destinations.filter(
      (d) => d.kind === "chapter",
    );

  it("each outline entry starts a chapter named by the outline; pull quotes stay inside", () => {
    const chapters = chaptersOf(
      issue([
        { blockIndex: 1, title: "The River Keepers" },
        { blockIndex: 5, title: "Night trains" },
        { blockIndex: 9, title: "Third article" },
      ]),
    );
    expect(chapters.map((c) => [c.title, c.titleSource, c.startBlock])).toEqual([
      ["The River Keepers", "publisher", 0],
      ["Night trains", "publisher", 5],
      ["Third article", "publisher", 9],
    ]);
    // The ad between articles stays at the end of the article before it.
    expect(chapters[1]!.endBlock).toBe(9);
  });

  it("starts a chapter at a destination block that is not a heading", () => {
    const chapters = chaptersOf(
      issue([
        { blockIndex: 1, title: "The River Keepers" },
        { blockIndex: 9, title: "Third article" },
      ]),
    );
    expect(chapters.map((c) => c.id)).toEqual(["ch-0.b", "ch-9.b"]);
  });

  it("names a chapter whose outline title has no letters with the printed heading", () => {
    const chapters = chaptersOf(
      issue([
        { blockIndex: 1, title: "3" },
        { blockIndex: 5, title: "\u2022" },
        { blockIndex: 9, title: "12" },
      ]),
    );
    expect(chapters.map((c) => [c.title, c.titleSource])).toEqual([
      ["THE RIVER KEEPERS", "heading"],
      ["Night Trains of the North", "heading"],
      // No printed heading at the destination: the outline's own text stays.
      ["12", "publisher"],
    ]);
  });

  it("falls back to the shallowest headings when fewer than two entries land", () => {
    const fallback = chaptersOf(issue([{ blockIndex: 5, title: "Night trains" }]));
    const plain = deriveWorkStructure(makeArticle(issueBlocks()))!.destinations.filter(
      (d) => d.kind === "chapter",
    );
    expect(fallback).toEqual(plain);
    expect(fallback.map((c) => c.titleSource)).toEqual([
      "heading",
      "heading",
      "heading",
      "heading",
    ]);
  });

  it("ignores entries outside the blocks or out of order", () => {
    const chapters = chaptersOf(
      issue([
        { blockIndex: 1, title: "The River Keepers" },
        { blockIndex: 99, title: "Nowhere" },
        { blockIndex: 5, title: "Night trains" },
        { blockIndex: 3, title: "Backwards" },
        { blockIndex: 5, title: "Duplicate" },
      ]),
    );
    expect(chapters.map((c) => c.title)).toEqual(["The River Keepers", "Night trains"]);
  });

  it("re-derives the same chapter ids from a saved article", () => {
    const article = issue([
      { blockIndex: 1, title: "The River Keepers" },
      { blockIndex: 5, title: "Night trains" },
      { blockIndex: 9, title: "Third article" },
    ]);
    const saved = JSON.parse(JSON.stringify(article)) as CanonicalArticle;
    expect(chaptersOf(saved).map((c) => c.id)).toEqual(chaptersOf(article).map((c) => c.id));
    expect(chaptersOf(saved).map((c) => c.id)).toEqual(["ch-0.b", "ch-5.b", "ch-9.b"]);
  });
});

describe("deriveWorkStructure — the reference index/heading disagreement (issue #237)", () => {
  // The motivating shape: a publisher index whose ordinals and typography
  // disagree with the body's own heading hierarchy. Evidence wins only when
  // it still reconciles strictly — the publisher's own occurrence numbering
  // corroborated by the document's occurrence order.
  const h1 = (text: string): Block => ({
    kind: "heading",
    level: 1,
    content: [{ text, marks: [] }],
  });

  function disagreementArticle(): CanonicalArticle {
    return makeArticle([
      paragraph("Front matter."),
      heading(2, "Introduction"),
      paragraph("Opening prose."),
      heading(2, "The Early Benches"),
      paragraph("Bench prose."),
      heading(2, "Letters to the Guild"),
      paragraph("First letter run."),
      heading(2, "Letters to the Guild"),
      paragraph("Second letter run."),
      heading(2, "Letters to the Guild"),
      paragraph("Third letter run."),
      heading(2, "APPENDIX The Final Repair Log"),
      paragraph("Appendix prose."),
      heading(2, "The Long Silence"),
      paragraph("Silence prose."),
      heading(2, "Session of March 29"),
      paragraph("Session prose."),
    ]);
  }

  it("resolves an ordinal-numbered repeated group to successive occurrences with verbatim titles", () => {
    // The publisher's own disambiguation: bare first entry, then "(2)",
    // "(3)" — corroborated by exactly three occurrences in order.
    const evidence = [
      "Introduction",
      "The Early Benches",
      "Letters to the Guild",
      "Letters to the Guild (2)",
      "Letters to the Guild (3)",
      "APPENDIX: The Final Repair Log",
      "The Long Silence",
    ];
    const structure = deriveWorkStructure(disagreementArticle(), evidence)!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.title)).toEqual(evidence);
    expect(chapters.every((c) => c.titleSource === "publisher")).toBe(true);
    // The publisher's h2 chapters; the h2 "Session of March 29" stays
    // INSIDE "The Long Silence" — the index outranks the heading hierarchy.
    expect(chapters).toHaveLength(7);
    expect(chapters.some((c) => c.title === "Session of March 29")).toBe(false);
    // Letter chapters sit on the three successive occurrences.
    const letters = chapters.filter((c) => c.title.startsWith("Letters"));
    expect(letters.map((c) => c.startBlock)).toEqual([5, 7, 9]);
  });

  it("tolerates index-typography punctuation the heading does not carry", () => {
    // "APPENDIX: The Final Repair Log" (index colon) vs the heading's
    // "APPENDIX The Final Repair Log" (<br> collapsed to a space) — the
    // destination title keeps the publisher's verbatim entry.
    const article = makeArticle([
      heading(2, "One"),
      paragraph("A."),
      heading(2, "APPENDIX The Final Repair Log"),
      paragraph("Appendix."),
      heading(2, "Two"),
      paragraph("B."),
    ]);
    const structure = deriveWorkStructure(article, [
      "One",
      "APPENDIX: The Final Repair Log",
      "Two",
    ])!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.titleSource)).toEqual(["publisher", "publisher", "publisher"]);
    expect(chapters[1]?.title).toBe("APPENDIX: The Final Repair Log");
  });

  it.each([
    ["Collected Essays", "Introduction", "Appendix"],
    ["Introduction", "Collected Essays", "Appendix"],
  ])(
    "keeps a genuine same-named chapter in an outline without a work-root entry: %j",
    (...titles) => {
      const article = makeArticle([
        h1("Collected Essays"),
        ...titles.flatMap((title) => [heading(2, title), paragraph(`Body for ${title}.`)]),
      ]);
      const structure = deriveWorkStructure(
        { ...article, provenanceTitle: "Collected Essays" },
        titles,
      )!;
      const chapters = structure.destinations.filter((d) => d.kind === "chapter");
      expect(chapters.map((c) => c.title)).toEqual(titles);
      expect(chapters.every((c) => c.titleSource === "publisher")).toBe(true);
    },
  );

  it.each([
    ["C++", "C#"],
    ["A/B", "A+B"],
  ])("does not erase meaningful symbols when matching %s against %s", (body, listed) => {
    const article = makeArticle([
      heading(2, body),
      paragraph("Opening."),
      heading(2, "Conclusion"),
      paragraph("Closing."),
    ]);
    expect(deriveWorkStructure(article, [listed, "Conclusion"])).toEqual(
      deriveWorkStructure(article),
    );
  });

  it("skips the work-title entry (the work's own name is not a chapter)", () => {
    const article = makeArticle(
      [
        h1("The Clockmaker's Archive"),
        heading(2, "Introduction"),
        paragraph("A."),
        heading(2, "The Early Benches"),
        paragraph("B."),
      ],
      { provenance: { ...makeArticle([]).provenance, title: "The Clockmaker's Archive" } },
    );
    const structure = deriveWorkStructure(
      { ...article, provenanceTitle: "The Clockmaker's Archive" },
      ["The Clockmaker's Archive", "Introduction", "The Early Benches"],
    )!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.title)).toEqual(["Introduction", "The Early Benches"]);
    expect(chapters.every((c) => c.titleSource === "publisher")).toBe(true);
  });

  it("skips only the FIRST work-title entry — a same-named chapter still claims itself", () => {
    // The index opens with the work's name (the work-root link); a later
    // entry carrying the same text is an honest chapter claim, not another
    // title mention, and reconciles against the body's own heading.
    const article = makeArticle(
      [
        h1("The Clockmaker's Archive"),
        heading(2, "The Clockmaker's Archive"),
        paragraph("A chapter titled like the work itself."),
        heading(2, "The Early Benches"),
        paragraph("B."),
        heading(2, "Coda"),
        paragraph("C."),
      ],
      { provenance: { ...makeArticle([]).provenance, title: "The Clockmaker's Archive" } },
    );
    const structure = deriveWorkStructure(
      { ...article, provenanceTitle: "The Clockmaker's Archive" },
      ["The Clockmaker's Archive", "The Clockmaker's Archive", "The Early Benches", "Coda"],
    )!;
    const chapters = structure.destinations.filter((d) => d.kind === "chapter");
    expect(chapters.map((c) => c.title)).toEqual([
      "The Clockmaker's Archive",
      "The Early Benches",
      "Coda",
    ]);
    expect(chapters.every((c) => c.titleSource === "publisher")).toBe(true);
  });

  it("falls back when the evidence thins to a single entry after the title skip", () => {
    const article = makeArticle(
      [heading(2, "One"), paragraph("A."), heading(2, "Two"), paragraph("B.")],
      { provenance: { ...makeArticle([]).provenance, title: "One" } },
    );
    const source = { ...article, provenanceTitle: "One" };
    expect(deriveWorkStructure(source, ["One", "Two"])).toEqual(deriveWorkStructure(source));
  });

  it("falls back when an explicit ordinal disagrees with the document's occurrence order", () => {
    // "(3)" claimed but only two occurrences exist.
    const article = makeArticle([
      heading(2, "Letters"),
      paragraph("A."),
      heading(2, "Letters"),
      paragraph("B."),
      heading(2, "Coda"),
      paragraph("C."),
    ]);
    expect(deriveWorkStructure(article, ["Letters", "Letters (2)", "Letters (3)"])).toEqual(
      deriveWorkStructure(article),
    );
    // A lone "(2)" without its bare first entry is not the 1..k sequence.
    expect(deriveWorkStructure(article, ["Letters (2)", "Coda"])).toEqual(
      deriveWorkStructure(article),
    );
  });

  it("falls back when the document carries more occurrences than the index numbers", () => {
    const article = makeArticle([
      heading(2, "Letters"),
      paragraph("A."),
      heading(2, "Letters"),
      paragraph("B."),
      heading(2, "Letters"),
      paragraph("C."),
    ]);
    // The index numbered only two of the document's three occurrences.
    expect(deriveWorkStructure(article, ["Letters", "Letters (2)"])).toEqual(
      deriveWorkStructure(article),
    );
  });

  it("still requires whole-set source order (an out-of-order index falls back)", () => {
    const article = makeArticle([
      heading(2, "One"),
      paragraph("A."),
      heading(2, "Two"),
      paragraph("B."),
    ]);
    expect(deriveWorkStructure(article, ["Two", "One"])).toEqual(deriveWorkStructure(article));
  });

  it("the h1 title heading is never a publisher boundary", () => {
    const article = makeArticle([
      h1("Collected Essays"),
      heading(2, "One"),
      paragraph("A."),
      heading(2, "Two"),
      paragraph("B."),
    ]);
    const structure = deriveWorkStructure(article, ["Collected Essays", "One", "Two"]);
    const chapters = structure?.destinations.filter((d) => d.kind === "chapter") ?? [];
    expect(chapters.map((c) => c.title)).not.toContain("Collected Essays");
  });
});

describe("deriveWorkStructure — title artifacts", () => {
  it("a first heading carrying the provenance title is not a fake chapter", () => {
    // Readability keeps the in-page title heading (promoted to h2) — it is
    // the work's name, never one of its chapters.
    const article = makeArticle(
      [heading(2, "No chapters here"), paragraph(fill(60000)), paragraph("tail")],
      { provenance: { ...makeArticle([]).provenance, title: "No chapters here" } },
    );
    const structure = deriveWorkStructure({ ...article, provenanceTitle: "No chapters here" })!;
    expect(structure.destinations.some((d) => d.kind === "chapter")).toBe(false);
    const parts = structure.destinations;
    expect(parts.length).toBeGreaterThanOrEqual(2);
    // A differently-named first heading stays a chapter.
    const withRealChapter = makeArticle([heading(2, "Actually a chapter"), paragraph("Body.")]);
    const s2 = deriveWorkStructure({ ...withRealChapter, provenanceTitle: "Something Else" })!;
    expect(s2.destinations.filter((d) => d.kind === "chapter")).toHaveLength(1);
  });
});

describe("deriveWorkStructure — giant blocks", () => {
  it("cuts parts inside one giant splittable block at safe boundaries", () => {
    // One paragraph far beyond the part target — the giant-prose shape
    // (issue #233). Parts must still tile the whole block.
    const sentence = "The enormous paragraph continues its argument without pause. ";
    const article = makeArticle([
      heading(2, "Giant chapter"),
      paragraph(sentence.repeat(1200)),
      paragraph("A closing note."),
    ]);
    const structure = deriveWorkStructure(article)!;
    const index = articleGraphemeIndex(article);
    const parts = structure.destinations.filter((d) => d.kind === "part");
    expect(parts.length).toBeGreaterThanOrEqual(2);
    // The derived structure passes its own validation gate.
    expect(validateWorkStructure(article, structure)).not.toBeNull();
    // Exact tiling of the work by the LEAF destinations (the chapter is the
    // union of its parts — leaves are the parts here).
    const leaves = structureLeaves(structure);
    let cursor = 0;
    for (const d of leaves) {
      expect(d.startOffset).toBe(cursor);
      cursor = d.endOffset;
    }
    expect(cursor).toBe(index.totalGraphemes);
    // Intra-block cuts stay inside the block's grapheme length.
    for (const part of parts) {
      if (part.endGrapheme !== undefined) {
        expect(part.endGrapheme).toBeLessThanOrEqual(index.perBlockLengths[part.endBlock - 1]!);
        expect(part.startBlock).toBeLessThanOrEqual(part.endBlock - 1);
      }
    }
  });
});

describe("validateWorkStructure", () => {
  const article = makeArticle([
    heading(2, "One"),
    paragraph("Prose one."),
    heading(2, "Two"),
    paragraph("Prose two."),
  ]);
  const valid = deriveWorkStructure(article)!;

  it("accepts a freshly derived structure", () => {
    expect(validateWorkStructure(article, valid)).not.toBeNull();
  });

  it("rejects a revision mismatch", () => {
    expect(validateWorkStructure(article, { ...valid, revision: 2 })).toBeNull();
  });

  it("rejects gaps and overlaps in the tiling", () => {
    const gapped = {
      ...valid,
      destinations: valid.destinations.map((d, i) =>
        i === 1 ? { ...d, startOffset: d.startOffset + 3 } : d,
      ),
    };
    expect(validateWorkStructure(article, gapped)).toBeNull();
    const overlapping = {
      ...valid,
      destinations: valid.destinations.map((d, i) =>
        i === 1 ? { ...d, endOffset: d.endOffset + 3 } : d,
      ),
    };
    expect(validateWorkStructure(article, overlapping)).toBeNull();
  });

  it("rejects a destination whose offsets disagree with its block fields", () => {
    const shifted = {
      ...valid,
      destinations: valid.destinations.map((d, i) =>
        i === 1 ? { ...d, startBlock: d.startBlock + 1 } : d,
      ),
    };
    expect(validateWorkStructure(article, shifted)).toBeNull();
  });

  it("rejects a final destination that abandons the footnotes region", () => {
    const index = articleGraphemeIndex(article);
    const truncated = {
      ...valid,
      destinations: valid.destinations.map((d, i) =>
        i === valid.destinations.length - 1
          ? { ...d, endOffset: Math.max(1, index.totalGraphemes - 1) }
          : d,
      ),
    };
    expect(validateWorkStructure(article, truncated)).toBeNull();
  });

  it("rejects a part pointing at an unknown chapter", () => {
    const article2 = makeArticle([heading(2, "C"), paragraph(fill(30000))]);
    const structure = deriveWorkStructure(article2)!;
    const part = structure.destinations.find((d) => d.kind === "part");
    const broken = {
      ...structure,
      destinations: structure.destinations.map((d) =>
        d.id === part?.id ? { ...d, parentChapterId: "ch-999.b" } : d,
      ),
    };
    expect(validateWorkStructure(article2, broken)).toBeNull();
  });

  it.each(["chapter", "work-level part", "chapter part"] as const)(
    "rejects truncated final block ranges on a %s",
    (kind) => {
      const blocks = [paragraph(fill(30_000)), paragraph("Trailing prose.")];
      const source = makeArticle(
        kind === "work-level part" ? blocks : [heading(2, "One"), ...blocks],
      );
      const structure = deriveWorkStructure(source)!;
      if (kind === "chapter") {
        structure.destinations = structure.destinations.filter((d) => d.kind === "chapter");
      }
      expect(validateWorkStructure(source, structure)).not.toBeNull();
      const final = structureLeaves(structure).at(-1)!;
      final.endBlock -= 1;
      expect(validateWorkStructure(source, structure)).toBeNull();
    },
  );

  it("rejects a final intra-block cut claiming to cover the whole work", () => {
    const structure = deriveWorkStructure(article)!;
    structure.destinations.at(-1)!.endGrapheme = 1;
    expect(validateWorkStructure(article, structure)).toBeNull();
  });

  it("rejects a final range that omits a trailing zero-text visual block", () => {
    const source = makeArticle([paragraph("Prose."), { kind: "figure", alt: "", caption: [] }]);
    const structure = deriveWorkStructure(source)!;
    expect(validateWorkStructure(source, structure)).not.toBeNull();
    structure.destinations.at(-1)!.endBlock -= 1;
    expect(validateWorkStructure(source, structure)).toBeNull();
  });

  it("rejects garbage", () => {
    expect(validateWorkStructure(article, null)).toBeNull();
    expect(validateWorkStructure(article, { destinations: [] })).toBeNull();
  });
});

describe("resolveWorkPosition", () => {
  const article = makeArticle([
    heading(2, "One"),
    paragraph("Prose one."),
    heading(2, "Two"),
    paragraph("Prose two."),
  ]);
  const structure = deriveWorkStructure(article)!;
  const index = articleGraphemeIndex(article);

  it("resolves offsets inside each destination", () => {
    const first = resolveWorkPosition(article, structure, 0);
    expect(first?.destination.kind).toBe("chapter");
    expect(first?.chapterOrdinal).toBe(1);
    expect(first?.chapterTotal).toBe(2);
    const mid = resolveWorkPosition(article, structure, index.blockStartOffsets[2]! + 1);
    expect(mid?.destination.title).toBe("Two");
    expect(mid?.chapterOrdinal).toBe(2);
  });

  it("resolves footnote-region offsets to the final destination", () => {
    const footnoted = makeArticle([heading(2, "One"), paragraph("Body.")], {
      footnotes: [{ id: "fn-1", content: [{ text: "Note body.", marks: [] }] }],
    });
    const structure2 = deriveWorkStructure(footnoted)!;
    const index2 = articleGraphemeIndex(footnoted);
    const row = index2.footnoteRows[0]!;
    const at = resolveWorkPosition(footnoted, structure2, row.start + 1);
    expect(at?.destination).toBe(structure2.destinations.at(-1));
  });

  it("resolves chapterless parts by ordinal", () => {
    const long = makeArticle([paragraph(fill(60000)), paragraph("tail")]);
    const structure = deriveWorkStructure(long)!;
    const leaves = structureLeaves(structure);
    expect(leaves.length).toBeGreaterThanOrEqual(2);
    const second = resolveWorkPosition(long, structure, leaves[1]!.startOffset + 1);
    expect(second?.destination.kind).toBe("part");
    expect(second?.partOrdinal).toBe(2);
    expect(second?.chapter).toBeUndefined();
  });

  it("clamps out-of-range offsets", () => {
    expect(resolveWorkPosition(article, structure, 999_999)?.destination).toBe(
      structure.destinations.at(-1),
    );
    expect(resolveWorkPosition(article, structure, -5)?.destination).toBe(
      structure.destinations[0],
    );
  });
});

const fill = (graphemes: number): string => {
  const sentence = "The running argument keeps its measured pace. ";
  return sentence.repeat(Math.ceil(graphemes / sentence.length)).slice(0, graphemes);
};

describe("regression — footnotes × subdivided final chapter (spec review)", () => {
  it("a derived structure with footnotes and a subdivided final chapter passes its own validation gate", () => {
    // The reviewer's exact shape: chapters whose LAST one is long enough to
    // subdivide, with footnote bodies after the body. The final part runs to
    // totalGraphemes (footnotes included), not to the body end — derivation
    // and validation must agree on that end, or every open rejects the saved
    // snapshot and the freeze contract silently fails.
    const article = makeArticle(
      [
        heading(2, "First"),
        paragraph(fill(30_000)),
        heading(2, "Second"),
        paragraph(fill(30_000)),
        heading(2, "Third"),
        paragraph(fill(30_000)),
      ],
      { footnotes: [{ id: "fn-1", content: [{ text: "A footnote body with text.", marks: [] }] }] },
    );
    const structure = deriveWorkStructure(article)!;
    expect(validateWorkStructure(article, structure)).not.toBeNull();
    // Freeze idempotence: save → read → validate → resolve all agree, and a
    // resolved position in the footnote region lands in the final part.
    const index = articleGraphemeIndex(article);
    const finalPart = structureLeaves(structure).at(-1)!;
    expect(finalPart.endOffset).toBe(index.totalGraphemes);
    expect(
      resolveWorkPosition(article, structure, index.footnoteRows[0]!.start + 1)?.destination.id,
    ).toBe(finalPart.id);
  });
});

describe("schema — ArticleSchema.structure", () => {
  it("round-trips an attached snapshot and hydrates absent fields", async () => {
    const { ArticleSchema } = await import("../../../src/content/schema");
    const article = makeArticle([heading(2, "One"), paragraph(fill(30000)), paragraph("tail")]);
    const structure = deriveWorkStructure(article)!;
    const parsed = ArticleSchema.parse({ ...article, structure });
    expect(parsed.structure).toEqual(structure);
    const legacy = ArticleSchema.parse(article);
    expect(legacy.structure).toBeUndefined();
  });
  it("keeps PDF outline chapter evidence through a stored and exported row (issue #121)", async () => {
    const { ArticleSchema } = await import("../../../src/content/schema");
    const outlineChapters = [
      { blockIndex: 0, title: "One" },
      { blockIndex: 2, title: "3" },
    ];
    const article = makeArticle([heading(2, "One"), paragraph("a"), paragraph("b")], {
      ingestionMeta: {
        source: "pdf",
        originalHtmlHash: "sha256:x",
        extractionConfidence: "high",
        extractionWarnings: [],
        outlineChapters,
      },
    });
    // A bundle export is the row serialized as JSON, parsed on import.
    const imported = ArticleSchema.parse(JSON.parse(JSON.stringify(ArticleSchema.parse(article))));
    expect(imported.ingestionMeta?.outlineChapters).toEqual(outlineChapters);
    expect(deriveWorkStructure(structureSourceOf(imported))).toEqual(
      deriveWorkStructure(structureSourceOf(article)),
    );
    expect(() =>
      ArticleSchema.parse({
        ...article,
        ingestionMeta: {
          ...article.ingestionMeta,
          outlineChapters: [{ blockIndex: -1, title: "x" }],
        },
      }),
    ).toThrow();
  });
});

// Issue #144 — a frozen snapshot names the text it tiles. Another device's
// copy at the same revision number with the same lengths would otherwise
// validate (the tiling checks only lengths and block mapping).
describe("work-structure snapshots across copies", () => {
  it("refuses a snapshot derived from another copy at the same revision", () => {
    const theirs = makeArticle([heading(2, "Origins"), paragraph("a".repeat(100))]);
    const mine = makeArticle([heading(2, "Endings"), paragraph("b".repeat(100))]);
    const snapshot = deriveWorkStructure(theirs)!;
    expect(validateWorkStructure(theirs, snapshot)).not.toBeNull();
    expect(validateWorkStructure(mine, snapshot)).toBeNull();
  });

  it("keeps a snapshot frozen before identities existed valid on this device", () => {
    const article = makeArticle([heading(2, "Origins"), paragraph("a".repeat(100))]);
    const { text: _text, ...legacy } = deriveWorkStructure(article)!;
    expect(validateWorkStructure(article, legacy)).not.toBeNull();
  });
});
