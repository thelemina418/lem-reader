// Spec #68 / #69 — the ONE "same text as before?" check. A stored record
// (reading position, highlight, work-structure snapshot, pagination scope,
// imported row) carries the text stamp it was saved against; it is trusted
// directly only when that stamp matches the article being shown. Otherwise
// the caller re-matches by quote (the cross-revision path).
import { describe, expect, it } from "vitest";
import { isSameText, textStamp } from "../../../src/content/sameText";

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
  it("is the article's monotonic ingest revision", () => {
    const article = { id: "a", revision: 7, title: "Shown" };
    expect(textStamp(article)).toEqual({ revision: 7 });
  });

  it("a record stamped from an article is the same text as that article", () => {
    const article = { id: "a", revision: 9 };
    expect(isSameText(textStamp(article), article)).toBe(true);
  });
});

// Issue #144 — `revision` is a per-device counter: two independent ingests
// of the same address can both be revision 1 with different words. The
// stamp of an article also carries its TEXT IDENTITY (a fingerprint of the
// text itself), which holds across devices.
describe("text identity — a different text never shares a stamp", () => {
  const ingest = (words: string) =>
    ({
      id: "a",
      revision: 1,
      lang: "en",
      blocks: [{ kind: "paragraph", content: [{ text: words, marks: [] }] }],
      footnotes: [],
    }) as unknown as Parameters<typeof textStamp>[0];

  it("two ingests at the same revision with different words are not the same text", () => {
    const mine = ingest("The site as it read on Monday.");
    const theirs = ingest("The site as it read on Friday, after an edit.");
    expect(textStamp(mine)).not.toEqual(textStamp(theirs));
    expect(isSameText(textStamp(theirs), mine)).toBe(false);
  });

  it("two ingests at the same revision with the same words are the same text", () => {
    const mine = ingest("Identical words on both devices.");
    const theirs = ingest("Identical words on both devices.");
    expect(textStamp(mine)).toEqual(textStamp(theirs));
    expect(isSameText(textStamp(theirs), mine)).toBe(true);
  });

  it("a record saved before text identities existed is still trusted at its revision", () => {
    const article = ingest("Saved on this device long ago.");
    expect(isSameText({ revision: 1 }, article)).toBe(true);
  });
});
