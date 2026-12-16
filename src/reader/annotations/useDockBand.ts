// src/reader/annotations/useDockBand.ts
// ADR 0025 — the margin band Highlights and notes can dock in, kept current
// as the window, zoom, measure or reading surface change. Null while there
// is no room (the panel then leaves quietly and returns with the room).
// Reads geometry only: it never touches the reading column.
import { useEffect, useState } from "react";
import { currentViewportRect, visibleReadingColumnRect } from "./notePlacement";
import { dockBand, type DockBand } from "./highlightsAndNotesModel";

function sameBand(a: DockBand | null, b: DockBand | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a.left - b.left) < 0.5 && Math.abs(a.width - b.width) < 0.5;
}

export function useDockBand(enabled: boolean): DockBand | null {
  const [band, setBand] = useState<DockBand | null>(null);
  useEffect(() => {
    if (!enabled) {
      setBand(null);
      return;
    }
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      const next = dockBand(visibleReadingColumnRect(), currentViewportRect());
      setBand((prev) => (sameBand(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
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
    // The reading surface remounts on mode swaps and page renders.
    const main = document.getElementById("main") ?? document.body;
    const mutations = new MutationObserver((records) => {
      const surfaceAdded = records.some((r) =>
        Array.from(r.addedNodes).some(
          (n) =>
            n instanceof Element &&
            (n.matches(".article-body") || n.querySelector(".article-body")),
        ),
      );
      if (surfaceAdded) {
        observeBodies();
        schedule();
      }
    });
    mutations.observe(main, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("resize", schedule);
      vv?.removeEventListener("resize", schedule);
      resizes.disconnect();
      mutations.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [enabled]);
  return band;
}
