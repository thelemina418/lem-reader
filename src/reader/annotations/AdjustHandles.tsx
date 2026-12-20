// src/reader/annotations/AdjustHandles.tsx
// Issue #258 — Highlight adjusting (CONTEXT.md): the two handles on an
// adjusting highlight's ends, plus the adjusting bar (Done / Cancel and the
// session's status line).
//
// Each handle is ONE slider: draggable by pointer and touch (pointer events,
// touch-action: none), movable from the keyboard — the arrow keys move its
// end a word, Shift+arrow a character. A drag snaps to words. Every move goes
// through the pure rules in src/annotations/adjust.ts (region, eligible
// text, neighbors' edges, the one-word minimum), so the handles never offer
// an extent creation would refuse. While adjusting, Enter saves (Done) and
// Escape cancels, restoring the original passage exactly — the session is the
// topmost layer of the Escape ladder.
//
// In pages, the page turns while adjusting: a keyboard step that carries an
// end off the page shows the page holding it, and a drag held against the
// page's far edge (the end handle) or near edge (the start handle) turns
// the page so the end can cross onto it.
//
// The handles position themselves (position: fixed) from the highlight's
// rendered <mark> slices on the visible surface (never the measurement
// clone). An end not on the visible page keeps its handle — focusable, at
// the page's corner on its side — so keyboard focus never drops.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { extentWords, placeEnd, stepEnd } from "../../annotations/adjust";
import type { AdjustEnd } from "../../annotations/adjust";
import { domPointToGlobalOffset } from "../../annotations/capture";
import type { TextPositionSelector } from "../../content/normalizeText";
import { StatusRegion } from "../../ui/StatusRegion";
import { effectiveZoom } from "./anchorPosition";
import { focusHighlightMark } from "./highlightMarks";
import { useHighlightOverlay } from "./HighlightOverlay";
import type { AdjustingSession } from "./HighlightOverlay";

export const ADJUSTING_STARTED_COPY =
  "Adjusting highlight. Arrow keys move an end by a word; with Shift, by a character. Enter saves, Escape cancels.";

/** How long a drag must rest against the page edge before the page turns. */
const EDGE_TURN_DELAY_MS = 450;
/** How close to the page edge counts as "against" it (CSS px). */
const EDGE_ZONE_PX = 12;

export interface AdjustHandlesProps {
  /** The reading surface root (the <article>) — capture's readingRoot. */
  readingRootRef: RefObject<HTMLElement | null>;
  paginated: boolean;
  /** Bring `offset` into view: in pages, show the page holding it; in
   * scrolling, scroll its passage into view. */
  revealOffset: (offset: number) => void;
  /** Pages only: turn the page while a handle is dragged against its edge. */
  turnPage: (direction: "next" | "previous") => void;
}

/** A handle's anchor: the text edge it sits on, in viewport CSS px. */
interface Edge {
  x: number;
  top: number;
  height: number;
  /** False when the end is not on the visible surface (corner fallback). */
  onPage: boolean;
}

function visibleMarks(id: string): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(`mark.highlight[data-highlight-id="${id}"]`),
  ).filter((m) => m.closest(".article-body-measurement") === null);
}

function edgeText(mark: HTMLElement, last: boolean): Text | null {
  const walker = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
  let found: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n as Text).data.length === 0) continue;
    found = n as Text;
    if (!last) break;
  }
  return found;
}

function pageArea(root: HTMLElement): HTMLElement {
  for (const el of root.querySelectorAll<HTMLElement>(".page-fragment")) {
    if (el.closest(".article-body-measurement") === null) return el;
  }
  return root;
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    return pos ? { node: pos.offsetNode, offset: pos.offset } : null;
  }
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  return null;
}

function sameEdge(a: Edge | null, b: Edge | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.top === b.top && a.height === b.height && a.onPage === b.onPage;
}

/** Mounts the adjusting session's handles when one is open. Always mounted
 * on a reading surface: it also tells the panel that Adjust is available. */
export function AdjustHandles(props: AdjustHandlesProps): React.ReactElement | null {
  const { adjusting, registerAdjustHost } = useHighlightOverlay();
  useEffect(() => registerAdjustHost(), [registerAdjustHost]);
  if (adjusting === null) return null;
  return <AdjustSessionView key={adjusting.id} session={adjusting} {...props} />;
}

