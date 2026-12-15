// tests/unit/library/book-progress.test.ts
// Plan 12-05 Task 1 — PURE coverage for the book derivations (book
// progress — issue #206's text measure, which replaced the D12-03
// chapters-finished ratio — + D12-07 last-read resume + D12-06 ordinal). No
// React, no Dexie — bookProgress.ts owns only algebra over Book +
// LocationRecord inputs (the library-search.test.ts discipline for pure
// helpers).
//
// Issue #8 — the derivations take the ONE precomputed latest-location fold
// (snapshot.latestLocationByArticleId) instead of raw rows: tests fold their
// fixture rows through readingPosition's latestLocationByArticle (the same
// ONE fold the snapshot module calls) and pin the exact same semantics as
// before.
import { describe, expect, it } from "vitest";
import {
  bookGraphemeTotal,
  bookTextProgress,
  deriveBookProgress,
  resolveResumeChapterId,
  chapterOrdinal,
} from "../../../src/ingestion/library/bookProgress";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";
import { BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { Book, LocationRecord } from "../../../src/content/schema";

/** Build a minimal valid Book via the schema (single source of truth). */
function makeBook(chapterIds: string[], skipped = 0): Book {
  return BookSchema.parse({
    id: "epub-book000111",
    title: "The Synthetic Book",
    authors: ["Ada Author", "Bob Builder"],
    language: "en",
    chapterArticleIds: chapterIds,
    skippedChapterCount: skipped,
    source: "epub-upload",
    originalFileHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    addedAt: "2026-01-01T00:00:00.000Z",
  });
}

/** Build a minimal valid LocationRecord. */
function loc(
  articleId: string,
  graphemeOffset: number,
  savedAt: string,
  revision = 1,
): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId,
    revision,
    graphemeOffset,
    savedAt,
  });
}

/** The identity text-length lookup — lengths[name] ?? undefined. */
function lengthsOf(lengths: Record<string, number>) {
  return (articleId: string): number | undefined => lengths[articleId];
}

/** The ONE latest-location fold (what snapshot.latestLocationByArticleId
 * carries) applied to fixture rows — the call-shape every consumer uses. */
function latestOf(rows: LocationRecord[]): ReturnType<typeof latestLocationByArticle> {
  return latestLocationByArticle(rows);
}

// Issue #206 — book progress is TEXT read (CONTEXT.md "Book progress"):
// the finished chapters' grapheme lengths plus the position in the current
// chapter, over the book's grapheme length. These cases replaced the
// D12-03 chapters-finished ratio deliberately.
describe("bookTextProgress (issue #206 — the shared book-progress algebra)", () => {
  const ids = ["c0", "c1", "c2"];
  const lengths = lengthsOf({ c0: 1000, c1: 3000, c2: 6000 });
  const offsets =
    (map: Record<string, number>) =>
    (id: string): number | undefined =>
      map[id];

  it("finished chapters count their whole length; the current chapter its position", () => {
    // c0 finished (1000) + c1 at 1500 of 3000 → 2500 of 10000.
    expect(bookTextProgress(ids, offsets({ c0: 1000, c1: 1500 }), lengths, "c1")).toBe(0.25);
  });

  it("weights chapters by their text, not their count", () => {
    // Finishing the short first chapter is 10% of the book, not a third.
    expect(bookTextProgress(ids, offsets({ c0: 1000 }), lengths, "c0")).toBe(0.1);
    // Finishing the long last chapter alone is 60%.
    expect(bookTextProgress(ids, offsets({ c2: 6000 }), lengths, "c2")).toBe(0.6);
  });

  it("an opened, unfinished chapter that is not the current one adds nothing", () => {
    expect(bookTextProgress(ids, offsets({ c0: 900, c1: 300 }), lengths, "c1")).toBeCloseTo(
      0.03,
      10,
    );
  });

  it("a finished chapter counts whole at EXACTLY the threshold (>=), wherever the reader is", () => {
    // 0.98 x 1000 = 980 is AT the boundary.
    expect(bookTextProgress(ids, offsets({ c0: 980 }), lengths, "c2")).toBe(0.1);
    // One below it, not current: nothing.
    expect(bookTextProgress(ids, offsets({ c0: 979 }), lengths, "c2")).toBe(0);
    // One below it, current: its position.
    expect(bookTextProgress(ids, offsets({ c0: 979 }), lengths, "c0")).toBeCloseTo(0.0979, 10);
  });

  it("a position in the current chapter's notes reads as its main text's end", () => {
    // Spec #66 — inside the notes never FINISHES a chapter (finishedness
    // lives in content/completion), but the main text has been read.
    expect(bookTextProgress(ids, offsets({ c0: 1200 }), lengths, "c0")).toBe(0.1);
    // Not current: an unfinished chapter adds nothing.
    expect(bookTextProgress(ids, offsets({ c0: 1200 }), lengths, "c1")).toBe(0);
  });

  it("a chapter of unknown length (partial import) adds nothing to either side", () => {
    const partial = lengthsOf({ c0: 1000, c2: 1000 });
    expect(bookTextProgress(ids, offsets({ c0: 1000, c1: 99999 }), partial, "c1")).toBe(0.5);
  });

  it("no measurable text → 0, never NaN", () => {
    expect(bookTextProgress([], offsets({}), lengths, null)).toBe(0);
    expect(bookTextProgress(["x"], offsets({ x: 5 }), lengthsOf({}), "x")).toBe(0);
  });

  it("never exceeds 1", () => {
    expect(bookTextProgress(ids, offsets({ c0: 1000, c1: 3000, c2: 99999 }), lengths, "c2")).toBe(
      1,
    );
  });

  it("does not depend on pages: the same offsets give the same figure", () => {
    const a = bookTextProgress(ids, offsets({ c0: 1000, c1: 1234 }), lengths, "c1");
    const b = bookTextProgress(ids, offsets({ c0: 1000, c1: 1234 }), lengths, "c1");
    expect(a).toBe(b);
    expect(a).toBeCloseTo(0.2234, 10);
  });
});

