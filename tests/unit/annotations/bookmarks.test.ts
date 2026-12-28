// tests/unit/annotations/bookmarks.test.ts
import { describe, expect, it } from "vitest";
import { ArticleSchema, type Block } from "../../../src/content/schema";
import { applyCorrections, blockTargetFor } from "../../../src/content/corrections/engine";
import {
  bookmarkFor,
  resolveBookmark,
  resolveBookmarks,
} from "../../../src/reader/annotations/bookmarks";
import { stopModel } from "../../../src/reader/blockStepping";

const p = (text: string): Block => ({ kind: "paragraph", content: [{ text, marks: [] }] });
const reading = (blocks: Block[], revision = 1) =>
  ArticleSchema.parse({
    id: "a",
    revision,
    lang: "en",
    provenance: {
      title: "A",
      retrievedAt: "2026-10-01T00:00:00.000Z",
      originalHtmlHash: `sha256:a${revision}`,
    },
    blocks,
    footnotes: [],
  });
const LONG = `${"word ".repeat(60)}end.`;
const article = reading([p("One."), p(LONG), p("Yes."), p("Three."), p("Yes.")]);
const at = (n: number, from = article) =>
  bookmarkFor(from, stopModel(from).stops[n]!, `b${n}`, `2026-12-0${n + 1}T00:00:00.000Z`);

describe("bookmarks", () => {
  it("remember a block by whole words of its opening", () => {
    const { quote } = at(1);
    expect(quote.exact.length).toBeLessThanOrEqual(160);
    expect(quote.exact.endsWith("word")).toBe(true);
    expect(at(0).quote.exact).toBe("One.");
  });

  it("keep one very long word's opening", () => {
    const solid = reading([p("x".repeat(400))]);
    expect(at(0, solid).quote.exact).toBe("x".repeat(160));
  });

  it("tell two blocks with the same words apart", () => {
    expect(resolveBookmark(article, at(2))?.stop?.key).toBe("2.0");
    expect(resolveBookmark(article, at(4))?.stop?.key).toBe("4.0");
  });

  it("follow their block when a later version moves it, and admit a lost one", () => {
    const later = reading([p("A new opening."), p("Three."), p("One.")], 2);
    const found = resolveBookmarks(later, [at(0), at(1), at(3)]);
    expect(found.map((b) => [b.record.id, b.stop?.key ?? null])).toEqual([
      ["b3", "1.0"],
      ["b0", "2.0"],
      ["b1", null],
    ]);
  });

  it("leave with a hidden block, rather than counting as lost", () => {
    const hidden = applyCorrections(article, [
      {
        id: "c1",
        kind: "hide",
        createdAt: "2026-12-01T00:00:00.000Z",
        target: blockTargetFor(article, [3]),
      } as never,
    ]).article;
    expect(hidden.blocks).toHaveLength(4);
    expect(resolveBookmark(hidden, at(3))).toBeNull();
  });
});
