// tests/e2e/_chapterBook.ts
// Issue #204 — a small EPUB-shaped book (one article per chapter, the
// book-crossing seeding discipline: schema-valid rows built in Node through
// the SHIPPED schemas, no ingestion pipeline in the loop) whose chapters run
// about ten pages at the 360×640 geometry. Shared by the chapter-open
// single-pass spec and the report-only chapter-open turn harness.
import type { Page } from "@playwright/test";
import { ArticleSchema, BookSchema } from "../../src/content/schema";
import type { Book, CanonicalArticle } from "../../src/content/schema";
import { seedStoreRows } from "./library/seedStoreRows";

export const CHAPTER_BOOK_ID = "cb-book";

function paragraphs(n: number, seed: string): string[] {
  return Array.from(
    { length: n },
    (_, i) =>
      `${seed} Passage ${i + 1} keeps a steady count of the harbor's small weather, and the entry runs long enough to wrap across several composed lines at the narrow geometry, the way a patient ledger fills a page without hurrying. The tide table beneath it stays honest, and the keeper signs each entry with the same unhurried flourish, so the chapter reads at an even cadence from beginning to end.`,
  );
}

function makeChapter(id: string, title: string, chapterIndex: number): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-08-20T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: paragraphs(26, title).map((text) => ({
      kind: "paragraph",
      content: [{ text, marks: [] }],
    })),
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId: CHAPTER_BOOK_ID,
      chapterIndex,
    },
  });
}

export const CHAPTER_BOOK_CHAPTERS: CanonicalArticle[] = [
  makeChapter("cb-c0", "Chapter 1. The Ledger of Tides", 0),
  makeChapter("cb-c1", "Chapter 2. The Bell Founders", 1),
  makeChapter("cb-c2", "Chapter 3. The Lamp Room", 2),
];

export const CHAPTER_BOOK: Book = BookSchema.parse({
  id: CHAPTER_BOOK_ID,
  title: "The Tide Ledger",
  authors: ["Ada Author"],
  language: "en",
  chapterArticleIds: CHAPTER_BOOK_CHAPTERS.map((c) => c.id),
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"1".repeat(64)}`,
  tags: [],
  addedAt: "2026-08-20T00:00:00.000Z",
});

/** Seed the book + its chapter rows (after the app initialized its database). */
export async function seedChapterBook(page: Page): Promise<void> {
  await seedStoreRows(page, "books", [CHAPTER_BOOK]);
  await seedStoreRows(
    page,
    "articles",
    CHAPTER_BOOK_CHAPTERS.map((article) => ({ ...article, bookId: CHAPTER_BOOK_ID })),
  );
}
