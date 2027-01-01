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
// Skipped sections (CONTEXT.md, skips.ts): X, or "Skip words", leaves a word
// out of the middle and gives it two handles of its own, moved by the same
// keys and drags. Delete on one of them, or "Include again", takes the words
// back in.
//
// The handles position themselves (position: fixed) from the highlight's
// rendered <mark> slices on the visible surface (never the measurement
// clone). An end not on the visible page keeps its handle — focusable, at
// the page's corner on its side — so keyboard focus never drops.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  addSkip,
  extentWords,
  placeHandle,
  removeSkip,
  stepHandle,
} from "../../annotations/adjust";
import type { AdjustEnd, AdjustHandle, AdjustPassage } from "../../annotations/adjust";
import { domPointToGlobalOffset } from "../../annotations/capture";
import { StatusRegion } from "../../ui/StatusRegion";
import { effectiveZoom } from "./anchorPosition";
import { focusHighlightMark } from "./highlightMarks";
import { useHighlightOverlay } from "./HighlightOverlay";
import type { AdjustingSession } from "./HighlightOverlay";

export const ADJUSTING_STARTED_COPY =
  "Adjusting highlight. Arrow keys move an end by a word; with Shift, by a character. X skips words in the middle. Enter saves, Escape cancels.";
export const NOTHING_TO_SKIP_COPY =
  "There aren't enough words here to skip any. The highlight keeps a word on each side.";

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

/** The drawn pieces a handle's span shows as: the highlight's marks, or one
 *  skipped section's. */
function visiblePieces(id: string, skip: number | null): HTMLElement[] {
  const selector =
    skip === null
      ? `mark.highlight[data-highlight-id="${id}"]`
      : `[data-skipped-in="${id}"][data-skip-index="${skip}"]`;
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
    (m) => m.closest(".article-body-measurement") === null,
  );
}

const START: AdjustHandle = { skip: null, end: "start" };
const END: AdjustHandle = { skip: null, end: "end" };

/** Every handle in reading order, which is also the Tab order. */
function handlesOf(passage: AdjustPassage): AdjustHandle[] {
  return [
    START,
    ...passage.skips.flatMap((_, skip): AdjustHandle[] => [
      { skip, end: "start" },
      { skip, end: "end" },
    ]),
    END,
  ];
}

const keyOf = (h: AdjustHandle): string => `${h.skip ?? "ends"}-${h.end}`;

