// Skipped sections (src/annotations/skips.ts and the adjusting rules for them).
import { describe, expect, it } from "vitest";
import {
  addSkip,
  adjustLimits,
  placeHandle,
  reextentRecord,
  removeSkip,
  stepHandle,
} from "../../../src/annotations/adjust";
import type { AdjustPassage } from "../../../src/annotations/adjust";
import { fullQuoteDisplay, passagePlainText } from "../../../src/annotations/excerpt";
import { sliceRunsForHighlights } from "../../../src/annotations/highlightRanges";
import { quoteText, resolvedSkips, splitAtSkips } from "../../../src/annotations/skips";
import { resolveStoredHighlight } from "../../../src/annotations/storedHighlight";
import { deriveQuoteSelector } from "../../../src/content/normalizeText";
import { HighlightRecordSchema } from "../../../src/content/schema";
import type { CanonicalArticle, HighlightRecord } from "../../../src/content/schema";
import { quoteMarkdown } from "../../../src/portability/markdown";

const TEXT = "one two three four five six seven";
const article = (...texts: string[]): CanonicalArticle =>
  ({
    schemaVersion: 1,
    id: "skips",
    revision: 1,
    lang: "en",
    provenance: { title: "T" },
    blocks: texts.map((text) => ({ kind: "paragraph", content: [{ text, marks: [] }] })),
    footnotes: [],
  }) as unknown as CanonicalArticle;

const span = (word: string, to = word) => ({
  start: TEXT.indexOf(word),
  end: TEXT.indexOf(to) + to.length,
});

const record = (a: CanonicalArticle, position: { start: number; end: number }) =>
  ({
    schemaVersion: 1,
    id: "h",
    articleId: a.id,
    revision: 1,
    position,
    quote: deriveQuoteSelector(a, position),
    createdAt: "2026-12-27T00:00:00.000Z",
    tags: [],
    color: "default",
  }) as HighlightRecord;

const withSkips = (skips: { start: number; end: number }[]) => {
  const a = article(TEXT);
  return reextentRecord(a, record(a, span("two", "six")), span("two", "six"), skips);
};

describe("a highlight with skipped sections", () => {
  it("stores them in its own words and writes … in their place", () => {
    const h = withSkips([span("three"), span("five")]);
    expect(h.quote.exact).toBe("two three four five six");
    expect(h.skips).toEqual([
      { start: 4, end: 9 },
      { start: 15, end: 19 },
    ]);
    expect(quoteText(h)).toBe("two … four … six");
    expect(passagePlainText(h, article(TEXT), h.position)).toBe("two … four … six");
    expect(fullQuoteDisplay(h, article(TEXT), h.position)).toBe("two … four … six");
    expect(quoteMarkdown(null, h)).toBe("> two … four … six");
    expect(HighlightRecordSchema.parse(h)).toEqual(h);
  });

  it("keeps paragraph breaks inside a kept stretch", () => {
    const a = article("alpha beta gamma", "delta epsilon");
    const h = reextentRecord(a, record(a, { start: 0, end: 22 }), { start: 0, end: 22 }, [
      { start: 6, end: 10 },
    ]);
    expect(passagePlainText(h, a, h.position)).toBe("alpha … gamma\n\ndelta");
  });

  it("leaves a highlight without any exactly as it was stored", () => {
    const h = withSkips([]);
    expect("skips" in h).toBe(false);
    expect(quoteText(h)).toBe(h.quote.exact);
  });

  it("is refused by the schema when skips touch, overlap or start the passage", () => {
    const h = withSkips([span("three")]);
    for (const skips of [
      [{ start: 0, end: 3 }],
      [
        { start: 4, end: 9 },
        { start: 9, end: 12 },
      ],
      [],
    ]) {
      expect(HighlightRecordSchema.safeParse({ ...h, skips }).success).toBe(false);
    }
  });

  it("follows its words when the text before it changes", () => {
    const h = withSkips([span("three")]);
    const later = { ...article(`Added words. ${TEXT}`), revision: 2 };
    const at = resolveStoredHighlight(later, h);
    expect(at).toEqual({ start: h.position.start + 13, end: h.position.end + 13 });
    expect(
      resolvedSkips({ record: h, resolvedPosition: at as { start: number; end: number } }),
    ).toEqual([{ start: span("three").start + 13, end: span("three").end + 13 }]);
  });

  it("is never placed over changed words, where a skip would leave out the wrong ones", () => {
    const h = withSkips([span("three")]);
    const changed = { ...article("one two 3 four five six seven"), revision: 2 };
    expect(resolveStoredHighlight(changed, h)).toBe("orphan");
    const { skips: _skips, ...plain } = h;
    void _skips;
    expect(typeof resolveStoredHighlight(changed, plain)).toBe("object");
  });
});

