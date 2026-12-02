// Issue #124 — seam 1: hiding an unsupported-content notice from reading.
// The reader presses "Hide this notice" on a block of the article they are
// READING (the corrected article); the engine builds the same hide
// correction the Correction view's X would, so the block becomes an
// ordinary hidden block. Offered only on unsupported blocks.

import { describe, expect, it } from "vitest";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import { ArticleSchema, type Correction } from "../../../src/content/schema";
import { applyCorrections, noticeHideCorrection } from "../../../src/content/corrections/engine";
import { normalizeText } from "../../../src/content/normalizeText";

const paragraph = (text: string): Block => ({ kind: "paragraph", content: [{ text, marks: [] }] });
const unsupported = (plainDescription: string): Block => ({
  kind: "unsupported",
  originalKind: "embedded-video",
  plainDescription,
});

const makeArticle = (blocks: Block[]): CanonicalArticle =>
  ArticleSchema.parse({
    id: "notice-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/notice",
      title: "Notice Article",
      retrievedAt: "2026-12-02T00:00:00Z",
      originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    blocks,
    footnotes: [],
  });

let seq = 0;
const meta = () => ({ id: `n-${++seq}`, createdAt: "2026-12-02T10:00:00.000Z" });

const article = () =>
  makeArticle([
    paragraph("The ferry leaves at dawn."),
    unsupported("An embedded video of the harbour."),
    paragraph("Gulls follow it out past the breakwater."),
    unsupported("An interactive map of the coast."),
    paragraph("The far shore comes into view."),
  ]);

describe("hide an unsupported notice from reading (#124)", () => {
  it("builds a hide correction for the block as read, and the block leaves reading", () => {
    const original = article();
    const result = applyCorrections(original, []);
    const correction = noticeHideCorrection(result, result.article.blocks[1]!, meta());
    expect(correction?.kind).toBe("hide");

    const after = applyCorrections(original, [correction!]);
    expect(after.outcomes).toEqual([{ status: "applied" }]);
    expect(after.article.blocks.map((b) => b.kind)).toEqual([
      "paragraph",
      "paragraph",
      "unsupported",
      "paragraph",
    ]);
    // Dimmed in the Correction view: present there, marked hidden.
    expect(after.view.blocks.map((b) => b.hidden)).toEqual([false, true, false, false, false]);
  });

  it("finds the block as read when earlier corrections have hidden other blocks", () => {
    const original = article();
    const first = noticeHideCorrection(
      applyCorrections(original, []),
      original.blocks[1]!,
      meta(),
    )!;
    const corrections: Correction[] = [first];
    const result = applyCorrections(original, corrections);
    // The second notice is now reading block 2 (view block 3).
    const shown = result.article.blocks[2]!;
    expect(shown.kind).toBe("unsupported");
    const second = noticeHideCorrection(result, shown, meta())!;
    const after = applyCorrections(original, [...corrections, second]);
    expect(after.outcomes.map((o) => o.status)).toEqual(["applied", "applied"]);
    expect(after.view.blocks.map((b) => b.hidden)).toEqual([false, true, false, true, false]);
    expect(normalizeText(after.article)).toBe(
      "The ferry leaves at dawn.\nGulls follow it out past the breakwater.\nThe far shore comes into view.",
    );
  });

  it("is never offered on prose", () => {
    const result = applyCorrections(article(), []);
    expect(noticeHideCorrection(result, result.article.blocks[0]!, meta())).toBeNull();
  });

  it("is not offered when the hide couldn't be kept (no text around to find it by)", () => {
    const lone = makeArticle([unsupported("An embedded video.")]);
    const result = applyCorrections(lone, []);
    expect(noticeHideCorrection(result, result.article.blocks[0]!, meta())).toBeNull();
  });

  it("is not offered for a block that isn't in the article being read", () => {
    const result = applyCorrections(article(), []);
    expect(noticeHideCorrection(result, unsupported("Elsewhere."), meta())).toBeNull();
  });
});
