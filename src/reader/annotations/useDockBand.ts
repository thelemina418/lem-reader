// src/reader/annotations/useDockBand.ts
// ADR 0025 — where Highlights and notes can dock beside the reading, kept
// current as the window, zoom, measure or reading surface change. Null while
// there is no room (the panel then leaves quietly and returns with the room).
//
// Where the margin alone is too narrow, the text column slides toward the
// left edge while the panel is docked. Its width never changes, so nothing
// repaginates. The slide is two custom properties on <html> that app.css
// spends (--reading-slide, --dock-inset). They are written here, in the frame
// that measured them, not through React: a resize must never paint (or
// report to the pagination engine) a column squeezed by a stale slide.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { effectiveZoom } from "./anchorPosition";
import { currentViewportRect, visibleReadingColumn } from "./notePlacement";
import { dockBand, type DockBand } from "./highlightsAndNotesModel";

/** Beside a scrolling column: the page's own inset. */
const SCROLLING_ROOM = { start: 16, gap: 16 };
/** Beside a page: the inset that seats the previous-page chevron, and room
 *  for the next-page chevron between the text and the panel. */
const PAGES_ROOM = { start: 56, gap: 52 };

function sameBand(a: DockBand | null, b: DockBand | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.slide - b.slide) < 0.5
  );
}

function setLength(name: string, px: number): void {
  const root = document.documentElement;
  if (px > 0) root.style.setProperty(name, `${px / effectiveZoom()}px`);
  else root.style.removeProperty(name);
}

/** What the last placing left on screen. While all of it still holds there is
 *  nothing to place again: page turns ask often, and moving the column away
 *  and back to measure it costs two layouts of the whole reading. */
interface Settled {
  band: DockBand | null;
  key: string;
}

function placeKey(docked: boolean, column: HTMLElement | null): string {
  const rect = column?.getBoundingClientRect();
  const viewport = currentViewportRect();
  return [
    docked,
    column?.classList.contains("paginated-surface"),
    rect?.left,
    rect?.width,
    viewport.left,
    viewport.width,
    effectiveZoom(),
  ].join();
}

/** Measure with the column where it sits on its own, then place it. */
function measureAndApply(docked: boolean, settled: Settled | null): Settled {
  if (settled !== null && settled.key === placeKey(docked, visibleReadingColumn())) return settled;
  setLength("--reading-slide", 0);
  const column = visibleReadingColumn();
  const paged = column?.classList.contains("paginated-surface") ?? false;
  const viewport = currentViewportRect();
  const zoom = effectiveZoom();
  const room = paged ? PAGES_ROOM : SCROLLING_ROOM;
  const band = dockBand(column?.getBoundingClientRect() ?? null, viewport, {
    start: room.start * zoom,
    gap: room.gap * zoom,
  });
  const showing = docked && band !== null;
  setLength("--reading-slide", showing ? band.slide : 0);
  setLength("--dock-inset", showing ? viewport.left + viewport.width - band.left : 0);
  return { band, key: placeKey(docked, column) };
}

export function useDockBand(enabled: boolean, docked: boolean): DockBand | null {
  const [band, setBand] = useState<DockBand | null>(null);
  const dockedRef = useRef(docked);
  const settledRef = useRef<Settled | null>(null);
  const measure = useCallback(() => {
    settledRef.current = measureAndApply(dockedRef.current, settledRef.current);
    const next = settledRef.current.band;
    setBand((prev) => (sameBand(prev, next) ? prev : next));
  }, []);
  // Opening and closing place the column before the panel paints.
  useLayoutEffect(() => {
    dockedRef.current = docked;
    if (enabled) measure();
  }, [enabled, docked, measure]);
  useEffect(() => {
    if (!enabled) {
      setBand(null);
      return;
    }
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    measure();
    const vv = window.visualViewport;
    window.addEventListener("resize", schedule);
    vv?.addEventListener("resize", schedule);
    const resizes = new ResizeObserver(schedule);
    const observeBodies = () => {
      for (const body of document.querySelectorAll(".article-body")) resizes.observe(body);
    };
    observeBodies();
    // The reading surface remounts on mode swaps and page renders, and the
    // mode is a class on the column itself.
    const main = document.getElementById("main") ?? document.body;
    const mutations = new MutationObserver((records) => {
      const surfaceChanged = records.some((r) =>
        r.type === "attributes"
          ? (r.target as Element).matches(".article-body")
          : Array.from(r.addedNodes).some(
              (n) =>
                n instanceof Element &&
                (n.matches(".article-body") || n.querySelector(".article-body")),
            ),
      );
      if (surfaceChanged) {
        observeBodies();
        schedule();
      }
    });
    mutations.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      window.removeEventListener("resize", schedule);
      vv?.removeEventListener("resize", schedule);
      resizes.disconnect();
      mutations.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      settledRef.current = null;
      setLength("--reading-slide", 0);
      setLength("--dock-inset", 0);
    };
  }, [enabled, measure]);
  return band;
}