describe("deriveBookProgress (issue #206 — book progress over the saved locations)", () => {
  it("a chapter finished at EXACTLY the FINISHED_THRESHOLD boundary counts whole (>=)", () => {
    // 0.98 x 100 = 98 — offset 98 is AT the boundary and counts.
    const book = makeBook(["epub-book000111-c00"]);
    const progress = deriveBookProgress(
      book,
      latestOf([loc("epub-book000111-c00", 98, "2026-01-02T00:00:00.000Z")]),
      lengthsOf({ "epub-book000111-c00": 100 }),
    );
    expect(progress).toBe(1);
  });

  it("the resume chapter counts its saved position", () => {
    const book = makeBook(["epub-book000111-c00"]);
    const progress = deriveBookProgress(
      book,
      latestOf([loc("epub-book000111-c00", 50, "2026-01-02T00:00:00.000Z")]),
      lengthsOf({ "epub-book000111-c00": 100 }),
    );
    expect(progress).toBe(0.5);
  });

  it("finished chapters + the last-read chapter's position, over the book's text", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01", "epub-book000111-c02"];
    const book = makeBook(ids);
    const locations = [
      loc(ids[0]!, 1000, "2026-01-02T00:00:00.000Z"), // finished (>= 0.98*1000)
      loc(ids[1]!, 500, "2026-01-03T00:00:00.000Z"), // mid-chapter, last read
      // ids[2] never opened
    ];
    const lengths = lengthsOf({
      [ids[0]!]: 1000,
      [ids[1]!]: 1000,
      [ids[2]!]: 2000,
    });
    // (1000 + 500) / 4000
    expect(deriveBookProgress(book, latestOf(locations), lengths)).toBe(0.375);
  });

  it("an earlier, unfinished chapter re-read more recently is the current one", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    const locations = [
      loc(ids[1]!, 400, "2026-01-02T00:00:00.000Z"),
      loc(ids[0]!, 200, "2026-01-03T00:00:00.000Z"), // last read
    ];
    const lengths = lengthsOf({ [ids[0]!]: 1000, [ids[1]!]: 1000 });
    expect(deriveBookProgress(book, latestOf(locations), lengths)).toBe(0.1);
  });

  it("empty locations → 0", () => {
    const book = makeBook(["epub-book000111-c00", "epub-book000111-c01"]);
    expect(deriveBookProgress(book, latestOf([]), lengthsOf({}))).toBe(0);
  });

  it("missing text length (partial import) → the chapter adds nothing", () => {
    const book = makeBook(["epub-book000111-c00"]);
    const progress = deriveBookProgress(
      book,
      latestOf([loc("epub-book000111-c00", 1_000_000, "2026-01-02T00:00:00.000Z")]),
      lengthsOf({}),
    );
    expect(progress).toBe(0);
  });

  it("an empty chapterArticleIds list → 0 (never NaN)", () => {
    expect(deriveBookProgress(makeBook([]), latestOf([]), lengthsOf({}))).toBe(0);
  });

  it("locations for articles OUTSIDE the book never count", () => {
    const book = makeBook(["epub-book000111-c00"]);
    const locations = [loc("some-other-article", 1000, "2026-01-02T00:00:00.000Z")];
    expect(
      deriveBookProgress(book, latestOf(locations), lengthsOf({ "some-other-article": 1000 })),
    ).toBe(0);
  });

  it("the LATEST-savedAt record for a chapter wins across revisions", () => {
    const book = makeBook(["epub-book000111-c00"]);
    const locations = [
      // Revision 1 reached the end (finished), but revision 2 — saved
      // LATER — sits near the start: the live truth is that position.
      loc("epub-book000111-c00", 1000, "2026-01-02T00:00:00.000Z", 1),
      loc("epub-book000111-c00", 10, "2026-01-03T00:00:00.000Z", 2),
    ];
    expect(
      deriveBookProgress(book, latestOf(locations), lengthsOf({ "epub-book000111-c00": 1000 })),
    ).toBe(0.01);
  });
});