function AdjustSessionView({
  session,
  readingRootRef,
  paginated,
  revealOffset,
  turnPage,
}: AdjustHandlesProps & { session: AdjustingSession }): React.ReactElement {
  const { article, setAdjustingExtent, finishAdjusting, cancelAdjusting } = useHighlightOverlay();
  const { id, extent, limits } = session;
  const extentRef = useRef(extent);
  extentRef.current = extent;
  const [edges, setEdges] = useState<{ start: Edge | null; end: Edge | null }>({
    start: null,
    end: null,
  });
  const [status, setStatus] = useState("");
  const startRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // The end a keyboard step just moved: if it lands off the visible surface,
  // the surface follows it (in pages, the page turns).
  const followRef = useRef<AdjustEnd | null>(null);
  const endingRef = useRef(false);

  /** Measure both handles' anchors from the visible marks. */
  const measure = useCallback((): { start: Edge; end: Edge } | null => {
    const root = readingRootRef.current;
    if (!root) return null;
    const zoom = effectiveZoom();
    const area = pageArea(root).getBoundingClientRect();
    const current = extentRef.current;
    const marks = visibleMarks(id);
    const corner = (end: AdjustEnd): Edge => ({
      x: (end === "start" ? area.left : area.right) / zoom,
      top:
        (end === "start" ? Math.max(area.top, 0) : Math.min(area.bottom, window.innerHeight) - 24) /
        zoom,
      height: 24 / zoom,
      onPage: false,
    });
    let start = corner("start");
    let end = corner("end");
    const first = marks[0];
    const last = marks[marks.length - 1];
    if (first && last) {
      // A slice is the true end only when its text edge resolves to the
      // extent's own edge (a page may show a continuation slice).
      const firstText = edgeText(first, false);
      const startOffset = firstText ? domPointToGlobalOffset(article, root, firstText, 0) : null;
      const rectsFirst = first.getClientRects();
      if (startOffset !== null && startOffset <= current.start && rectsFirst.length > 0) {
        const r = rectsFirst[0]!;
        start = { x: r.left / zoom, top: r.top / zoom, height: r.height / zoom, onPage: true };
      }
      const lastText = edgeText(last, true);
      const endOffset = lastText
        ? domPointToGlobalOffset(article, root, lastText, lastText.data.length)
        : null;
      const rectsLast = last.getClientRects();
      if (endOffset !== null && endOffset >= current.end && rectsLast.length > 0) {
        const r = rectsLast[rectsLast.length - 1]!;
        end = { x: r.right / zoom, top: r.top / zoom, height: r.height / zoom, onPage: true };
      }
    }
    return { start, end };
  }, [article, id, readingRootRef]);

  // Keep the handles on their text through scrolls, resizes, page turns and
  // re-renders: measured before the first paint (so a handle is focusable
  // from the start), then one rAF loop for the session's lifetime,
  // committing only when an anchor actually moved.
  useLayoutEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = measure();
      if (next) {
        setEdges((prev) =>
          sameEdge(prev.start, next.start) && sameEdge(prev.end, next.end) ? prev : next,
        );
      }
    };
    const loop = () => {
      tick();
      frame = requestAnimationFrame(loop);
    };
    tick();
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [measure]);

  // Go to the passage first (the panel may have been opened from Highlights
  // and notes), then hand focus to the end handle — extending is the usual
  // adjustment.
  useEffect(() => {
    const first = measure();
    if (first && !first.start.onPage && !first.end.onPage) revealOffset(session.original.start);
    const handle = endRef.current;
    requestAnimationFrame(() => {
      (first?.end.onPage === false ? startRef.current : handle)?.focus();
      // Set after mount: a live region announces changes, not its first text.
      setStatus(ADJUSTING_STARTED_COPY);
    });
    // Once per session (keyed by id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A keyboard step that carried its end off the visible surface: follow it.
  useLayoutEffect(() => {
    const end = followRef.current;
    if (end === null) return;
    followRef.current = null;
    const next = measure();
    if (!next) return;
    const edge = next[end];
    const offset = end === "start" ? extent.start : extent.end - 1;
    if (!edge.onPage) {
      revealOffset(offset);
      return;
    }
    if (!paginated) {
      // Scrolling: keep the moved end on screen without re-centering.
      const zoom = effectiveZoom();
      const top = edge.top * zoom;
      const bottom = (edge.top + edge.height) * zoom;
      const margin = 48;
      if (top < margin) window.scrollBy(0, top - margin);
      else if (bottom > window.innerHeight - margin)
        window.scrollBy(0, bottom - window.innerHeight + margin);
    }
  }, [extent, measure, paginated, revealOffset]);

  const done = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    await finishAdjusting();
    requestAnimationFrame(() => focusHighlightMark(id));
  }, [finishAdjusting, id]);

  const cancel = useCallback(() => {
    if (endingRef.current) return;
    endingRef.current = true;
    cancelAdjusting();
    requestAnimationFrame(() => focusHighlightMark(id));
  }, [cancelAdjusting, id]);

  // The session is the topmost layer: Escape cancels and Enter saves before
  // any reader shortcut sees the key; a click on a highlight never opens a
  // panel mid-adjustment; the reading text is not selectable meanwhile.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      } else if (e.key === "Enter" && !e.isComposing) {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest("button, a[href], input, textarea, select, [contenteditable]")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        void done();
      }
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("mark.highlight")) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("click", onClick, true);
    const root = readingRootRef.current;
    root?.setAttribute("data-adjusting", "");
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("click", onClick, true);
      root?.removeAttribute("data-adjusting");
    };
  }, [cancel, done, readingRootRef]);

  const move = (next: TextPositionSelector) => {
    if (next === extentRef.current) return;
    extentRef.current = next;
    setAdjustingExtent(next);
  };

  const onHandleKey = (end: AdjustEnd) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
    const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
    if (!forward && !back) return;
    e.preventDefault();
    e.stopPropagation();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const horizontal = e.key === "ArrowRight" || e.key === "ArrowLeft";
    const direction = (forward !== (rtl && horizontal) ? 1 : -1) as 1 | -1;
    const next = stepEnd(
      article,
      extentRef.current,
      limits,
      end,
      direction,
      e.shiftKey ? "character" : "word",
    );
    if (next !== extentRef.current) followRef.current = end;
    move(next);
  };

  // ── Dragging ─────────────────────────────────────────────────────────────
  const dragRef = useRef<{
    end: AdjustEnd;
    pointerId: number;
    /** Pointer → text-edge offset at grab time (the grip hangs off the text). */
    dx: number;
    dy: number;
    edgeTimer: number | null;
    edgeSide: "next" | "previous" | null;
  } | null>(null);

  const clearEdgeTimer = () => {
    const drag = dragRef.current;
    if (drag && drag.edgeTimer !== null) window.clearTimeout(drag.edgeTimer);
    if (drag) {
      drag.edgeTimer = null;
      drag.edgeSide = null;
    }
  };

  const onPointerDown = (end: AdjustEnd) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const edge = edges[end];
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.focus();
    const zoom = effectiveZoom();
    const textX = edge ? edge.x * zoom : e.clientX;
    const textY = edge ? (edge.top + edge.height / 2) * zoom : e.clientY;
    dragRef.current = {
      end,
      pointerId: e.pointerId,
      dx: textX - e.clientX,
      dy: textY - e.clientY,
      edgeTimer: null,
      edgeSide: null,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const root = readingRootRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !root) return;
    e.preventDefault();
    const x = e.clientX + drag.dx;
    const y = e.clientY + drag.dy;
    if (paginated) {
      // Held against the page's edge on the end's own side → turn.
      const area = pageArea(root).getBoundingClientRect();
      const side =
        drag.end === "end" && (x >= area.right - EDGE_ZONE_PX || y >= area.bottom - EDGE_ZONE_PX)
          ? "next"
          : drag.end === "start" && (x <= area.left + EDGE_ZONE_PX || y <= area.top + EDGE_ZONE_PX)
            ? "previous"
            : null;
      if (side !== drag.edgeSide) {
        clearEdgeTimer();
        if (side !== null) {
          drag.edgeSide = side;
          const turnOnce = () => {
            turnPage(side);
            if (dragRef.current === drag && drag.edgeSide === side) {
              drag.edgeTimer = window.setTimeout(turnOnce, EDGE_TURN_DELAY_MS * 2);
            }
          };
          drag.edgeTimer = window.setTimeout(turnOnce, EDGE_TURN_DELAY_MS);
        }
      }
    }
    const caret = caretAt(x, y);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return;
    const offset = domPointToGlobalOffset(article, root, caret.node, caret.offset);
    if (offset === null) return;
    move(placeEnd(article, extentRef.current, limits, drag.end, offset));
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    clearEdgeTimer();
    dragRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const words = extentWords(article, extentRef.current);
    setStatus(`Highlight now from “${words.first}” to “${words.last}”.`);
  };

  useEffect(() => () => clearEdgeTimer(), []);

  const words = extentWords(article, extent);
  const handle = (end: AdjustEnd) => {
    const edge = edges[end];
    return (
      <div
        ref={end === "start" ? startRef : endRef}
        role="slider"
        tabIndex={0}
        aria-label={end === "start" ? "Start of highlight" : "End of highlight"}
        aria-orientation="horizontal"
        aria-valuemin={limits.lower}
        aria-valuemax={limits.upper}
        aria-valuenow={extent[end]}
        aria-valuetext={end === "start" ? `Starts at “${words.first}”` : `Ends at “${words.last}”`}
        aria-describedby="adjust-handles-help"
        className={`adjust-handle adjust-handle--${end}${edge?.onPage === false ? " adjust-handle--off-page" : ""}`}
        data-adjust-end={end}
        style={
          edge
            ? { left: `${edge.x}px`, top: `${edge.top}px`, height: `${edge.height}px` }
            : { opacity: 0 }
        }
        onKeyDown={onHandleKey(end)}
        onPointerDown={onPointerDown(end)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <span className="adjust-handle-grip" aria-hidden="true" />
      </div>
    );
  };

  return (
    <>
      {handle("start")}
      {handle("end")}
      <div className="adjust-bar" role="group" aria-label="Adjusting highlight">
        <p className="adjust-bar-label" id="adjust-handles-help">
          Adjusting highlight
          <span className="visually-hidden">
            . Arrow keys move an end by a word; with Shift, by a character. Enter saves, Escape
            cancels.
          </span>
        </p>
        <button type="button" className="btn btn-quiet adjust-bar-cancel" onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="btn adjust-bar-done" onClick={() => void done()}>
          Done
        </button>
        <StatusRegion className="visually-hidden">{status}</StatusRegion>
      </div>
    </>
  );
}
