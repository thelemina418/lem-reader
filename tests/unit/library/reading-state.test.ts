// tests/unit/library/reading-state.test.ts
// Plan 14-01 Task 1 — the LIB-07 policy truth table for readingState.ts
// (D14-20: ONE derivation owned by ONE module). PURE coverage — no React,
// no Dexie; the module owns only algebra over LocationRecord/Book inputs
// (the book-progress.test.ts fixture discipline: schema-parse builders,
// lengthsOf identity lookup, boundary-named cases).
//
// Truth rows pinned here (14-01-PLAN.md must_haves):
//   - Issue #240 (superseding D14-18): no location → unread; a location at
//     offset 0 (merely opened) → still unread; in progress takes real
//     reading — offset > 0 or IN_PROGRESS_MINIMUM_SECONDS of Time read.
//   - D14-19: a 39/40-chapter book is honestly in-progress, never finished.
//   - D14-21: a book with a missing chapter row (unknown text length) can
//     never read finished — it stays honestly in-progress.
//   - D14-24: countByState folds BOTH derivations so counts cannot disagree
//     with membership; each book counts exactly once.
//   - Issue #259: after Mark unread the reading is unread until real reading
//     happens again — Time read from visits begun before the stamp no longer
//     counts (stats keep it); a book with every chapter reset is unread.
//
// Issue #8 — bookReadingState/countByState take the ONE precomputed
// latest-location fold (snapshot.latestLocationByArticleId): tests fold
// fixture rows through readingPosition's latestLocationByArticle (the same
// ONE fold the snapshot module calls) and pin the exact same semantics.
import { describe, expect, it } from "vitest";
import {
  articleReadingState,
  bookReadingState,
  countByState,
  countsTowardInProgress,
  IN_PROGRESS_MINIMUM_SECONDS,
  inProgressSecondsByArticle,
} from "../../../src/ingestion/library/readingState";
import { deriveReadingStats } from "../../../src/ingestion/library/readingStats";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";
import {
  CompletionRecordSchema,
  BookSchema,
  LocationRecordSchema,
  ReadingSessionRecordSchema,
} from "../../../src/content/schema";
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

describe("shared completion corrections (#246)", () => {
  const at = "2026-01-03T00:00:00.000Z";
  const correction = (target: unknown, targetKey: string, finished: boolean) =>
    CompletionRecordSchema.parse({
      schemaVersion: 1,
      target,
      targetKey,
      finished,
      source: "reader",
      updatedAt: at,
    });

  it("article corrections override both directions without changing saved passage", () => {
    const position = loc("art-a", 20, "2026-01-02T00:00:00.000Z");
    const record = correction({ kind: "article", articleId: "art-a" }, "article:art-a", true);
    expect(articleReadingState(position, 100, record)).toBe("finished");
    expect(position.graphemeOffset).toBe(20);
    expect(
      articleReadingState({ ...position, graphemeOffset: 100 }, 100, {
        ...record,
        finished: false,
      }),
    ).toBe("in-progress");
    expect(articleReadingState(undefined, 100, record)).toBe("finished");
    expect(
      articleReadingState({ ...position, savedAt: "2026-01-04T00:00:00.000Z" }, 100, record),
    ).toBe("in-progress");
  });

  it("book and chapter corrections feed the same states and counts", () => {
    const book = makeBook(["chapter-a", "chapter-b"]);
    const locations = latestOf([loc("chapter-a", 20, "2026-01-02T00:00:00.000Z")]);
    const record = correction({ kind: "book", bookId: book.id }, `book:${book.id}`, true);
    const records = new Map([[record.targetKey, record]]);
    expect(bookReadingState(book, locations, () => 100, records)).toBe("finished");
    const articleRecord = correction(
      { kind: "article", articleId: "art-a" },
      "article:art-a",
      true,
    );
    records.set(articleRecord.targetKey, articleRecord);
    expect(
      countByState([{ id: "art-a", total: 100 }], [book], locations, () => 100, records),
    ).toEqual({ unread: 0, "in-progress": 0, finished: 2 });
    const chapters = new Map(
      book.chapterArticleIds.map((articleId) => {
        const row = correction({ kind: "article", articleId }, `article:${articleId}`, true);
        return [row.targetKey, row] as const;
      }),
    );
    expect(bookReadingState(book, locations, () => 100, chapters)).toBe("finished");
  });
});

