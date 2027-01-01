// tests/unit/reader/progressMeasure.test.ts
// Issue #206 — the page indicator's progress measures (CONTEXT.md "Progress
// measure"): which apply, the fallback to page in chapter, the visible text,
// and the button's accessible name.
import { describe, expect, it } from "vitest";
import {
  applicableMeasures,
  effectiveMeasure,
  indicatorAccessibleName,
  measureText,
  nextMeasure,
  type ProgressMeasureContext,
} from "../../../src/reader/progressMeasure";

const chapter: ProgressMeasureContext = {
  page: 3,
  pageTotal: 10,
  exactPages: true,
  chapterProgress: 0.2,
  bookProgress: 0.2789,
  chapter: { ordinal: 3, total: 12 },
};
const article: ProgressMeasureContext = {
  page: 3,
  pageTotal: 10,
  exactPages: true,
  chapterProgress: 0.2,
  bookProgress: 0.2,
};

describe("applicableMeasures", () => {
  it("a book chapter offers all four, in pressing order", () => {
    expect(applicableMeasures(chapter)).toEqual([
      "page-in-chapter",
      "chapter-in-book",
      "book-progress",
      "pages-left",
    ]);
  });

  it("an article that is not a book chapter has no chapter measure", () => {
    expect(applicableMeasures(article)).toEqual(["page-in-chapter", "book-progress", "pages-left"]);
  });

  it("a book of one chapter has no chapter to step through", () => {
    expect(applicableMeasures({ ...chapter, chapter: { ordinal: 1, total: 1 } })).toEqual([
      "page-in-chapter",
      "book-progress",
      "pages-left",
    ]);
  });

  it("a chapter outside its book's record (ordinal 0) has no chapter measure", () => {
    expect(applicableMeasures({ ...chapter, chapter: { ordinal: 0, total: 12 } })).not.toContain(
      "chapter-in-book",
    );
  });

  it("without an exact page count there are no pages left; a plain article offers only its percent", () => {
    expect(applicableMeasures({ ...chapter, exactPages: false })).toEqual([
      "page-in-chapter",
      "chapter-in-book",
      "book-progress",
    ]);
    expect(applicableMeasures({ ...article, exactPages: false })).toEqual(["page-in-chapter"]);
  });
});

describe("effectiveMeasure — the fallback to page in chapter", () => {
  it("absence reads as page in chapter", () => {
    expect(effectiveMeasure(undefined, chapter)).toBe("page-in-chapter");
  });

  it("keeps a choice that applies", () => {
    expect(effectiveMeasure("chapter-in-book", chapter)).toBe("chapter-in-book");
    expect(effectiveMeasure("book-progress", article)).toBe("book-progress");
  });

  it("falls back when the choice does not apply", () => {
    expect(effectiveMeasure("chapter-in-book", article)).toBe("page-in-chapter");
    expect(effectiveMeasure("pages-left", { ...chapter, exactPages: false })).toBe(
      "page-in-chapter",
    );
  });
});

describe("nextMeasure", () => {
  it("steps through the applicable measures and wraps", () => {
    expect(nextMeasure("page-in-chapter", chapter)).toBe("chapter-in-book");
    expect(nextMeasure("chapter-in-book", chapter)).toBe("book-progress");
    expect(nextMeasure("book-progress", chapter)).toBe("pages-left");
    expect(nextMeasure("pages-left", chapter)).toBe("page-in-chapter");
  });

  it("skips what does not apply", () => {
    expect(nextMeasure("page-in-chapter", article)).toBe("book-progress");
    expect(nextMeasure("pages-left", article)).toBe("page-in-chapter");
  });
});

describe("measureText", () => {
  it("page in chapter: the shipped 'N of M'", () => {
    expect(measureText("page-in-chapter", chapter)).toBe("3 of 10");
  });

  it("page in chapter without an exact count: the shipped percent of the chapter", () => {
    expect(measureText("page-in-chapter", { ...chapter, exactPages: false })).toBe("20%");
  });

  it("chapter in book", () => {
    expect(measureText("chapter-in-book", chapter)).toBe("Chapter 3 of 12");
  });

  it("book progress rounds down (the library's percentRead floor)", () => {
    expect(measureText("book-progress", chapter)).toBe("27%");
    expect(measureText("book-progress", { ...chapter, bookProgress: 0.999 })).toBe("99%");
    expect(measureText("book-progress", { ...chapter, bookProgress: 1 })).toBe("100%");
  });

  it("pages left: plural, singular, and the last page", () => {
    expect(measureText("pages-left", chapter)).toBe("7 pages left");
    expect(measureText("pages-left", { ...chapter, page: 9 })).toBe("1 page left");
    expect(measureText("pages-left", { ...chapter, page: 10 })).toBe("Last page");
  });

  it("formats numbers for the locale", () => {
    expect(measureText("page-in-chapter", { ...chapter, page: 1200, pageTotal: 3400 })).toBe(
      `${new Intl.NumberFormat(navigator.language).format(1200)} of ${new Intl.NumberFormat(
        navigator.language,
      ).format(3400)}`,
    );
  });
});

describe("indicatorAccessibleName — what it shows, then what the next press does", () => {
  it("names each measure of a book chapter", () => {
    expect(indicatorAccessibleName("page-in-chapter", chapter)).toBe(
      "Page 3 of 10. Show chapter number.",
    );
    expect(indicatorAccessibleName("chapter-in-book", chapter)).toBe(
      "Chapter 3 of 12. Show book progress.",
    );
    expect(indicatorAccessibleName("book-progress", chapter)).toBe(
      "27% of the book. Show pages left.",
    );
    expect(indicatorAccessibleName("pages-left", chapter)).toBe(
      "7 pages left in this chapter. Show page number.",
    );
  });

  it("says article, not book, for a plain article", () => {
    expect(indicatorAccessibleName("page-in-chapter", article)).toBe(
      "Page 3 of 10. Show article progress.",
    );
    expect(indicatorAccessibleName("book-progress", article)).toBe(
      "20% of the article. Show pages left.",
    );
  });

  it("always contains the visible text (label-in-name)", () => {
    for (const ctx of [chapter, article, { ...chapter, page: 10 }]) {
      for (const measure of applicableMeasures(ctx)) {
        expect(indicatorAccessibleName(measure, ctx)).toContain(measureText(measure, ctx));
      }
    }
  });
});
