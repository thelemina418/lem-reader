// Issue #208 (ADR 0023) — the "rename-heading" correction: Contents review's
// "Rename", saved as an ordinary correction over the preserved original.
// Through THE engine: the renamed heading drives the Contents, the original
// is untouched (Restore original = the empty list), the refusals, and the
// describer the correction view lists it by.
import { describe, expect, it } from "vitest";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import { ArticleSchema, CorrectionSchema, type Correction } from "../../../src/content/schema";
import { applyCorrections, blockTargetFor } from "../../../src/content/corrections/engine";
import { RENAME_REASONS } from "../../../src/content/corrections/renameHeading";
import { describeCorrection } from "../../../src/content/corrections/describe";
import { reapplyCorrections } from "../../../src/content/corrections/reapply";
import { deriveToc } from "../../../src/content/toc";

const heading = (level: 2 | 3, text: string, marks: object[] = []): Block =>
  ({ kind: "heading", level, content: [{ text, marks }] }) as Block;
const p = (text: string): Block => ({ kind: "paragraph", content: [{ text, marks: [] }] });

const makeArticle = (
  blocks: Block[],
  footnotes: { id: string; content: { text: string; marks: [] }[] }[] = [],
): CanonicalArticle =>
  ArticleSchema.parse({
    id: "rename-article",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Rename Article",
      retrievedAt: "2026-12-01T00:00:00Z",
      originalHtmlHash: "sha256:rename",
    },
    blocks,
    footnotes,
  });

const article = makeArticle([
  heading(2, "Chaptre One"),
  p("The first chapter's prose runs here for a while."),
  heading(3, "A section"),
  p("More prose under the section."),
]);

function rename(at: number, text: string, on: CanonicalArticle = article): Correction {
  return CorrectionSchema.parse({
    kind: "rename-heading",
    id: `r-${at}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    target: blockTargetFor(on, [at])!,
    text,
  });
}

describe("rename-heading correction (issue #208)", () => {
  it("gives the heading the new words and leaves the original untouched", () => {
    const result = applyCorrections(article, [rename(0, "Chapter One")]);
    expect(result.outcomes).toEqual([{ status: "applied" }]);
    expect(deriveToc(result.article).map((e) => e.text)).toEqual([
      "Top of article",
      "Chapter One",
      "A section",
    ]);
    // ADR 0014: the original is never overwritten; no corrections = original.
    expect(article.blocks[0]).toEqual(heading(2, "Chaptre One"));
    expect(applyCorrections(article, []).article).toBe(article);
  });

  it("keeps the heading's level", () => {
    const result = applyCorrections(article, [rename(2, "Sections")]);
    expect(result.article.blocks[2]).toEqual(heading(3, "Sections"));
  });

  it("drops the old marks for the plain new words", () => {
    const marked = makeArticle([heading(2, "Old", [{ type: "em" }]), p("Body text.")]);
    const result = applyCorrections(marked, [rename(0, "New", marked)]);
    expect(result.article.blocks[0]).toEqual(heading(2, "New"));
  });

  it("is not applied when the heading's words are gone", () => {
    const other = makeArticle([heading(2, "Something else"), p("Body text.")]);
    const result = applyCorrections(other, [rename(0, "Chapter One")]);
    expect(result.outcomes[0]!.status).toBe("not-applied");
  });

  it("refuses words the heading already has", () => {
    const result = applyCorrections(article, [rename(0, "Chaptre  One")]);
    expect(result.outcomes[0]).toEqual({ status: "not-applied", reason: RENAME_REASONS.sameText });
  });

  it("refuses a heading that holds a footnote reference", () => {
    const withRef = makeArticle(
      [
        {
          kind: "heading",
          level: 2,
          content: [
            { text: "Notes", marks: [] },
            { text: "1", marks: [{ type: "footnote-ref", footnoteId: "fn-1" }] },
          ],
        } as Block,
        p("Body text."),
      ],
      [{ id: "fn-1", content: [{ text: "The note.", marks: [] }] }],
    );
    const result = applyCorrections(withRef, [rename(0, "Endnotes", withRef)]);
    expect(result.outcomes[0]).toEqual({ status: "not-applied", reason: RENAME_REASONS.footnote });
  });

  it("re-applies on a new original that still has the heading", () => {
    const next = makeArticle([...article.blocks, p("A paragraph reprocessing found.")]);
    const { reapplied, notApplied } = reapplyCorrections(article, next, [rename(0, "Chapter One")]);
    expect(reapplied).toHaveLength(1);
    expect(notApplied).toEqual([]);
  });

  it("says what it did in plain words", () => {
    expect(describeCorrection(rename(0, "Chapter One"))).toBe(
      "Renamed the heading “Chaptre One” to “Chapter One”",
    );
  });

  it("refuses an empty name at the schema", () => {
    expect(() => rename(0, "   ")).toThrow();
  });
});
