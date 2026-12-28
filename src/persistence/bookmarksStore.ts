// src/persistence/bookmarksStore.ts
// Persistence seam for bookmarks (CONTEXT.md). Every row passes through
// BookmarkRecordSchema on the way out; one that doesn't parse is dropped, so
// a damaged row never hides the rest (STATE-04).
import { BookmarkRecordSchema, type BookmarkRecord } from "../content/schema";
import { db } from "./db";

function valid(rows: readonly unknown[]): BookmarkRecord[] {
  return rows.flatMap((row) => {
    const parsed = BookmarkRecordSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/** One reading's bookmarks, in no particular order. */
export async function loadBookmarks(articleId: string): Promise<BookmarkRecord[]> {
  return valid(await db.bookmarks.where("articleId").equals(articleId).toArray());
}

/** Every bookmark in the library (export and import). */
export async function loadAllBookmarks(): Promise<BookmarkRecord[]> {
  return valid(await db.bookmarks.toArray());
}

export async function saveBookmark(bookmark: BookmarkRecord): Promise<void> {
  await db.bookmarks.put(BookmarkRecordSchema.parse(bookmark));
}

/** Change a saved bookmark's note. One deleted meanwhile (in another tab)
 *  stays deleted; the result says whether there was one to change. */
export async function saveBookmarkNote(
  id: string,
  note: string,
  updatedAt: string,
): Promise<boolean> {
  return (await db.bookmarks.update(id, { note, updatedAt })) > 0;
}

export async function deleteBookmark(id: string): Promise<void> {
  await db.bookmarks.delete(id);
}