describe("drawing", () => {
  it("cuts one highlight into kept stretches and skips, with one id carrier", () => {
    const a = article(TEXT);
    const pieces = splitAtSkips(a, { id: "h", position: span("two", "six"), hasNote: false }, [
      span("three"),
    ]);
    const slices = sliceRunsForHighlights([{ text: TEXT, marks: [] }], 0, pieces, "en");
    const drawn = slices.map((s) => [
      s.runs.map((r) => ("text" in r ? r.text : "")).join(""),
      s.highlightId === null ? "plain" : s.skip !== undefined ? "skip" : "mark",
      s.isFirst === true,
    ]);
    expect(drawn.map(([text]) => text).join("")).toBe(TEXT);
    expect(drawn.filter(([, kind]) => kind !== "plain")).toEqual([
      ["two", "mark", true],
      [" three ", "skip", false],
      ["four five six", "mark", false],
    ]);
  });
});

describe("adjusting", () => {
  const a = article(TEXT);
  const whole: AdjustPassage = { extent: span("one", "seven"), skips: [] };
  const limits = adjustLimits(a, whole.extent, []);
  const END = { skip: null, end: "end" } as const;

  it("skips a word in the middle, and takes it back", () => {
    const added = addSkip(a, whole, END)!;
    expect(added.passage.skips).toEqual([span("four")]);
    expect(removeSkip(added.passage, added.index)).toEqual(whole);
  });

  it("adds the next one beside the handle in use, in reading order", () => {
    const first = addSkip(a, whole, END)!.passage;
    const before = addSkip(a, first, { skip: 0, end: "start" })!;
    expect(before.index).toBe(0);
    expect(before.passage.skips).toEqual([span("two"), span("four")]);
    const after = addSkip(a, first, { skip: 0, end: "end" })!;
    expect(after.index).toBe(1);
    expect(after.passage.skips).toEqual([span("four"), span("six")]);
  });

  it("refuses when no stretch has a word to spare", () => {
    expect(addSkip(a, { extent: span("one", "two"), skips: [] }, END)).toBeNull();
  });

  it("keeps a whole word of the highlight on each side of a skip", () => {
    let p: AdjustPassage = { ...whole, skips: [span("four")] };
    for (let i = 0; i < 10; i++) p = stepHandle(a, p, limits, { skip: 0, end: "end" }, 1, "word");
    for (let i = 0; i < 10; i++)
      p = stepHandle(a, p, limits, { skip: 0, end: "start" }, -1, "word");
    expect(p.skips).toEqual([span("two", "six")]);
    expect(placeHandle(a, p, limits, { skip: 0, end: "end" }, TEXT.length)).toEqual(p);
  });

  it("stops the highlight's own ends a word short of a skip", () => {
    let p: AdjustPassage = { ...whole, skips: [span("four")] };
    for (let i = 0; i < 10; i++) p = stepHandle(a, p, limits, END, -1, "word");
    for (let i = 0; i < 10; i++)
      p = stepHandle(a, p, limits, { skip: null, end: "start" }, 1, "word");
    expect(p).toEqual({ extent: span("three", "five"), skips: [span("four")] });
  });
});
