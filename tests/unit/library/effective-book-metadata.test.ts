// tests/unit/library/effective-book-metadata.test.ts
// Issue #220 — the book effective-metadata derivation (effectiveBookTitle /
// effectiveBookAuthor / effectiveBookPublishedDate) and the BookSchema
// reader-override fields. PURE: every book is built through
// BookSchema.parse, the schema being the single source of truth.
import { describe, expect, it } from "vitest";
import { BookSchema } from "../../../src/content/schema";
import {
  effectiveBookAuthor,
  effectiveBookPublishedDate,
  effectiveBookTitle,
  joinBookAuthors,
} from "../../../src/ingestion/library/effectiveMetadata";

function makeBook(overrides: Record<string, unknown> = {}) {
  return BookSchema.parse({
    id: "epub-abc123def456",
    title: "Ingested Title",
    authors: ["Ada Author"],
    language: "en",
    chapterArticleIds: ["epub-abc123def456-c00"],
    publishedDate: "1999",
    source: "epub-upload",
    originalFileHash: "sha256:abc",
    tags: [],
    addedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

describe("BookSchema reader-override fields (additive; ingested fields untouched)", () => {
  it("an older row without the fields parses unchanged, with no override keys", () => {
    const book = makeBook();
    expect(book.title).toBe("Ingested Title");
    expect("readerTitle" in book).toBe(false);
    expect("readerAuthor" in book).toBe(false);
    expect("readerPublishedAt" in book).toBe(false);
  });

  it("a row carrying overrides keeps them and its ingested fields intact", () => {
    const book = makeBook({
      readerTitle: "My Name",
      readerAuthor: "Someone Else",
      readerPublishedAt: "2001-05-04T12:00:00.000Z",
    });
    expect(book.readerTitle).toBe("My Name");
    expect(book.readerAuthor).toBe("Someone Else");
    expect(book.readerPublishedAt).toBe("2001-05-04T12:00:00.000Z");
    expect(book.title).toBe("Ingested Title");
    expect(book.authors).toEqual(["Ada Author"]);
    expect(book.publishedDate).toBe("1999");
  });

  it("a blank override is unrepresentable", () => {
    expect(BookSchema.safeParse({ ...makeBook(), readerTitle: "" }).success).toBe(false);
    expect(BookSchema.safeParse({ ...makeBook(), readerAuthor: "" }).success).toBe(false);
    expect(BookSchema.safeParse({ ...makeBook(), readerPublishedAt: "1999" }).success).toBe(false);
  });
});

describe("effectiveBookTitle", () => {
  it("the override wins", () => {
    expect(effectiveBookTitle(makeBook({ readerTitle: "My Name" }))).toBe("My Name");
  });
  it("no override → the ingested title", () => {
    expect(effectiveBookTitle(makeBook())).toBe("Ingested Title");
  });
});

describe("effectiveBookAuthor", () => {
  it("the one-line override wins over every ingested author", () => {
    const book = makeBook({ authors: ["A", "B"], readerAuthor: "The Editors" });
    expect(effectiveBookAuthor(book)).toBe("The Editors");
  });
  it("no override, one author → that author", () => {
    expect(effectiveBookAuthor(makeBook())).toBe("Ada Author");
  });
  it("no override, several authors → one readable list", () => {
    expect(effectiveBookAuthor(makeBook({ authors: ["Ada", "Bob"] }))).toBe("Ada and Bob");
    expect(effectiveBookAuthor(makeBook({ authors: ["Ada", "Bob", "Cy"] }))).toBe(
      "Ada, Bob, and Cy",
    );
  });
  it("no override, no author → undefined (nothing is shown)", () => {
    expect(effectiveBookAuthor(makeBook({ authors: [] }))).toBeUndefined();
    expect(joinBookAuthors(["", "  "])).toBeUndefined();
  });
});

describe("effectiveBookPublishedDate", () => {
  it("the override wins", () => {
    const book = makeBook({ readerPublishedAt: "2001-05-04T12:00:00.000Z" });
    expect(effectiveBookPublishedDate(book)).toBe("2001-05-04T12:00:00.000Z");
  });
  it("no override → the ingested raw date; neither → undefined", () => {
    expect(effectiveBookPublishedDate(makeBook())).toBe("1999");
    expect(effectiveBookPublishedDate(makeBook({ publishedDate: undefined }))).toBeUndefined();
  });
});