describe("articleReadingState (#240 — in progress means real reading)", () => {
  const opened = loc("art-a", 0, "2026-01-02T00:00:00.000Z");

  it("no location → unread", () => {
    expect(articleReadingState(undefined, 100)).toBe("unread");
  });

  it("offset 0 and no Time read → unread (opening, e.g. after adding, is not reading)", () => {
    expect(articleReadingState(opened, 100)).toBe("unread");
    expect(articleReadingState(opened, 100, undefined, 0)).toBe("unread");
  });

  it("offset 0 and Time read just under the threshold → unread", () => {
    expect(articleReadingState(opened, 100, undefined, IN_PROGRESS_MINIMUM_SECONDS - 1)).toBe(
      "unread",
    );
  });

  it("offset 0 and 31 s of Time read → in-progress", () => {
    expect(IN_PROGRESS_MINIMUM_SECONDS).toBe(30);
    expect(articleReadingState(opened, 100, undefined, 31)).toBe("in-progress");
    expect(articleReadingState(opened, 100, undefined, IN_PROGRESS_MINIMUM_SECONDS)).toBe(
      "in-progress",
    );
  });

  it("offset > 0 → in-progress, with no Time read", () => {
    expect(articleReadingState(loc("art-a", 1, "2026-01-02T00:00:00.000Z"), 100)).toBe(
      "in-progress",
    );
  });

  it("a finished correction wins over an opening position and no Time read", () => {
    const record = CompletionRecordSchema.parse({
      schemaVersion: 1,
      target: { kind: "article", articleId: "art-a" },
      targetKey: "article:art-a",
      finished: true,
      source: "reader",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(articleReadingState(opened, 100, record)).toBe("finished");
    expect(articleReadingState(opened, 100, record, 600)).toBe("finished");
  });

  it("an unfinished correction on a merely opened article stays unread; real reading makes it in-progress", () => {
    const record = CompletionRecordSchema.parse({
      schemaVersion: 1,
      target: { kind: "article", articleId: "art-a" },
      targetKey: "article:art-a",
      finished: false,
      source: "reader",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(articleReadingState(opened, 100, record)).toBe("unread");
    expect(articleReadingState(opened, 100, record, 45)).toBe("in-progress");
  });

  it("offset = total → finished", () => {
    expect(articleReadingState(loc("art-a", 100, "2026-01-02T00:00:00.000Z"), 100)).toBe(
      "finished",
    );
  });

  it("offset exactly at the FINISHED_THRESHOLD boundary (total 100, offset 98) → finished (>= semantics)", () => {
    // 0.98 × 100 = 98 — offset 98 is AT the boundary and finishes.
    expect(articleReadingState(loc("art-a", 98, "2026-01-02T00:00:00.000Z"), 100)).toBe("finished");
  });

  it("one below the boundary (total 100, offset 97) → in-progress", () => {
    expect(articleReadingState(loc("art-a", 97, "2026-01-02T00:00:00.000Z"), 100)).toBe(
      "in-progress",
    );
  });

  it("opened zero-length article (total 0, positive offset) → finished — byte-stable edge", () => {
    // The formula stays VERBATIM from LibraryRow/strip:
    // Math.min(1, offset / total) = Math.min(1, positive/0) = 1 >= threshold
    // → finished. An opened zero-length article therefore reads Finished on
    // every surface today; the policy module preserves that edge byte-for-byte
    // (any "fix" here would change rendered behavior, which this plan
    // forbids — zero UI change).
    expect(articleReadingState(loc("art-a", 5, "2026-01-02T00:00:00.000Z"), 0)).toBe("finished");
  });
});

describe("bookReadingState (D14-19/D14-21 — honest book-level states)", () => {
  it("book with no chapter locations → unread", () => {
    const book = makeBook(["epub-book000111-c00", "epub-book000111-c01"]);
    expect(
      bookReadingState(
        book,
        latestOf([]),
        lengthsOf({
          "epub-book000111-c00": 100,
          "epub-book000111-c01": 100,
        }),
      ),
    ).toBe("unread");
  });

  it("book with chapters merely opened (offset 0, no Time read) → unread (#240)", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    const lengths = lengthsOf({ [ids[0]!]: 100, [ids[1]!]: 100 });
    const locations = latestOf([loc(ids[0]!, 0, "2026-01-02T00:00:00.000Z")]);
    expect(bookReadingState(book, locations, lengths)).toBe("unread");
    expect(bookReadingState(book, locations, lengths, new Map(), new Map([[ids[0]!, 10]]))).toBe(
      "unread",
    );
  });

  it("book with an opened chapter that accrued 31 s of Time read → in-progress (#240)", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    const lengths = lengthsOf({ [ids[0]!]: 100, [ids[1]!]: 100 });
    const locations = latestOf([loc(ids[0]!, 0, "2026-01-02T00:00:00.000Z")]);
    expect(bookReadingState(book, locations, lengths, new Map(), new Map([[ids[0]!, 31]]))).toBe(
      "in-progress",
    );
  });

  it("book with one chapter finished by correction (no positions) → in-progress (#240)", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    const record = CompletionRecordSchema.parse({
      schemaVersion: 1,
      target: { kind: "article", articleId: ids[0]! },
      targetKey: `article:${ids[0]!}`,
      finished: true,
      source: "reader",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(
      bookReadingState(
        book,
        latestOf([]),
        lengthsOf({ [ids[0]!]: 100, [ids[1]!]: 100 }),
        new Map([[record.targetKey, record]]),
      ),
    ).toBe("in-progress");
  });

  it("book with some chapters opened, none finished → in-progress", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    const locations = [
      loc(ids[0]!, 50, "2026-01-02T00:00:00.000Z"), // mid-chapter
      // ids[1] never opened
    ];
    expect(
      bookReadingState(
        book,
        latestOf(locations),
        lengthsOf({
          [ids[0]!]: 100,
          [ids[1]!]: 100,
        }),
      ),
    ).toBe("in-progress");
  });

  it("book 39/40 chapters finished → in-progress (D14-19 — never silently rounded up)", () => {
    const ids = Array.from(
      { length: 40 },
      (_, i) => `epub-book000111-c${String(i).padStart(2, "0")}`,
    );
    const book = makeBook(ids);
    // Chapters 0..38 finished (offset = total); chapter 39 never opened.
    // (savedAt is uniform — this row pins the RATIO edge, not recency.)
    const locations = ids.slice(0, 39).map((id) => loc(id, 100, "2026-01-01T00:00:00.000Z"));
    const lengths = lengthsOf(Object.fromEntries(ids.map((id) => [id, 100])));
    expect(bookReadingState(book, latestOf(locations), lengths)).toBe("in-progress");
  });

  it("missing chapter row (textLengthOf undefined) with all present chapters finished → in-progress (D14-21)", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01"];
    const book = makeBook(ids);
    // c00 finished; c01's article row is ABSENT (partial import) — even a
    // huge offset cannot make an unknown-length chapter count as finished,
    // so the book stays honestly in-progress at 1/2.
    const locations = [
      loc(ids[0]!, 100, "2026-01-02T00:00:00.000Z"),
      loc(ids[1]!, 1_000_000, "2026-01-03T00:00:00.000Z"),
    ];
    expect(bookReadingState(book, latestOf(locations), lengthsOf({ [ids[0]!]: 100 }))).toBe(
      "in-progress",
    );
  });

  it("book with all chapters individually finished → finished", () => {
    const ids = ["epub-book000111-c00", "epub-book000111-c01", "epub-book000111-c02"];
    const book = makeBook(ids);
    const locations = ids.map((id, i) => loc(id, 100, `2026-01-0${i + 2}T00:00:00.000Z`));
    const lengths = lengthsOf(Object.fromEntries(ids.map((id) => [id, 100])));
    expect(bookReadingState(book, latestOf(locations), lengths)).toBe("finished");
  });
});

describe("countByState (D14-24 — counts cannot disagree with membership)", () => {
  it("mixed corpus: counts sum to standalone + book totals, one book counting once", () => {
    const chapterIds = ["epub-book000111-c00", "epub-book000111-c01"];
    const inProgressBook = makeBook(chapterIds);
    const finishedBook = makeBook(["epub-book000222-c00"]);
    const unreadBook = makeBook(["epub-book000333-c00"]);

    const locations: LocationRecord[] = [
      // Standalone articles: one unread target never opened, one mid-read,
      // one finished.
      loc("art-mid", 50, "2026-01-02T00:00:00.000Z"),
      loc("art-done", 100, "2026-01-03T00:00:00.000Z"),
      // inProgressBook: c00 finished, c01 mid-chapter → in-progress.
      loc(chapterIds[0]!, 100, "2026-01-04T00:00:00.000Z"),
      loc(chapterIds[1]!, 50, "2026-01-05T00:00:00.000Z"),
      // finishedBook: its single chapter is finished.
      loc("epub-book000222-c00", 100, "2026-01-06T00:00:00.000Z"),
      // unreadBook: no locations at all.
    ];
    const lengths = lengthsOf({
      "art-mid": 100,
      "art-done": 100,
      [chapterIds[0]!]: 100,
      [chapterIds[1]!]: 100,
      "epub-book000222-c00": 100,
      "epub-book000333-c00": 100,
    });

    const opened = loc("art-opened", 0, "2026-01-02T00:00:00.000Z");
    const lingered = loc("art-lingered", 0, "2026-01-02T00:00:00.000Z");
    const counts = countByState(
      [
        { id: "art-fresh", total: 100 }, // no location → unread
        { id: "art-opened", location: opened, total: 100 }, // offset 0, no time → unread
        { id: "art-lingered", location: lingered, total: 100, secondsRead: 31 }, // in-progress
        { id: "art-mid", location: locations[0], total: 100 }, // in-progress
        { id: "art-done", location: locations[1], total: 100 }, // finished
      ],
      [inProgressBook, finishedBook, unreadBook],
      latestOf(locations),
      lengths,
    );

    expect(counts).toEqual({
      unread: 3, // 2 standalone + 1 book — the book counts ONCE
      "in-progress": 3, // 2 standalone + 1 book
      finished: 2, // 1 standalone + 1 book
    });
    // The fold's totals sum to the corpus size (5 standalone + 3 books).
    expect(counts.unread + counts["in-progress"] + counts.finished).toBe(8);
  });
});

// Spec #66 (review S1) — "Reaching or reading the notes never finishes an
// article". `total` is the end of the MAIN text (mainTextLength); an offset
// past it is a position inside the notes. Such a position is not a
// completion signal on its own: a reader who jumps to the notes early is not
// finished, while a reader who already finished stays finished (the
// completion record carried in when they entered the notes stands).
describe("a saved position inside the notes (spec #66 S1)", () => {
  const record = (finished: boolean, updatedAt: string) =>
    CompletionRecordSchema.parse({
      schemaVersion: 1,
      target: { kind: "article", articleId: "art-a" },
      targetKey: "article:art-a",
      finished,
      source: "reading",
      updatedAt,
    });

  it("a notes position with no completion record reads in-progress, never finished", () => {
    expect(articleReadingState(loc("art-a", 140, "2026-01-02T00:00:00.000Z"), 100)).toBe(
      "in-progress",
    );
  });

  it("an older finished record stands against a newer notes position", () => {
    expect(
      articleReadingState(
        loc("art-a", 140, "2026-01-04T00:00:00.000Z"),
        100,
        record(true, "2026-01-03T00:00:00.000Z"),
      ),
    ).toBe("finished");
  });

  it("an older unfinished record stands against a newer notes position", () => {
    expect(
      articleReadingState(
        loc("art-a", 140, "2026-01-04T00:00:00.000Z"),
        100,
        record(false, "2026-01-03T00:00:00.000Z"),
      ),
    ).toBe("in-progress");
  });

  it("the end of the main text itself still finishes", () => {
    expect(articleReadingState(loc("art-a", 100, "2026-01-02T00:00:00.000Z"), 100)).toBe(
      "finished",
    );
  });
});

describe("crossesInProgressTime (issue #242)", () => {
  it("is true only for the step that reaches the threshold", async () => {
    const { crossesInProgressTime, IN_PROGRESS_MINIMUM_SECONDS: min } =
      await import("../../../src/ingestion/library/readingState");
    expect(crossesInProgressTime(min - 1, min)).toBe(true);
    expect(crossesInProgressTime(0, min + 20)).toBe(true);
    expect(crossesInProgressTime(min, min + 5)).toBe(false);
    expect(crossesInProgressTime(0, min - 1)).toBe(false);
  });
});

// Issue #259 (CONTEXT.md "Mark unread") — the truth rows after a reading is
// marked unread: its place is back at the opening (offset 0), its
// completion row is unfinished and stamped markedUnreadAt, and the
// in-progress Time read fold leaves out visits begun before the stamp. The
// stats fold keeps every visit.
describe("after Mark unread (issue #259)", () => {
  const markedAt = "2026-03-01T00:00:00.000Z";
  const marked = CompletionRecordSchema.parse({
    schemaVersion: 1,
    targetKey: "article:a",
    target: { kind: "article", articleId: "a" },
    finished: false,
    source: "reader",
    updatedAt: "2026-03-01T00:00:00.001Z",
    markedUnreadAt: markedAt,
  });
  const session = (id: string, articleId: string, startedAt: string, activeSeconds: number) =>
    ReadingSessionRecordSchema.parse({
      schemaVersion: 1,
      id,
      articleId,
      startedAt,
      endedAt: startedAt,
      startOffset: 0,
      endOffset: 0,
      activeSeconds,
    });
  const before = session("v1", "a", "2026-02-01T00:00:00.000Z", 600);
  const known = new Set(["a", "b"]);
  const stampOf = (id: string) => (id === "a" ? markedAt : undefined);

  it("countsTowardInProgress: visits begun before the stamp do not count; at or after it they do", () => {
    expect(countsTowardInProgress(before, markedAt)).toBe(false);
    expect(countsTowardInProgress({ startedAt: markedAt }, markedAt)).toBe(true);
    expect(countsTowardInProgress(before, undefined)).toBe(true);
  });

  it("10 min read before the mark, place at the opening → unread (stats keep the 10 min)", () => {
    const seconds = inProgressSecondsByArticle([before], known, stampOf);
    expect(seconds.get("a") ?? 0).toBe(0);
    expect(articleReadingState(loc("a", 0, markedAt), 100, marked, seconds.get("a") ?? 0)).toBe(
      "unread",
    );
    // The stats fold is untouched by the stamp.
    expect(deriveReadingStats([before], known).secondsByArticleId.get("a")).toBe(600);
  });

  it("a finished reading marked unread → unread (the stamped row is unfinished and newest)", () => {
    expect(articleReadingState(loc("a", 0, markedAt), 100, marked, 0)).toBe("unread");
  });

  it("new Time read just under the threshold after the mark → still unread", () => {
    const after = session("v2", "a", "2026-03-02T00:00:00.000Z", IN_PROGRESS_MINIMUM_SECONDS - 1);
    const seconds = inProgressSecondsByArticle([before, after], known, stampOf);
    expect(articleReadingState(loc("a", 0, markedAt), 100, marked, seconds.get("a")!)).toBe(
      "unread",
    );
  });

  it("30 s of new Time read after the mark → in-progress again", () => {
    const after = session("v2", "a", "2026-03-02T00:00:00.000Z", IN_PROGRESS_MINIMUM_SECONDS);
    const seconds = inProgressSecondsByArticle([before, after], known, stampOf);
    expect(seconds.get("a")).toBe(IN_PROGRESS_MINIMUM_SECONDS);
    expect(articleReadingState(loc("a", 0, markedAt), 100, marked, seconds.get("a")!)).toBe(
      "in-progress",
    );
  });

  it("moving past the opening after the mark → in-progress again", () => {
    expect(articleReadingState(loc("a", 5, "2026-03-02T00:00:00.000Z"), 100, marked, 0)).toBe(
      "in-progress",
    );
  });

  it("another article's visits and orphan visits are unaffected", () => {
    const other = session("v3", "b", "2026-02-01T00:00:00.000Z", 45);
    const orphan = session("v4", "gone", "2026-02-01T00:00:00.000Z", 45);
    const seconds = inProgressSecondsByArticle([before, other, orphan], known, stampOf);
    expect(seconds.get("b")).toBe(45);
    expect(seconds.has("gone")).toBe(false);
  });

  it("a book with every chapter marked unread → unread; new reading in any chapter → in-progress", () => {
    const book = makeBook(["c1", "c2"]);
    const chapterRow = (articleId: string) =>
      CompletionRecordSchema.parse({
        ...marked,
        targetKey: `article:${articleId}`,
        target: { kind: "article", articleId },
      });
    const completions = new Map([
      ["article:c1", chapterRow("c1")],
      ["article:c2", chapterRow("c2")],
      [
        "book:epub-book000111",
        CompletionRecordSchema.parse({
          schemaVersion: 1,
          targetKey: "book:epub-book000111",
          target: { kind: "book", bookId: "epub-book000111" },
          finished: false,
          source: "reader",
          updatedAt: "2026-03-01T00:00:00.001Z",
        }),
      ],
    ]);
    const stamps = (id: string) => completions.get(`article:${id}`)?.markedUnreadAt;
    const sessions = [
      session("v1", "c1", "2026-02-01T00:00:00.000Z", 900),
      session("v2", "c2", "2026-02-02T00:00:00.000Z", 900),
    ];
    const reset = latestOf([loc("c1", 0, markedAt), loc("c2", 0, "2026-02-28T23:59:59.999Z")]);
    const lengths = lengthsOf({ c1: 100, c2: 100 });
    const chapters = new Set(["c1", "c2"]);
    expect(
      bookReadingState(
        book,
        reset,
        lengths,
        completions,
        inProgressSecondsByArticle(sessions, chapters, stamps),
      ),
    ).toBe("unread");
    const readAgain = [...sessions, session("v3", "c2", "2026-03-03T00:00:00.000Z", 40)];
    expect(
      bookReadingState(
        book,
        reset,
        lengths,
        completions,
        inProgressSecondsByArticle(readAgain, chapters, stamps),
      ),
    ).toBe("in-progress");
  });
});
