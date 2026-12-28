// src/persistence/bookAnnotationsStore.ts
// The stored annotations of a book's chapters, for browsing them in
// Highlights and notes without opening each chapter. Read-only, through the
// per-article loaders' own validation. The records are as stored: a chapter's
// passages are only located against its text when it is opened.
import type { ArticleNote, BookmarkRecord, HighlightRecord, NoteRecord } from "../content/schema";
import { NoteRecordSchema } from "../content/schema";
import { loadArticleNotes } from "./articleNotesStore";
import { loadBookmarks } from "./bookmarksStore";
import { db } from "./db";
import { loadHighlights } from "./highlightsStore";

export interface StoredChapterAnnotations {
  /** In reading order. */
  highlights: { record: HighlightRecord; note: NoteRecord | null }[];
  articleNotes: ArticleNote[];
  /** In reading order. */
  bookmarks: BookmarkRecord[];
}

/** Every chapter's annotations by article id. Rejects when any of them can't
 *  be read, so a count is never quietly short. */
export async function loadChapterAnnotations(
  articleIds: readonly string[],
): Promise<Map<string, StoredChapterAnnotations>> {
  const chapters = await Promise.all(
    articleIds.map(async (id) => {
      const [loaded, notes, bookmarks] = await Promise.all([
        loadHighlights(id),
        loadArticleNotes(id),
        loadBookmarks(id),
      ]);
      if (!loaded.ok) throw new Error(`Highlights unavailable: ${loaded.reason}`);
      return { id, highlights: loaded.highlights, articleNotes: notes.notes, bookmarks };
    }),
  );
  const highlightIds = chapters.flatMap((c) => c.highlights.map((h) => h.id));
  const noteByHighlight = new Map<string, NoteRecord>();
  if (highlightIds.length > 0) {
    for (const row of await db.notes.where("highlightId").anyOf(highlightIds).toArray()) {
      const parsed = NoteRecordSchema.safeParse(row);
      if (parsed.success) noteByHighlight.set(parsed.data.highlightId, parsed.data);
    }
  }
  return new Map(
    chapters.map((c) => [
      c.id,
      {
        highlights: c.highlights
          .sort((a, b) => a.position.start - b.position.start || a.id.localeCompare(b.id))
          .map((record) => ({ record, note: noteByHighlight.get(record.id) ?? null })),
        articleNotes: c.articleNotes,
        bookmarks: c.bookmarks.sort((a, b) => a.position.start - b.position.start),
      },
    ]),
  );
}
