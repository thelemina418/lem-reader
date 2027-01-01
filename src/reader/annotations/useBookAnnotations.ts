// src/reader/annotations/useBookAnnotations.ts
// The other chapters' annotations while Highlights and notes is showing in a
// book's chapter (the open chapter's own come live from the reader). Loaded
// when the panel shows, and again when the reader returns to the window: they
// may have been changed in another tab.
import { useEffect, useState } from "react";
import type { ArticleNote } from "../../persistence/articleNotesStore";
import { loadChapterAnnotations } from "../../persistence/bookAnnotationsStore";
import type { ResolvedBookmark } from "./bookmarks";
import type { ResolvedHighlight } from "./useAnnotationState";

export interface ChapterAnnotations {
  highlights: readonly ResolvedHighlight[];
  articleNotes: readonly ArticleNote[];
  /** As stored: located only when their chapter opens. */
  bookmarks: readonly ResolvedBookmark[];
}

export interface BookAnnotations {
  status: "loading" | "ready" | "failed";
  byChapter: ReadonlyMap<string, ChapterAnnotations>;
}

const LOADING: BookAnnotations = { status: "loading", byChapter: new Map() };

export function useBookAnnotations(
  chapterIds: readonly string[],
  openId: string,
  enabled: boolean,
): BookAnnotations {
  const [state, setState] = useState<BookAnnotations>(LOADING);
  const key = chapterIds.filter((id) => id !== openId).join("\n");
  useEffect(() => {
    if (!enabled || key === "") return;
    let latest = 0;
    let live = true;
    const load = () => {
      const run = ++latest;
      loadChapterAnnotations(key.split("\n"))
        .then((chapters) => {
          if (!live || run !== latest) return;
          const byChapter = new Map<string, ChapterAnnotations>();
          for (const [id, chapter] of chapters) {
            byChapter.set(id, {
              articleNotes: chapter.articleNotes,
              bookmarks: chapter.bookmarks.map((record) => ({ record, stop: null })),
              highlights: chapter.highlights.map(({ record, note }) => ({
                record,
                note,
                status: "confident",
                resolvedPosition: record.position,
              })),
            });
          }
          setState({ status: "ready", byChapter });
        })
        .catch(() => {
          if (live && run === latest) setState({ status: "failed", byChapter: new Map() });
        });
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [key, enabled]);
  return state;
}
