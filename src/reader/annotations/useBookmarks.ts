// src/reader/annotations/useBookmarks.ts
// One reading's bookmarks: loaded with the reading, written through at once.
// Every change resolves to whether it was stored, so the caller can say so.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BookmarkRecord } from "../../content/schema";
import type { CanonicalArticle } from "../../content/types";
import {
  deleteBookmark,
  loadBookmarks,
  saveBookmark,
  saveBookmarkNote,
} from "../../persistence/bookmarksStore";
import type { BlockStop } from "../blockStepping";
import { bookmarkFor, resolveBookmarks, type ResolvedBookmark } from "./bookmarks";

export interface BookmarksApi {
  /** In reading order. */
  bookmarks: readonly ResolvedBookmark[];
  /** The article id whose bookmarks these are, once they have loaded (or
   *  couldn't be: reading never waits on storage). */
  loadedFor: string | null;
  /** Bookmark a block; null when it couldn't be stored. */
  add: (stop: BlockStop) => Promise<BookmarkRecord | null>;
  setNote: (id: string, note: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
}

const NONE: readonly BookmarkRecord[] = [];

export function useBookmarks(article: CanonicalArticle | null): BookmarksApi {
  const [state, setState] = useState<{ id: string | null; records: readonly BookmarkRecord[] }>({
    id: null,
    records: NONE,
  });
  const articleId = article?.id ?? null;
  useEffect(() => {
    if (articleId === null) return;
    let live = true;
    loadBookmarks(articleId)
      .catch(() => NONE)
      .then((records) => {
        if (live) setState({ id: articleId, records });
      });
    return () => {
      live = false;
    };
  }, [articleId]);

  const records = state.id === articleId ? state.records : NONE;
  const bookmarks = useMemo(
    () => (article === null ? [] : resolveBookmarks(article, records)),
    [article, records],
  );
  const change = useCallback(
    (id: string, next: (records: readonly BookmarkRecord[]) => readonly BookmarkRecord[]) =>
      setState((s) => (s.id === id ? { id, records: next(s.records) } : s)),
    [],
  );

  const add = useCallback(
    async (stop: BlockStop) => {
      if (article === null) return null;
      const record = bookmarkFor(article, stop, crypto.randomUUID(), new Date().toISOString());
      try {
        await saveBookmark(record);
      } catch {
        return null;
      }
      change(article.id, (rows) => [...rows, record]);
      return record;
    },
    [article, change],
  );
  const setNote = useCallback(
    async (id: string, note: string) => {
      const updatedAt = new Date().toISOString();
      try {
        if (!(await saveBookmarkNote(id, note, updatedAt))) return false;
      } catch {
        return false;
      }
      if (articleId !== null) {
        change(articleId, (rows) => rows.map((r) => (r.id === id ? { ...r, note, updatedAt } : r)));
      }
      return true;
    },
    [articleId, change],
  );
  const remove = useCallback(
    async (id: string) => {
      try {
        await deleteBookmark(id);
      } catch {
        return false;
      }
      if (articleId !== null) change(articleId, (rows) => rows.filter((r) => r.id !== id));
      return true;
    },
    [articleId, change],
  );
  return useMemo(
    () => ({ bookmarks, loadedFor: state.id, add, setNote, remove }),
    [bookmarks, state.id, add, setNote, remove],
  );
}
