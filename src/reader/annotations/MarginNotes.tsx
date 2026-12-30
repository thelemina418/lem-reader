// src/reader/annotations/MarginNotes.tsx
// Issue #127 — margin notes (CONTEXT.md "Margin note"): each highlight's
// note shown read-only in the inline-end margin beside its passage, lined up
// with the top of its highlight and marked by a short tick at that line.
//
// Layout stability: the layer is position:fixed, outside the <article>, and
// only ever reads the reading surface's geometry — the measured column is
// never touched, so margin notes cannot change pagination or shift the text.
//
// Visual only: the layer is aria-hidden, holds no tab stops and lives
// outside the reading content, so screen readers and read-aloud never meet
// it. Readers reach notes through the highlight and the annotation panel,
// as before. A pointer click opens the same annotation panel the highlight
// opens.
//
// Placement re-runs (one rAF-coalesced pass) on scroll, resize, page turns
// and any change to the reading surface — the geometry decisions are the
// pure rules in marginNoteLayout.ts.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { hasNoteContent } from "../../annotations/noteText";
import { useHighlightOverlay } from "./HighlightOverlay";
import { visibleMarkForId } from "./highlightMarks";
import { currentViewportRect, visibleReadingColumnRect } from "./notePlacement";
import { marginNoteGutter, stackMarginNotes, type MarginNoteMeasure } from "./marginNoteLayout";
import { effectiveZoom } from "./anchorPosition";

const MARK_SELECTOR = "mark.highlight[data-highlight-id]";
const PAIRED_ATTR = "data-margin-paired";

export interface MarginNotesProps {
  /** Paginated mode bounds notes to the visible page; scrolling does not. */
  mode: "paginated" | "scrolling";
}

/** The margin note element for a highlight, if one is shown. */
export function marginNoteElementFor(highlightId: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(".margin-note[data-highlight-id]")) {
    if (el.dataset.highlightId === highlightId) return el;
  }
  return null;
}

/** The top (visual px) of the highlight's margin note while it is on screen,
 *  so the note editor can open in its place; null when no note is shown. */
export function marginNoteTopFor(highlightId: string): number | null {
  const el = marginNoteElementFor(highlightId);
  if (!el || el.hidden || el.closest(".margin-notes[data-room='none']")) return null;
  const rect = el.getBoundingClientRect();
  return rect.height > 0 ? rect.top : null;
}

/** Floating chrome outside the reading flow: its mounting, unmounting and
 *  content changes never move a passage, so they never re-place notes. */
const FLOATING_CHROME = ".selection-toolbar";

function insideFloatingChrome(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest(FLOATING_CHROME) != null;
}

/** Issue #177 — whether a mutation batch can have moved the reading surface.
 *  Only the selection toolbar mounting/unmounting (every new selection
 *  while one is up) or changing inside is excluded: re-placing notes then is
 *  pure cost (notes × marks getClientRects plus forced layouts). */
export function mutationsMayMoveText(records: MutationRecord[]): boolean {
  return records.some((record) => {
    if (insideFloatingChrome(record.target)) return false;
    if (record.type !== "childList") return true;
    const changed = [...record.addedNodes, ...record.removedNodes];
    return changed.length === 0 || !changed.every((node) => insideFloatingChrome(node));
  });
}

/** A list or dialog scrolling by itself: the reading under it stayed put. */
export function scrolledOutsideReading(event: Event): boolean {
  return (
    event.type === "scroll" &&
    event.target instanceof Element &&
    event.target.closest(".hn-panel, dialog") !== null
  );
}

/** Runs `refresh` (one rAF-coalesced pass) whenever a passage can have moved:
 *  scrolling, resizing, page turns, font settling, typography. Returns the
 *  stop function. */
