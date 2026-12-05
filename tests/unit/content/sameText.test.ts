// Spec #68 / #69 — the ONE "same text as before?" check. A stored record
// (reading position, highlight, work-structure snapshot, pagination scope,
// imported row) carries the text stamp it was saved against; it is trusted
// directly only when that stamp matches the article being shown. Otherwise
// the caller re-matches by quote (the cross-revision path).
import { describe, expect, it } from "vitest";
import {
  isSameOriginal,
  isSameSubstrate,
  isSameText,
  textIdOf,
  textStamp,
} from "../../../src/content/sameText";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { applyCorrections, blockCorrection } from "../../../src/content/corrections/engine";

describe("isSameText — the stored-position trust check", () => {
  it("trusts a record saved against the same revision", () => {
    expect(isSameText({ revision: 3 }, { revision: 3 })).toBe(true);
  });

  it("does not trust a record saved against an older revision (re-match by quote)", () => {
    expect(isSameText({ revision: 2 }, { revision: 3 })).toBe(false);
  });

  it("does not trust a record saved against a newer revision", () => {
    expect(isSameText({ revision: 4 }, { revision: 3 })).toBe(false);
  });

  it("ignores everything except the text stamp", () => {
    const shown = { id: "a", revision: 5, title: "Shown" };
    const stored = { articleId: "a", revision: 5, graphemeOffset: 120 };
    expect(isSameText(stored, shown)).toBe(true);
  });
});

describe("textStamp — what a stored record is stamped with", () => {
  it("is the record's own revision when it carries no text identity", () => {
    const record = { articleId: "a", revision: 7, graphemeOffset: 3 };
    expect(textStamp(record)).toEqual({ revision: 7 });
  });

  it("a record stamped from an article is the same text as that article", () => {
    const article = { id: "a", revision: 9 };
    expect(isSameText(textStamp(article), article)).toBe(true);
  });
});

// Issue #144 — the revision is a per-device counter. Two ingests of one
// address can both be revision 1 with different words (the site changed
// between saves), so the stamp also names the original itself.
function ingest(words: string, revision = 1): CanonicalArticle {
  return ArticleSchema.parse({
    id: "same-address",
    revision,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/post",
      title: "Post",
      retrievedAt: "2026-12-01T00:00:00.000Z",
      originalHtmlHash: "0".repeat(64),
    },
    blocks: [
      { kind: "paragraph", content: [{ text: "The opening line stays the same." }] },
      { kind: "paragraph", content: [{ text: words }] },
    ],
  });
}

describe("#144 — a text identity that holds across devices", () => {
  const onThisDevice = ingest("Then the site was edited before the second save.");
  const onTheOther = ingest("Then the site said something else entirely here.");

  it("gives two ingests with different words different textIds at the same revision", () => {
    expect(textIdOf(onThisDevice)).not.toBe(textIdOf(onTheOther));
    expect(isSameText(textStamp(onTheOther), onThisDevice)).toBe(false);
  });

  it("gives two ingests of the same words the same textId on any device", () => {
    const again = ingest("Then the site was edited before the second save.");
    expect(again).not.toBe(onThisDevice);
    expect(textIdOf(again)).toBe(textIdOf(onThisDevice));
    expect(isSameText(textStamp(again), onThisDevice)).toBe(true);
  });

  it("stamps every record saved from now on with the original's textId", () => {
    expect(textStamp(onThisDevice)).toEqual({ revision: 1, textId: textIdOf(onThisDevice) });
  });

  it("still trusts a record saved before #144 (no textId) on revision alone", () => {
    expect(isSameText({ revision: 1 }, onThisDevice)).toBe(true);
    expect(isSameOriginal({ revision: 1 }, onThisDevice)).toBe(true);
  });

  it("gives a corrected article its original's textId; the fingerprint names the corrections", () => {
    const result = applyCorrections(onThisDevice, []);
    expect(result.article).toBe(onThisDevice);
    const block = result.view.blocks[0]!;
    const hide = blockCorrection("hide", result, block, {
      id: "hide-1",
      createdAt: "2026-12-01T00:00:00.000Z",
    })!;
    const corrected = applyCorrections(onThisDevice, [hide]).article;
    expect(textIdOf(corrected)).toBe(textIdOf(onThisDevice));
    expect(isSameOriginal(textStamp(corrected), onThisDevice)).toBe(true);
    expect(isSameText(textStamp(corrected), onThisDevice)).toBe(false);
  });

  it("isSameSubstrate is the pre-#144 check: revision and fingerprint, not which ingest", () => {
    expect(isSameSubstrate(onTheOther, onThisDevice)).toBe(true);
    expect(isSameSubstrate(ingest("Anything.", 2), onThisDevice)).toBe(false);
  });
});
