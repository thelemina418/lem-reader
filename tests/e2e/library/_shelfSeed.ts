// tests/e2e/library/_shelfSeed.ts
// Issue #207 — a small seeded shelf: three books (newest first in library
// order) — an unread one with a stored cover, one in progress, one
// finished — built through the shipped schemas, plus the library-open
// helpers the shelf specs share.
import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";
import { ArticleSchema, BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle, LocationRecord } from "../../../src/content/schema";
import { graphemeClusters, normalizeText } from "../../../src/content/normalizeText";
import { coverPng } from "../../unit/server/epub-fixtures";
import { seedRows } from "../portability/_portability";
import { LIBRARY_HEADING } from "../_library";

const HASH0 = `sha256:${"0".repeat(64)}`;

function totalOf(article: CanonicalArticle): number {
  return graphemeClusters(normalizeText(article), article.lang).length;
}

function makeChapter(bookId: string, index: number, title: string): CanonicalArticle {
  return ArticleSchema.parse({
    id: `${bookId}-c0${index}`,
    revision: 1,
    lang: "en",
    provenance: { title, retrievedAt: "2026-08-20T00:00:00.000Z", originalHtmlHash: HASH0 },
    blocks: [
      {
        kind: "paragraph",
        content: [
          {
            text: `${title}. The keeper climbed the stair at dusk and trimmed the wick, and the light went out across the water as it had every night of that long winter.`,
            marks: [],
          },
        ],
      },
    ],
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: HASH0,
      extractionConfidence: "high",
      extractionWarnings: [],
      bookId,
      chapterIndex: index,
    },
  });
}

function makeBook(
  id: string,
  title: string,
  addedAt: string,
  chapters: CanonicalArticle[],
  extra: Record<string, unknown> = {},
): Book {
  return BookSchema.parse({
    id,
    title,
    authors: ["Mara Quill"],
    language: "en",
    chapterArticleIds: chapters.map((c) => c.id),
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: `sha256:${"1".repeat(64)}`,
    tags: [],
    addedAt,
    ...extra,
  });
}

function loc(articleId: string, graphemeOffset: number, savedAt: string): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId,
    revision: 1,
    graphemeOffset,
    savedAt,
  });
}

// Three books, newest first in library order: an unread one with a stored
// cover, one in progress (typeset), one finished (typeset).
const COVER_BYTES = coverPng(240, 360);
const COVER_ID = `img-${createHash("sha256").update(COVER_BYTES).digest("hex").slice(0, 12)}`;
export const UNREAD_C = [makeChapter("epub-shelfunread1", 0, "Chapter 1. Arrival")];
export const READING_C = [
  makeChapter("epub-shelfreading", 0, "Chapter 1. The Lamp Room"),
  makeChapter("epub-shelfreading", 1, "Chapter 2. Fog Signals"),
];
export const DONE_C = [makeChapter("epub-shelfdone001", 0, "Chapter 1. The Last Light")];
export const UNREAD = makeBook(
  "epub-shelfunread1",
  "Harbour Charts",
  "2026-08-23T00:00:00.000Z",
  UNREAD_C,
  {
    coverAssetId: COVER_ID,
  },
);
export const READING = makeBook(
  "epub-shelfreading",
  "The Lighthouse Keeper",
  "2026-08-22T00:00:00.000Z",
  READING_C,
);
export const DONE = makeBook(
  "epub-shelfdone001",
  "A Finished Voyage",
  "2026-08-21T00:00:00.000Z",
  DONE_C,
);

export async function seedShelf(page: Page): Promise<void> {
  const chapters = [...UNREAD_C, ...READING_C, ...DONE_C];
  await seedRows(page, {
    books: [UNREAD, READING, DONE] as unknown as Record<string, unknown>[],
    articles: chapters.map((c) => ({ ...c, bookId: c.ingestionMeta!.bookId })) as unknown as Record<
      string,
      unknown
    >[],
    locations: [
      loc(READING_C[0]!.id, Math.floor(totalOf(READING_C[0]!) / 2), "2026-08-24T10:00:00.000Z"),
      loc(DONE_C[0]!.id, totalOf(DONE_C[0]!), "2026-08-24T09:00:00.000Z"),
    ] as unknown as Record<string, unknown>[],
    assets: [
      {
        articleId: UNREAD.id,
        assetId: COVER_ID,
        contentType: "image/png",
        byteLength: COVER_BYTES.byteLength,
        dataBytes: Array.from(COVER_BYTES),
        createdAt: "2026-08-23T00:00:00.000Z",
      },
    ],
  });
}

export async function openLibrary(page: Page, hash = "#/"): Promise<void> {
  await gotoThenReload(page, `${BASE}/${hash}`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("link", { name: /^All \(\d+\)/ })).toBeVisible({ timeout: 10_000 });
}

/** The Books section's shelf (issue #241 — one shelf under the default,
 * ungrouped order). */
export const shelf = (page: Page) => page.locator(".library-section-books .shelf");
export const tileTitles = (page: Page) => shelf(page).locator(".shelf-title");
