// Pure rules for Highlights and notes (CONTEXT.md; ADR 0025).
import { describe, expect, it } from "vitest";
import {
  collectTags,
  dockBand,
  DOCK_MIN_WIDTH,
  entryMatches,
  matchRuns,
  NO_FILTERS,
  quoteDisplay,
  stepHighlight,
  youAreHereIndex,
  type SearchableEntry,
} from "../../../src/reader/annotations/highlightsAndNotesModel";
import { BLOCK_SEPARATOR } from "../../../src/content/normalizeText";

const viewport = (width: number) => ({ left: 0, top: 0, width, height: 900 });
const column = (left: number, width: number) => new DOMRect(left, 100, width, 700);

describe("dockBand", () => {
  const room = { start: 16, gap: 8 };
  it("docks at the viewport's inline end, the column unmoved, when the margin has room", () => {
    expect(dockBand(column(400, 700), viewport(1600), room)).toEqual({
      left: 1600 - 8 - 400,
      width: 400,
      slide: 0,
    });
  });
  it("narrows to the margin before it moves the column", () => {
    // 1500 - 8 - (1100 + 8) = 384 wide.
    expect(dockBand(column(400, 700), viewport(1500), room)).toEqual({
      left: 1108,
      width: 384,
      slide: 0,
    });
  });
  it("holds the column still wherever the panel fits at all", () => {
    // 1436 - 8 - (1100 + 8) = 320, the minimum.
    expect(dockBand(column(400, 700), viewport(1436), room)).toMatchObject({
      width: DOCK_MIN_WIDTH,
      slide: 0,
    });
  });
  it("slides the column over when the margin is too narrow", () => {
    // A 1280px window: 290 on each side, 274 of it usable; 86 more makes 360.
    expect(dockBand(column(290, 700), viewport(1280), room)).toEqual({
      left: 1280 - 8 - 360,
      width: 360,
      slide: 86,
    });
  });
  it("never slides the column past its page inset, and gives up below the minimum", () => {
    const at = (width: number) => dockBand(column((width - 700) / 2, 700), viewport(width), room);
    // 700 of text, 16 before it, 8 + 8 around the panel.
    const narrowest = 700 + 16 + 16 + DOCK_MIN_WIDTH;
    expect(at(narrowest)).toMatchObject({ width: DOCK_MIN_WIDTH });
    expect((narrowest - 700) / 2 - at(narrowest)!.slide).toBe(room.start);
    expect(at(narrowest - 2)).toBeNull();
    expect(dockBand(null, viewport(1600), room)).toBeNull();
  });
});

const hl = (over: Partial<SearchableEntry> = {}): SearchableEntry => ({
  kind: "highlight",
  quote: "The looting of science fiction",
  note: "A sales pitch to power",
  tags: ["Thesis"],
  unplaced: false,
  ...over,
});

describe("entryMatches", () => {
  it("searches quotes, notes and tags, case-insensitively", () => {
    expect(entryMatches(hl(), { ...NO_FILTERS, query: "LOOTING" })).toBe(true);
    expect(entryMatches(hl(), { ...NO_FILTERS, query: "pitch" })).toBe(true);
    expect(entryMatches(hl(), { ...NO_FILTERS, query: "thesis" })).toBe(true);
    expect(entryMatches(hl(), { ...NO_FILTERS, query: "palantir" })).toBe(false);
    expect(entryMatches(hl(), { ...NO_FILTERS, query: "   " })).toBe(true);
  });
  it("AND-composes type, tag and the unplaced filter", () => {
    expect(entryMatches(hl(), { ...NO_FILTERS, type: "article-notes" })).toBe(false);
    expect(entryMatches(hl({ kind: "article-note" }), { ...NO_FILTERS, type: "highlights" })).toBe(
      false,
    );
    expect(entryMatches(hl(), { ...NO_FILTERS, tag: "thesis" })).toBe(true);
    expect(entryMatches(hl(), { ...NO_FILTERS, tag: "evidence" })).toBe(false);
    expect(entryMatches(hl(), { ...NO_FILTERS, unplacedOnly: true })).toBe(false);
    expect(entryMatches(hl({ unplaced: true }), { ...NO_FILTERS, unplacedOnly: true })).toBe(true);
  });
});

describe("collectTags", () => {
  it("dedupes case-insensitively with the first casing, sorted", () => {
    expect(collectTags([{ tags: ["thesis", "Musk"] }, { tags: ["Thesis", "evidence"] }])).toEqual([
      "evidence",
      "Musk",
      "thesis",
    ]);
  });
});

describe("matchRuns", () => {
  it("marks every occurrence where it is", () => {
    expect(matchRuns("The theory", "the")).toEqual([
      { text: "The", match: true },
      { text: " ", match: false },
      { text: "the", match: true },
      { text: "ory", match: false },
    ]);
    expect(matchRuns("plain", "")).toEqual([{ text: "plain", match: false }]);
  });
});

describe("quoteDisplay", () => {
  it("joins block fragments with the calm ellipsis", () => {
    expect(quoteDisplay(`one${BLOCK_SEPARATOR}two`)).toBe("one … two");
  });
});

describe("youAreHereIndex", () => {
  it("sits before the first entry at or after the reading position", () => {
    expect(youAreHereIndex([10, 50, 90], 0)).toBe(0);
    expect(youAreHereIndex([10, 50, 90], 50)).toBe(1);
    expect(youAreHereIndex([10, 50, 90], 60)).toBe(2);
    expect(youAreHereIndex([10, 50, 90], 100)).toBe(3);
    expect(youAreHereIndex([10, null, 90], 20)).toBe(2);
  });
});

describe("stepHighlight", () => {
  const list = [
    { id: "c", start: 90 },
    { id: "a", start: 10 },
    { id: "x", start: null },
    { id: "b", start: 50 },
  ];
  it("steps relative to the current highlight, in reading order", () => {
    expect(stepHighlight(list, "next", { currentId: "a", readingOffset: 0 })).toBe("b");
    expect(stepHighlight(list, "previous", { currentId: "c", readingOffset: 0 })).toBe("b");
    expect(stepHighlight(list, "next", { currentId: "c", readingOffset: 0 })).toBeNull();
    expect(stepHighlight(list, "previous", { currentId: "a", readingOffset: 0 })).toBeNull();
  });
  it("without a current highlight, steps from the reading position", () => {
    expect(stepHighlight(list, "next", { currentId: null, readingOffset: 50 })).toBe("b");
    expect(stepHighlight(list, "previous", { currentId: null, readingOffset: 50 })).toBe("a");
    expect(stepHighlight(list, "next", { currentId: null, readingOffset: 95 })).toBeNull();
  });
  it("never stops on an unplaced highlight", () => {
    expect(stepHighlight(list, "next", { currentId: "x", readingOffset: 0 })).toBe("a");
  });
});

describe("the with-notes and slot filters", () => {
  it("keeps highlights that have a note, and never article notes", () => {
    const f = { ...NO_FILTERS, type: "with-notes" as const };
    expect(entryMatches(hl(), f)).toBe(true);
    expect(entryMatches(hl({ note: "  " }), f)).toBe(false);
    expect(entryMatches(hl({ kind: "article-note" }), f)).toBe(false);
  });
  it("keeps highlights the slot matches", () => {
    const f = { ...NO_FILTERS, slotId: "s2" };
    expect(entryMatches(hl({ slotIds: ["s1", "s2"] }), f)).toBe(true);
    expect(entryMatches(hl({ slotIds: ["s1"] }), f)).toBe(false);
    expect(entryMatches(hl(), f)).toBe(false);
  });
});