export function watchReading(refresh: () => void): () => void {
  let frame: number | null = null;
  const schedule = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      refresh();
    });
  };
  const onScroll = (event: Event) => {
    if (!scrolledOutsideReading(event)) schedule();
  };
  const vv = window.visualViewport;
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  vv?.addEventListener("resize", schedule);
  const mutations = new MutationObserver((records) => {
    if (mutationsMayMoveText(records)) schedule();
  });
  const main = document.getElementById("main") ?? document.body;
  mutations.observe(main, { childList: true, subtree: true, characterData: true });
  const resizes = new ResizeObserver(schedule);
  for (const body of document.querySelectorAll(".article-body")) resizes.observe(body);
  void document.fonts?.ready.then(schedule);
  return () => {
    window.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("resize", schedule);
    vv?.removeEventListener("resize", schedule);
    mutations.disconnect();
    resizes.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
}

/** The first laid-out line of a highlight's marks (skipping the hidden
 *  measurement clone), optionally within a page's vertical bounds. */
function firstLineOnSurface(highlightId: string, page: DOMRect | null): DOMRect | null {
  for (const mark of document.querySelectorAll<HTMLElement>(MARK_SELECTOR)) {
    if (mark.dataset.highlightId !== highlightId) continue;
    if (mark.closest(".article-body-measurement")) continue;
    for (const line of mark.getClientRects()) {
      if (line.height <= 0) continue;
      if (page && (line.top < page.top || line.bottom > page.bottom + 1)) continue;
      return line;
    }
  }
  return null;
}