describe("resolveResumeChapterId (D12-07 — last-read wins)", () => {
  const ids = ["epub-book000111-c00", "epub-book000111-c01"];

  it("picks the chapter whose location has the max savedAt", () => {
    const book = makeBook(ids);
    const locations = [
      loc(ids[0]!, 100, "2026-01-02T00:00:00.000Z"),
      loc(ids[1]!, 100, "2026-01-05T00:00:00.000Z"),
    ];
    expect(resolveResumeChapterId(book, latestOf(locations))).toBe(ids[1]);
  });

  it("an EARLIER chapter re-skimmed later wins (D12-07)", () => {
    const book = makeBook(ids);
    const locations = [
      loc(ids[0]!, 100, "2026-01-10T00:00:00.000Z"), // c00 re-skimmed LAST
      loc(ids[1]!, 100, "2026-01-05T00:00:00.000Z"),
    ];
    expect(resolveResumeChapterId(book, latestOf(locations))).toBe(ids[0]);
  });

  it("no locations at all → null", () => {
    expect(resolveResumeChapterId(makeBook(ids), latestOf([]))).toBeNull();
  });

  it("locations for non-chapter articles are ignored (→ null)", () => {
    const locations = [loc("some-other-article", 5, "2026-01-02T00:00:00.000Z")];
    expect(resolveResumeChapterId(makeBook(ids), latestOf(locations))).toBeNull();
  });

  it("resumes mid-chapter (any offset qualifies — recency is the only rule)", () => {
    const book = makeBook(ids);
    const locations = [
      loc(ids[0]!, 3, "2026-01-09T00:00:00.000Z"), // barely started, but most recent
      loc(ids[1]!, 900, "2026-01-01T00:00:00.000Z"),
    ];
    expect(resolveResumeChapterId(book, latestOf(locations))).toBe(ids[0]);
  });
});

describe("chapterOrdinal (D12-06 — the book's own TOC numbering)", () => {
  it("is 1-based over chapterArticleIds order", () => {
    const book = makeBook(["ch-alpha", "ch-beta", "ch-gamma"]);
    expect(chapterOrdinal(book, "ch-alpha")).toBe(1);
    expect(chapterOrdinal(book, "ch-beta")).toBe(2);
    expect(chapterOrdinal(book, "ch-gamma")).toBe(3);
  });

  it("returns 0 for an id outside the record (partial-import tolerance)", () => {
    const book = makeBook(["ch-alpha"]);
    expect(chapterOrdinal(book, "ch-unknown")).toBe(0);
  });
});

describe("bookGraphemeTotal (issue #40 — the book's one estimate input)", () => {
  it("sums the live chapters' totals; chapters without a total add nothing", () => {
    const totals = new Map([
      ["c0", 100],
      ["c1", 250],
    ]);
    expect(
      bookGraphemeTotal([{ id: "c0" }, { id: "c1" }, { id: "c2" }], (id) => totals.get(id)),
    ).toBe(350);
    expect(bookGraphemeTotal([], (id) => totals.get(id))).toBe(0);
  });
});
