// src/reader/annotations/BookmarkMarks.tsx
// The small bookmark beside each marked block (CONTEXT.md "Bookmark"), at the
// start edge of the text. Like margin notes, the layer is position:fixed and
// outside the <article>: it only reads the text's geometry, so a bookmark
// never shifts a word or a page. Pointer only and aria-hidden: from the
// keyboard S opens the block's bookmark, and Highlights and notes lists them.
import { memo, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { CanonicalArticle } from "../../content/types";
import { BookmarkIcon } from "../../ui/icons";
import { renderedStopsOf, stopModel, surfaceBlocks } from "../blockStepping";
import { effectiveZoom } from "./anchorPosition";
import type { ResolvedBookmark } from "./bookmarks";
import { watchReading } from "./MarginNotes";
import { visibleReadingColumnRect } from "./notePlacement";

/** Between the mark and the text: the block marker runs in it. */
const TEXT_GAP = 14;

/** The bookmark's mark while it is on screen. */
export function bookmarkMarkFor(id: string): HTMLElement | null {
  const mark = Array.from(document.querySelectorAll<HTMLElement>(".bookmark-mark")).find(
    (el) => el.dataset.bookmarkId === id,
  );
  return mark && !mark.hidden ? mark : null;
}

export const BookmarkMarks = memo(function BookmarkMarks({
  article,
  articleEl,
  bookmarks,
  locatedId,
  onOpen,
}: {
  article: CanonicalArticle;
  articleEl: HTMLElement | null;
  bookmarks: readonly ResolvedBookmark[];
  /** The one the reader was just taken to, marked for a moment. */
  locatedId: string | null;
  onOpen: (id: string) => void;
}): React.ReactElement | null {
  const layerRef = useRef<HTMLDivElement>(null);
  const placed = bookmarks.filter((b) => b.stop !== null);

  const place = useCallback(() => {
    const layer = layerRef.current;
    const column = visibleReadingColumnRect();
    if (!layer || !articleEl || !column) return;
    // Where each block starts on this surface (in pages, its rest on a later
    // page is not its start).
    const marks = Array.from(layer.querySelectorAll<HTMLElement>(".bookmark-mark"));
    // Only the marked blocks: this runs on every scrolled frame.
    const blocks = new Set(marks.map((mark) => (mark.dataset.stop ?? "").split(".")[0]!));
    const model = stopModel(article);
    const starts = new Map(
      surfaceBlocks(articleEl)
        .filter((el) => blocks.has(el.dataset.blockIndex ?? ""))
        .flatMap((el) => renderedStopsOf(el, model))
        .filter((r) => !r.continuation)
        .map((r) => [r.stop.key, r.el]),
    );
    const zoom = effectiveZoom();
    for (const mark of marks) {
      const el = starts.get(mark.dataset.stop ?? "");
      const rect = el?.getBoundingClientRect();
      mark.hidden = rect === undefined || rect.height === 0;
      if (!el || !rect || mark.hidden) continue;
      // A narrow page's inset holds a smaller mark, still off the text.
      const tight = column.left < TEXT_GAP + 24;
      mark.toggleAttribute("data-tight", tight);
      mark.style.width = tight ? `${column.left / zoom}px` : "";
      const box = mark.getBoundingClientRect();
      // Centered on the block's first line.
      const line = Number.parseFloat(getComputedStyle(el).lineHeight) * zoom || box.height;
      mark.style.left = `${(tight ? 0 : column.left - TEXT_GAP - box.width) / zoom}px`;
      mark.style.top = `${(rect.top + (Math.min(line, rect.height) - box.height) / 2) / zoom}px`;
    }
  }, [article, articleEl]);

  useLayoutEffect(place, [place, bookmarks]);
  const any = placed.length > 0;
  useEffect(() => (any ? watchReading(place) : undefined), [any, place]);

  if (!any) return null;
  return (
    <div ref={layerRef} className="bookmark-marks" aria-hidden="true">
      {placed.map(({ record, stop }) => (
        <button
          key={record.id}
          type="button"
          tabIndex={-1}
          className="bookmark-mark"
          data-bookmark-id={record.id}
          data-stop={stop!.key}
          data-noted={record.note.trim() !== "" ? "" : undefined}
          data-located={record.id === locatedId ? "" : undefined}
          title={record.note.trim() !== "" ? record.note.trim() : "Bookmark"}
          onClick={() => onOpen(record.id)}
        >
          <BookmarkIcon />
        </button>
      ))}
    </div>
  );
});