// Issue #177 — memoized: `mode` is its only prop and everything else comes
// from the overlay context, so a route re-render that changes neither (a
// selection toolbar coming or going, say) no longer re-renders every note.
export const MarginNotes = memo(function MarginNotes({
  mode,
}: MarginNotesProps): React.ReactElement | null {
  const { highlights, setControlsFor, openPopoverFor, confirmDeleteFor, controlsFor } =
    useHighlightOverlay();
  const layerRef = useRef<HTMLDivElement | null>(null);
  const pairedRef = useRef<string | null>(null);

  // Hidden blocks and orphaned highlights render no visible mark, so they
  // never get a note; the status check keeps orphans out explicitly.
  const notes = useMemo(
    () =>
      highlights
        .filter((h) => h.status !== "orphan" && hasNoteContent(h.note?.text ?? ""))
        .map((h) => ({ id: h.record.id, text: h.note!.text.trim() })),
    [highlights],
  );
  const noteIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const activeId = openPopoverFor ?? confirmDeleteFor ?? controlsFor?.id ?? null;

  const place = useCallback(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const column = visibleReadingColumnRect();
    const gutter = marginNoteGutter(column, currentViewportRect());
    if (column === null || gutter === null) {
      layer.dataset.room = "none";
      return;
    }
    delete layer.dataset.room;
    const zoom = effectiveZoom();
    const noteEls = Array.from(layer.querySelectorAll<HTMLElement>(".margin-note"));
    const ticks = new Map(
      Array.from(layer.querySelectorAll<HTMLElement>(".margin-note-tick")).map((t) => [
        t.dataset.highlightId,
        t,
      ]),
    );

    // Anchors: the first line of each highlight's first visible mark. In
    // paginated mode only marks on the visible page count.
    const anchored: Array<{
      el: HTMLElement;
      tick?: HTMLElement;
      top: number;
      mid: number;
      left: number;
    }> = [];
    for (const el of noteEls) {
      const id = el.dataset.highlightId ?? "";
      const tick = ticks.get(id);
      // The highlight's first line on the reading surface. A highlight can
      // span blocks (one hidden) or pages, so take the first fragment with
      // a box — on the visible page in paginated mode.
      const line = firstLineOnSurface(id, mode === "paginated" ? column : null);
      if (line === null) {
        el.hidden = true;
        if (tick) tick.hidden = true;
        continue;
      }
      el.hidden = false;
      el.style.left = `${gutter.left / zoom}px`;
      el.style.width = `${gutter.width / zoom}px`;
      anchored.push({ el, tick, top: line.top, mid: line.top + line.height / 2, left: line.left });
    }
    // Reading order (a single column: top, then inline position).
    anchored.sort((a, b) => a.top - b.top || a.left - b.left);

    // Measure both heights: one-line preview first, then full (≤ 4 lines).
    for (const a of anchored) a.el.dataset.compact = "";
    const compactHeights = anchored.map((a) => a.el.getBoundingClientRect().height);
    for (const a of anchored) delete a.el.dataset.compact;
    const measures: MarginNoteMeasure[] = anchored.map((a, i) => ({
      id: a.el.dataset.highlightId ?? "",
      anchorTop: a.top,
      fullHeight: a.el.getBoundingClientRect().height,
      compactHeight: compactHeights[i]!,
    }));
    const slots = stackMarginNotes(
      measures,
      mode === "paginated"
        ? { top: column.top, bottom: column.bottom }
        : { top: Number.NEGATIVE_INFINITY, bottom: null },
    );
    slots.forEach((slot, i) => {
      const { el, tick, mid } = anchored[i]!;
      el.hidden = slot.hidden;
      if (slot.compact) el.dataset.compact = "";
      el.style.top = `${slot.top / zoom}px`;
      if (tick) {
        tick.hidden = slot.hidden;
        // A leader from just past the column edge into the note's
        // inline-start padding (it ends short of the text: the tick is
        // --space-md wide, the padding --space-md, so starting 4px before
        // the gutter leaves a 4px gap). Marks the line even when the note
        // is stacked below it.
        tick.style.left = `${(gutter.left - 4) / zoom}px`;
        tick.style.top = `${mid / zoom}px`;
      }
    });
  }, [mode]);

  // Re-place after every render that changes the notes, and on anything
  // that can move the passage under them.
  useLayoutEffect(() => {
    place();
  }, [place, notes, activeId]);

  const any = notes.length > 0;
  useEffect(() => (any ? watchReading(place) : undefined), [any, place]);

  // Pairing: hovering or focusing the note or its highlight emphasises both.
  useEffect(() => {
    const setPaired = (id: string | null) => {
      if (pairedRef.current === id) return;
      for (const el of document.querySelectorAll(`[${PAIRED_ATTR}]`))
        el.removeAttribute(PAIRED_ATTR);
      pairedRef.current = id;
      if (id === null) return;
      for (const mark of document.querySelectorAll<HTMLElement>(MARK_SELECTOR)) {
        if (mark.dataset.highlightId === id) mark.setAttribute(PAIRED_ATTR, "");
      }
      for (const el of document.querySelectorAll<HTMLElement>(
        ".margin-note[data-highlight-id], .margin-note-tick[data-highlight-id]",
      )) {
        if (el.dataset.highlightId === id) el.setAttribute(PAIRED_ATTR, "");
      }
    };
    const idAt = (target: EventTarget | null): string | null => {
      const el = (target as Element | null)?.closest?.(`${MARK_SELECTOR}, .margin-note`);
      const id = (el as HTMLElement | null)?.dataset.highlightId ?? null;
      return id !== null && noteIds.has(id) ? id : null;
    };
    // Hover wins while it lasts; focus holds the pairing otherwise.
    let hoverId: string | null = null;
    let focusId: string | null = idAt(document.activeElement);
    const sync = () => setPaired(hoverId ?? focusId);
    const onOver = (e: Event) => {
      hoverId = idAt(e.target);
      sync();
    };
    const onFocusIn = (e: Event) => {
      focusId = idAt(e.target);
      sync();
    };
    const onFocusOut = () => {
      focusId = null;
      sync();
    };
    sync();
    document.addEventListener("pointerover", onOver);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      setPaired(null);
    };
  }, [noteIds]);

  const open = (id: string) => {
    const mark = visibleMarkForId(id);
    if (!mark) return;
    // Focus the highlight first so closing the panel returns there.
    mark.focus({ preventScroll: true });
    setControlsFor({ id, rect: mark.getBoundingClientRect(), focus: false });
  };

  if (notes.length === 0) return null;
  return (
    <div ref={layerRef} className="margin-notes" aria-hidden="true" data-room="none">
      {notes.map((note) => (
        <div key={note.id} className="margin-note-group">
          <span className="margin-note-tick" data-highlight-id={note.id} hidden />
          {/* Pointer-only: not a tab stop (keyboard and screen readers open
              the note from the highlight itself). */}
          <div
            className="margin-note"
            data-highlight-id={note.id}
            data-active={note.id === activeId ? "" : undefined}
            hidden
            onClick={() => open(note.id)}
          >
            <p className="margin-note-text">{note.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
});
