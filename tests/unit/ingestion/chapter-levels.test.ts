// Issue #208 — the default "Chapters from" level of a PDF book and the
// chapter starts at each level, from the PDF's outline.
import { describe, expect, it } from "vitest";
import {
  availableLevels,
  chapterStartsAt,
  defaultChapterLevel,
  isPartTitle,
  suggestsBook,
  type LevelEntry,
} from "../../../src/ingestion/contents/chapterLevels";

const e = (blockIndex: number, title: string, depth = 0): LevelEntry => ({
  blockIndex,
  title,
  depth,
});

const FLAT = [e(0, "Introduction"), e(10, "The river"), e(20, "The sea")];

const PARTS = [
  e(0, "Part I: Water"),
  e(1, "The river", 1),
  e(8, "The sea", 1),
  e(15, "Part II: Land"),
  e(16, "The hill", 1),
  e(22, "A section of the hill", 2),
];

describe("defaultChapterLevel", () => {
  it("uses the top level when it has several entries", () => {
    expect(defaultChapterLevel(FLAT)).toBe(1);
  });

  it("goes one level down when the top level is a single entry (the title)", () => {
    expect(
      defaultChapterLevel([e(0, "A Book"), e(2, "One", 1), e(9, "Two", 1), e(12, "Three", 1)]),
    ).toBe(2);
  });

  it("goes one level down when the top level holds only parts", () => {
    expect(defaultChapterLevel(PARTS)).toBe(2);
  });

  it("goes down again for a title entry wrapping parts", () => {
    expect(
      defaultChapterLevel([
        e(0, "A Book"),
        e(1, "Book One", 1),
        e(2, "Chapter 1", 2),
        e(5, "Book Two", 1),
        e(6, "Chapter 2", 2),
      ]),
    ).toBe(3);
  });

  it("stays at the top for a single entry with nothing beneath it", () => {
    expect(defaultChapterLevel([e(0, "Only")])).toBe(1);
  });

  it("stays at the top when parts sit beside ordinary chapters", () => {
    expect(defaultChapterLevel([e(0, "Preface"), ...PARTS])).toBe(1);
  });
});

describe("isPartTitle", () => {
  it.each(["Part I", "PART 2: Arrival", "Book One", "Volume III", "Vol. 2"])("%s is a part", (t) =>
    expect(isPartTitle(t)).toBe(true),
  );
  it.each(["Particles", "The Book of Days", "Chapter 1", "Partly cloudy"])("%s is not", (t) =>
    expect(isPartTitle(t)).toBe(false),
  );
});

describe("availableLevels", () => {
  it("offers only the levels that have entries, at most three", () => {
    expect(availableLevels(FLAT)).toEqual([1]);
    expect(availableLevels(PARTS)).toEqual([1, 2, 3]);
    expect(availableLevels([])).toEqual([]);
  });
});

describe("chapterStartsAt", () => {
  it("starts a chapter at each entry of the level", () => {
    expect(chapterStartsAt(FLAT, 1)).toEqual([
      { blockIndex: 0, title: "Introduction" },
      { blockIndex: 10, title: "The river" },
      { blockIndex: 20, title: "The sea" },
    ]);
  });

  it("gives a part's title page to its first chapter", () => {
    expect(chapterStartsAt(PARTS, 2)).toEqual([
      { blockIndex: 0, title: "The river" },
      { blockIndex: 8, title: "The sea" },
      { blockIndex: 15, title: "The hill" },
    ]);
  });

  it("never starts chapters at deeper entries", () => {
    expect(chapterStartsAt(PARTS, 1).map((s) => s.title)).toEqual([
      "Part I: Water",
      "Part II: Land",
    ]);
  });

  it("makes an entry above the level with no chapters beneath it a chapter", () => {
    const starts = chapterStartsAt(
      [e(0, "Preface"), ...PARTS.map((p) => ({ ...p, blockIndex: p.blockIndex + 3 }))],
      2,
    );
    expect(starts.map((s) => s.title)).toEqual(["Preface", "The river", "The sea", "The hill"]);
  });

  it("keeps one start per block, in block order", () => {
    expect(chapterStartsAt([e(10, "B"), e(0, "A"), e(10, "B again")], 1)).toEqual([
      { blockIndex: 0, title: "A" },
      { blockIndex: 10, title: "B" },
    ]);
  });
});

describe("suggestsBook", () => {
  it("suggests a book for several entries at the default level", () => {
    expect(suggestsBook(FLAT)).toBe(true);
    expect(suggestsBook(PARTS)).toBe(true);
  });

  it("doesn't for no outline or a single entry", () => {
    expect(suggestsBook([])).toBe(false);
    expect(suggestsBook([e(0, "Only")])).toBe(false);
  });
});
