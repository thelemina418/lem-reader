// src/persistence/markUnread.ts
// Issue #259 (CONTEXT.md "Mark unread") — returning a begun reading to
// unread on purpose. One write per reading, in ONE transaction over the
// location and completion stores, so the place and the reading state move
// together or not at all:
//
//   1. The saved place goes back to the opening: every saved location row
//      of the reading (every revision) is rewritten at offset 0 with a fresh
//      savedAt. Rows are rewritten, never deleted, so the reset is itself a
//      newer reading signal: import's savedAt last-write-wins (and any later
//      sync built on it) carries it, and an older backup cannot revive the
//      old place.
//   2. The Time read already spent stops counting toward in progress: the
//      article's completion row is stamped `markedUnreadAt` (reading stats
//      keep every visit — readingState.countsTowardInProgress leaves out
//      visits begun before the stamp). The row is also set unfinished, so a
//      finished reading comes back unread, not finished.
//   3. Annotations are never touched (no highlight, note or article-note
//      store is reachable from here).
//
// A BOOK resets every chapter: each chapter's rows go back to offset 0 and
// each chapter's article row is stamped, and the book's own row is set
// unfinished. The chapters' fresh savedAt stamps step back one millisecond
// per Contents position, and the first chapter always gets a row, so the
// book's resume pointer (bookProgress.resolveResumeChapterId — the newest
// chapter position) lands on the book's opening, not on whichever chapter
// was read last.
//
// Failures propagate (the transaction rolls back whole) so the initiating
// control can say the save failed and offer a retry.
import { db } from "./db";
import type { LocationRecordRow } from "./db";
import { CompletionRecordSchema, LocationRecordSchema } from "../content/schema";
import type { Book, CompletionRecord } from "../content/schema";
import type { CanonicalArticle } from "../content/types";
import { completionTargetKey } from "../content/completion";
import { textStamp } from "../content/sameText";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Rewrite every saved location row of `articleId` at the opening. A row
 * that fails validation is left alone (STATE-04: never written onto); the
 * next location save replaces it, and the reader's restore already treats
 * it as no place. */
async function resetLocations(articleId: string, savedAt: string): Promise<void> {
  const rows = await db.location.filter((row) => row.articleId === articleId).toArray();
  const reset: LocationRecordRow[] = [];
  for (const row of rows) {
    if (!LocationRecordSchema.safeParse(row).success) continue; // never coerce
    reset.push({ ...row, graphemeOffset: 0, savedAt });
  }
  if (reset.length > 0) await db.location.bulkPut(reset);
}

/** The article's completion row: unfinished, stamped as marked unread. */
function unreadArticleRecord(articleId: string, updatedAt: string, markedUnreadAt: string) {
  const target = { kind: "article" as const, articleId };
  const record: CompletionRecord = {
    schemaVersion: 1,
    targetKey: completionTargetKey(target),
    target,
    finished: false,
    source: "reader",
    updatedAt,
    markedUnreadAt,
  };
  return record;
}

/**
 * markArticleUnread — Mark unread for a standalone article. Besides the
 * article's own place and row, a finished chapter of the article (a
 * work-chapter completion a list recorded) goes back to unfinished: an
 * unread reading has no finished parts.
 */
export async function markArticleUnread(articleId: string, now: Date = new Date()): Promise<void> {
  const at = now.getTime();
  const placeAt = iso(at);
  // The record's stamp is newer than the reset place it accompanies, so
  // it is the newest signal for the target (completion arbitration).
  const recordAt = iso(at + 1);
  await db.transaction("rw", db.location, db.completions, async () => {
    await resetLocations(articleId, placeAt);
    const chapterRows: CompletionRecord[] = [];
    for (const row of await db.completions.toArray()) {
      const parsed = CompletionRecordSchema.safeParse(row);
      if (
        parsed.success &&
        parsed.data.target.kind === "work-chapter" &&
        parsed.data.target.articleId === articleId &&
        parsed.data.finished
      ) {
        chapterRows.push({
          ...parsed.data,
          finished: false,
          source: "reader",
          updatedAt: recordAt,
        });
      }
    }
    await db.completions.bulkPut([
      unreadArticleRecord(articleId, recordAt, placeAt),
      ...chapterRows,
    ]);
  });
}

/**
 * markBookUnread — Mark unread for a book: every chapter back to its
 * opening, every chapter's Time read given up for in-progress purposes,
 * the book unfinished.
 *
 * @param firstChapter The book's first chapter as read (the reading
 *                     article — corrected when corrections apply), used to
 *                     write the opening row the resume pointer lands on.
 *                     Undefined when no chapter row is live; the existing
 *                     rows are still reset.
 */
export async function markBookUnread(
  book: Book,
  firstChapter: CanonicalArticle | undefined,
  now: Date = new Date(),
): Promise<void> {
  const at = now.getTime();
  const markedUnreadAt = iso(at);
  const recordAt = iso(at + 1);
  await db.transaction("rw", db.location, db.completions, async () => {
    // Contents position i gets now − i ms: the first chapter is newest.
    for (const [index, articleId] of book.chapterArticleIds.entries()) {
      await resetLocations(articleId, iso(at - index));
    }
    if (firstChapter !== undefined) {
      const row: LocationRecordRow = {
        schemaVersion: 1,
        articleId: firstChapter.id,
        ...textStamp(firstChapter),
        graphemeOffset: 0,
        savedAt: markedUnreadAt,
      };
      await db.location.put(row);
    }
    const bookTarget = { kind: "book" as const, bookId: book.id };
    await db.completions.bulkPut([
      {
        schemaVersion: 1,
        targetKey: completionTargetKey(bookTarget),
        target: bookTarget,
        finished: false,
        source: "reader",
        updatedAt: recordAt,
      },
      ...book.chapterArticleIds.map((articleId) =>
        unreadArticleRecord(articleId, recordAt, markedUnreadAt),
      ),
    ]);
  });
}
