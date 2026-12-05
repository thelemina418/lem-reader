// tests/unit/library/reader-content.test.ts
// Issue #46 — the content rule behind the Legacy-domain notice: an export
// would carry something the reader made. The untouched starter article alone
// does not qualify; a highlight on it, or anything added, does.
import { describe, expect, it } from "vitest";
import { libraryFixtures } from "../../../src/fixtures";
import type { Book, HighlightRecord, NoteRecord } from "../../../src/content/schema";
import type { ArticleNote } from "../../../src/persistence/articleNotesStore";
import { EMPTY_LIBRARY_SNAPSHOT } from "../../../src/ingestion/library/librarySnapshot";
import { backupItemCount, holdsReaderContent } from "../../../src/ingestion/library/readerContent";
import { STARTER_ARTICLE_ID } from "../../../src/persistence/starterArticleStore";

const starter = libraryFixtures.find((a) => a.id === STARTER_ARTICLE_ID)!;
const starterOnly = { ...EMPTY_LIBRARY_SNAPSHOT, articles: [starter] };

describe("holdsReaderContent", () => {
  it("is false for a library holding only the untouched starter article", () => {
    expect(holdsReaderContent(starterOnly)).toBe(false);
  });

  it("is false for an empty library (starter removed)", () => {
    expect(holdsReaderContent(EMPTY_LIBRARY_SNAPSHOT)).toBe(false);
  });

  it("is true when the starter article carries a highlight", () => {
    const highlight = { id: "h1", articleId: STARTER_ARTICLE_ID } as HighlightRecord;
    expect(holdsReaderContent({ ...starterOnly, highlights: [highlight] })).toBe(true);
  });

  it("is true when the starter article carries an article note", () => {
    const note = { id: "n1", articleId: STARTER_ARTICLE_ID } as unknown as ArticleNote;
    expect(holdsReaderContent({ ...starterOnly, articleNotes: [note] })).toBe(true);
  });

  it("is true when a highlight note exists", () => {
    const note = { id: "n1", highlightId: "h1" } as NoteRecord;
    expect(holdsReaderContent({ ...starterOnly, notes: [note] })).toBe(true);
  });

  it("is true when one article has been added", () => {
    const added = { ...starter, id: "reader-added" };
    expect(holdsReaderContent({ ...starterOnly, articles: [starter, added] })).toBe(true);
  });

  it("is true when a book has been added", () => {
    const book = { id: "b1" } as Book;
    expect(holdsReaderContent({ ...starterOnly, books: [book] })).toBe(true);
  });

  it("is true when a collection exists", () => {
    expect(holdsReaderContent({ ...starterOnly, collectionCount: 1 })).toBe(true);
  });
});

// Issue #156 — the back-up reminder's growth signal: how many things an
// export would carry that the reader made.
describe("backupItemCount", () => {
  it("is zero for the untouched starter article alone", () => {
    expect(backupItemCount(starterOnly)).toBe(0);
    expect(backupItemCount(EMPTY_LIBRARY_SNAPSHOT)).toBe(0);
  });

  it("counts added articles, highlights, highlight notes and article notes", () => {
    const added = { ...starter, id: "reader-added" };
    const highlight = { id: "h1", articleId: STARTER_ARTICLE_ID } as HighlightRecord;
    const note = { id: "n1", highlightId: "h1" } as NoteRecord;
    const articleNote = { id: "an1", articleId: "reader-added" } as unknown as ArticleNote;
    expect(
      backupItemCount({
        ...starterOnly,
        articles: [starter, added],
        highlights: [highlight],
        notes: [note],
        articleNotes: [articleNote],
      }),
    ).toBe(4);
  });
});
