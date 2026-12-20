// Issue #258 — Highlight adjusting: the pure end-moving rules.
import { describe, expect, it } from "vitest";
import {
  ArticleSchema,
  type CanonicalArticle,
  type HighlightRecord,
} from "../../../src/content/schema";
import { deriveQuoteSelector, normalizeText } from "../../../src/content/normalizeText";
import type { TextPositionSelector } from "../../../src/content/normalizeText";
import {
  adjustLimits,
  extentWords,
  placeEnd,
  reextentRecord,
  stepEnd,
} from "../../../src/annotations/adjust";
import { textStamp } from "../../../src/content/sameText";

const article: CanonicalArticle = ArticleSchema.parse({
  id: "harbour",
  revision: 2,
  lang: "en",
  provenance: {
    title: "Harbour",
    retrievedAt: "2026-01-01T00:00:00.000Z",
    originalHtmlHash: "0".repeat(64),
  },
  blocks: [
    { kind: "paragraph", content: [{ text: "The ferry leaves at dawn." }] },
    { kind: "unsupported", originalKind: "table", plainDescription: "A table." },
    { kind: "paragraph", content: [{ text: "Fog lifts over the harbour." }] },
  ],
  footnotes: [{ id: "fn-1", content: [{ text: "A note about ferries here." }] }],
});

const text = normalizeText(article);
/** The grapheme range of the `nth` occurrence of `exact` (ASCII fixture). */
function range(exact: string, nth = 0): TextPositionSelector {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = text.indexOf(exact, at + 1);
  if (at < 0) throw new Error(`missing ${exact}`);
  return { start: at, end: at + exact.length };
}
const slice = (p: TextPositionSelector) => text.slice(p.start, p.end);

describe("adjustLimits", () => {
  it("keeps a main-text highlight in the main text and a note highlight in its note", () => {
    const main = adjustLimits(article, range("leaves"), []);
    expect(main.lower).toBe(0);
    expect(text.slice(main.upper - "harbour.".length, main.upper)).toBe("harbour.");
    const note = adjustLimits(article, range("about"), []);
    expect(text.slice(note.lower, note.upper)).toBe("A note about ferries here.");
  });

  it("narrows to the gap between the neighboring highlights (touching allowed)", () => {
    const limits = adjustLimits(article, range("leaves"), [range("ferry"), range("dawn.")]);
    expect(limits).toEqual({ lower: range("ferry").end, upper: range("dawn.").start });
  });
});

describe("stepEnd", () => {
  const limits = adjustLimits(article, range("leaves"), []);

  it("moves the end a word forward and back", () => {
    const one = stepEnd(article, range("leaves"), limits, "end", 1, "word");
    expect(slice(one)).toBe("leaves at");
    expect(slice(stepEnd(article, one, limits, "end", -1, "word"))).toBe("leaves");
  });

  it("moves the start a word back, and a character with the modifier", () => {
    expect(slice(stepEnd(article, range("leaves"), limits, "start", -1, "word"))).toBe(
      "ferry leaves",
    );
    expect(slice(stepEnd(article, range("leaves at"), limits, "start", 1, "character"))).toBe(
      "eaves at",
    );
    expect(slice(stepEnd(article, range("leaves at"), limits, "end", -1, "character"))).toBe(
      "leaves a",
    );
  });

  it("never brings the ends closer than one word", () => {
    const extent = range("leaves");
    expect(stepEnd(article, extent, limits, "end", -1, "word")).toBe(extent);
    expect(stepEnd(article, extent, limits, "start", 1, "word")).toBe(extent);
    expect(stepEnd(article, extent, limits, "start", 1, "character")).toBe(extent);
    expect(stepEnd(article, extent, limits, "end", -1, "character")).toBe(extent);
    const two = range("leaves at");
    expect(slice(stepEnd(article, two, limits, "start", 1, "word"))).toBe("at");
  });

  it("stops at a neighboring highlight's edge", () => {
    const fenced = adjustLimits(article, range("leaves"), [range("ferry"), range("at")]);
    const extent = range("leaves");
    expect(stepEnd(article, extent, fenced, "start", -1, "word")).toBe(extent);
    expect(stepEnd(article, extent, fenced, "end", 1, "word")).toBe(extent);
  });

  it("crosses blocks but never rests an end in unsupported content", () => {
    const extent = range("dawn.");
    const next = stepEnd(article, extent, limits, "end", 1, "word");
    expect(slice(next)).toBe("dawn.\nA table.\nFog");
  });

  it("stays inside its note", () => {
    const noteLimits = adjustLimits(article, range("here."), []);
    const extent = range("here.");
    expect(stepEnd(article, extent, noteLimits, "end", 1, "word")).toBe(extent);
  });
});

describe("placeEnd", () => {
  const limits = adjustLimits(article, range("leaves"), []);

  it("snaps a dragged end to whole words", () => {
    const mid = range("dawn").start + 2; // "da|wn"
    expect(slice(placeEnd(article, range("leaves"), limits, "end", mid))).toBe("leaves at dawn.");
    const inFerry = range("ferry").start + 3;
    expect(slice(placeEnd(article, range("leaves"), limits, "start", inFerry))).toBe(
      "ferry leaves",
    );
  });

  it("clamps at the one-word minimum and the neighbors", () => {
    const extent = range("leaves at");
    expect(slice(placeEnd(article, extent, limits, "end", extent.start))).toBe("leaves");
    const fenced = adjustLimits(article, extent, [range("dawn.")]);
    expect(slice(placeEnd(article, extent, fenced, "end", text.length))).toBe("leaves at");
  });

  it("never lands an end in unsupported content", () => {
    const table = range("A table.");
    const placed = placeEnd(article, range("dawn."), limits, "end", table.start + 3);
    expect(slice(placed)).toBe("dawn.");
  });
});

describe("extentWords", () => {
  it("names the first and last word", () => {
    expect(extentWords(article, range("ferry leaves at"))).toEqual({
      first: "ferry",
      last: "at",
      text: "ferry leaves at",
    });
  });
});

describe("reextentRecord", () => {
  it("keeps the highlight's identity and changes only its passage", () => {
    const old = range("leaves");
    const record: HighlightRecord = {
      schemaVersion: 1,
      id: "h-1",
      articleId: "harbour",
      revision: 1,
      fingerprint: "stale",
      position: old,
      quote: deriveQuoteSelector(article, old),
      createdAt: "2026-02-03T04:05:06.000Z",
      tags: ["boats"],
      color: "blue",
      customColor: "#123456",
    } as HighlightRecord;
    const next = range("ferry leaves");
    const moved = reextentRecord(article, record, next);
    expect(moved).toMatchObject({
      id: "h-1",
      createdAt: "2026-02-03T04:05:06.000Z",
      tags: ["boats"],
      color: "blue",
      customColor: "#123456",
      position: next,
      quote: deriveQuoteSelector(article, next),
      revision: 2,
    });
    expect(moved.fingerprint).toBe(textStamp(article).fingerprint);
  });
});