/** Where a handle's end is, in article offsets. */
function offsetOf(passage: AdjustPassage, h: AdjustHandle): number {
  return (h.skip === null ? passage.extent : passage.skips[h.skip]!)[h.end];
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
  const { article, setAdjustingPassage, finishAdjusting, cancelAdjusting } = useHighlightOverlay();
  const { id, passage, limits } = session;
  const passageRef = useRef(passage);
  passageRef.current = passage;
  const [edges, setEdges] = useState<Readonly<Record<string, Edge>>>({});
  const [status, setStatus] = useState("");
  const elementsRef = useRef(new Map<string, HTMLDivElement>());
  // The handle last focused: X skips beside it, "Include again" is its section.
  const [active, setActive] = useState<AdjustHandle>(END);
  // The handle to focus once the change that made it has rendered.
  const focusNextRef = useRef<AdjustHandle | null>(null);
  // The end a keyboard step just moved: if it lands off the visible surface,
  // the surface follows it (in pages, the page turns).
  const followRef = useRef<AdjustHandle | null>(null);
  const endingRef = useRef(false);

  /** Measure every handle's anchor from the pieces drawn on the visible page. */
  const measure = useCallback((): Record<string, Edge> | null => {
    const root = readingRootRef.current;
    if (!root) return null;
    const zoom = effectiveZoom();
    const area = pageArea(root).getBoundingClientRect();
    const corner = (end: AdjustEnd): Edge => ({
      x: (end === "start" ? area.left : area.right) / zoom,
      top:
        (end === "start" ? Math.max(area.top, 0) : Math.min(area.bottom, window.innerHeight) - 24) /
        zoom,
      height: 24 / zoom,
      onPage: false,
    });
    const next: Record<string, Edge> = {};
    for (const handle of handlesOf(passageRef.current)) {
      const pieces = visiblePieces(id, handle.skip);
      const atStart = handle.end === "start";
      const piece = pieces[atStart ? 0 : pieces.length - 1];
      const text = piece ? edgeText(piece, !atStart) : null;
      // A piece holds the true end only when its text edge resolves to that
      // end (a page may show a continuation slice).
      const at = text
        ? domPointToGlobalOffset(article, root, text, atStart ? 0 : text.data.length)
        : null;
      const target = offsetOf(passageRef.current, handle);
      const rects = piece?.getClientRects();
      const rect = rects?.[atStart ? 0 : rects.length - 1];
      next[keyOf(handle)] =
        rect && at !== null && (atStart ? at <= target : at >= target)
          ? {
              x: (atStart ? rect.left : rect.right) / zoom,
              top: rect.top / zoom,
              height: rect.height / zoom,
              onPage: true,
            }
          : corner(handle.end);
    }
    return next;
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
        setEdges((prev) => {
          const keys = Object.keys(next);
          return keys.length === Object.keys(prev).length &&
            keys.every((key) => sameEdge(prev[key] ?? null, next[key]!))
            ? prev
            : next;
        });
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
    const startShown = first?.[keyOf(START)]?.onPage ?? true;
    const endShown = first?.[keyOf(END)]?.onPage ?? true;
    if (!startShown && !endShown) revealOffset(session.original.extent.start);
    requestAnimationFrame(() => {
      elementsRef.current.get(keyOf(endShown ? END : START))?.focus();
      // Set after mount: a live region announces changes, not its first text.
      setStatus(ADJUSTING_STARTED_COPY);
    });
    // Once per session (keyed by id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A keyboard step that carried its end off the visible surface: follow it.
  useLayoutEffect(() => {
    const moved = followRef.current;
    if (moved === null) return;
    followRef.current = null;
    const edge = measure()?.[keyOf(moved)];
    if (!edge) return;
    const offset = offsetOf(passage, moved) - (moved.end === "start" ? 0 : 1);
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
  }, [passage, measure, paginated, revealOffset]);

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

  useLayoutEffect(() => {
    const handle = focusNextRef.current;
    if (handle === null) return;
    focusNextRef.current = null;
    elementsRef.current.get(keyOf(handle))?.focus();
  }, [passage]);

  const move = useCallback(
    (next: AdjustPassage) => {
      if (next === passageRef.current) return;
      passageRef.current = next;
      setAdjustingPassage(next);
    },
    [setAdjustingPassage],
  );

  const skipWords = useCallback(() => {
    const added = addSkip(article, passageRef.current, active);
    if (added === null) {
      setStatus(NOTHING_TO_SKIP_COPY);
      return;
    }
    const handle: AdjustHandle = { skip: added.index, end: "end" };
    focusNextRef.current = handle;
    followRef.current = handle;
    move(added.passage);
    const { text } = extentWords(article, added.passage.skips[added.index]!);
    setStatus(`Skipping “${text}”. Arrow keys move its ends. Delete includes it again.`);
  }, [active, article, move]);

  const includeAgain = (index: number) => {
    focusNextRef.current = END;
    setActive(END);
    move(removeSkip(passageRef.current, index));
    setStatus("Skipped words included again.");
  };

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
      } else if (e.key.toLowerCase() === "x" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) skipWords();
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
  }, [cancel, done, readingRootRef, skipWords]);

  const onHandleKey = (handle: AdjustHandle) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === "Delete" || e.key === "Backspace") && handle.skip !== null) {
      e.preventDefault();
      e.stopPropagation();
      includeAgain(handle.skip);
      return;
    }
    const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
    const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
    if (!forward && !back) return;
    e.preventDefault();
    e.stopPropagation();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const horizontal = e.key === "ArrowRight" || e.key === "ArrowLeft";
    const direction = (forward !== (rtl && horizontal) ? 1 : -1) as 1 | -1;
    const next = stepHandle(
      article,
      passageRef.current,
      limits,
      handle,
      direction,
      e.shiftKey ? "character" : "word",
    );
    if (next !== passageRef.current) followRef.current = handle;
    move(next);
  };

  // ── Dragging ─────────────────────────────────────────────────────────────
  const dragRef = useRef<{
    handle: AdjustHandle;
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

  const onPointerDown = (handle: AdjustHandle) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const edge = edges[keyOf(handle)];
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.focus();
    const zoom = effectiveZoom();
    const textX = edge ? edge.x * zoom : e.clientX;
    const textY = edge ? (edge.top + edge.height / 2) * zoom : e.clientY;
    dragRef.current = {
      handle,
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
        drag.handle.end === "end" &&
        (x >= area.right - EDGE_ZONE_PX || y >= area.bottom - EDGE_ZONE_PX)
          ? "next"
          : drag.handle.end === "start" &&
              (x <= area.left + EDGE_ZONE_PX || y <= area.top + EDGE_ZONE_PX)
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
    move(placeHandle(article, passageRef.current, limits, drag.handle, offset));
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    clearEdgeTimer();
    dragRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const { extent, skips } = passageRef.current;
    const { skip } = drag.handle;
    const words = extentWords(article, skip === null ? extent : skips[skip]!);
    setStatus(
      skip === null
        ? `Highlight now from “${words.first}” to “${words.last}”.`
        : `Skipping “${words.text}”.`,
    );
  };

  useEffect(() => () => clearEdgeTimer(), []);

  const handleView = (handle: AdjustHandle) => {
    const key = keyOf(handle);
    const edge = edges[key];
    const atStart = handle.end === "start";
    const words = extentWords(
      article,
      handle.skip === null ? passage.extent : passage.skips[handle.skip]!,
    );
    const word = atStart ? words.first : words.last;
    const section =
      handle.skip === null
        ? "highlight"
        : passage.skips.length > 1
          ? `skipped words ${handle.skip + 1}`
          : "skipped words";
    return (
      <div
        key={key}
        ref={(el) => {
          if (el) elementsRef.current.set(key, el);
          else elementsRef.current.delete(key);
        }}
        role="slider"
        tabIndex={0}
        aria-label={`${atStart ? "Start" : "End"} of ${section}`}
        aria-orientation="horizontal"
        aria-valuemin={limits.lower}
        aria-valuemax={limits.upper}
        aria-valuenow={offsetOf(passage, handle)}
        aria-valuetext={`${atStart ? "Starts" : "Ends"} at “${word}”`}
        aria-describedby="adjust-handles-help"
        className={`adjust-handle adjust-handle--${handle.end}${handle.skip !== null ? " adjust-handle--skip" : ""}${edge?.onPage === false ? " adjust-handle--off-page" : ""}`}
        data-adjust-end={handle.skip === null ? handle.end : undefined}
        style={
          edge
            ? { left: `${edge.x}px`, top: `${edge.top}px`, height: `${edge.height}px` }
            : { opacity: 0 }
        }
        onFocus={() => setActive(handle)}
        onKeyDown={onHandleKey(handle)}
        onPointerDown={onPointerDown(handle)}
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
      {handlesOf(passage).map(handleView)}
      <div className="adjust-bar" role="group" aria-label="Adjusting highlight">
        <p className="adjust-bar-label" id="adjust-handles-help">
          Adjusting highlight
          <span className="visually-hidden">
            . Arrow keys move an end by a word; with Shift, by a character. X skips words in the
            middle. Enter saves, Escape cancels.
          </span>
        </p>
        {active.skip !== null && active.skip < passage.skips.length && (
          <button
            type="button"
            className="btn btn-quiet"
            aria-keyshortcuts="Delete"
            onClick={() => includeAgain(active.skip!)}
          >
            Include again
          </button>
        )}
        <button type="button" className="btn btn-quiet" aria-keyshortcuts="X" onClick={skipWords}>
          Skip words
        </button>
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
