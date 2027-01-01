// Issue #103 — a page turn must not rebuild Highlights and notes' rows.
// ArticleView re-renders on every turn and passes fresh inline handlers; on
// the heavy-library seed (~190 highlights on one article) rebuilding every
// row was about half of each turn's render task (trace evidence in the #103
// report). Rows are memoized on the highlights alone, and their actions
// call the LATEST handlers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { HighlightsAndNotes } from "../../../src/reader/annotations/HighlightsAndNotes";
import type { ResolvedHighlight } from "../../../src/reader/annotations/useAnnotationState";

let overlayHighlights: ResolvedHighlight[] = [];
vi.mock("../../../src/reader/annotations/HighlightOverlay", () => ({
  useHighlightOverlay: () => ({ highlights: overlayHighlights }),
}));
vi.mock("../../../src/reader/annotations/ArticleNotes", () => ({
  ArticleNotes: () => null,
}));
// The per-row text split is the cost probe: one call per rendered text run
// (quote, note, tags) per row render.
const runCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../../src/reader/annotations/highlightsAndNotesModel", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../../src/reader/annotations/highlightsAndNotesModel")
    >();
  return {
    ...real,
    matchRuns: (...args: Parameters<typeof real.matchRuns>) => {
      runCalls.count++;
      return real.matchRuns(...args);
    },
  };
});

function highlight(id: string, start: number, exact: string): ResolvedHighlight {
  return {
    record: { id, position: { start, end: start + exact.length }, quote: { exact } },
    resolvedPosition: { start, end: start + exact.length },
    status: "confident",
    note: null,
  } as unknown as ResolvedHighlight;
}

const BAND = { left: 900, width: 400, slide: 0 };
function props() {
  return {
    articleId: "a",
    placement: "docked" as const,
    open: true,
    band: BAND,
    currentId: null,
    getReadingOffset: () => 0,
    exportingHighlights: false,
    onClose: vi.fn(),
    onLocate: vi.fn(),
    onOpen: vi.fn(),
    onCopy: vi.fn(async () => true),
    onDelete: vi.fn(),
    onStep: vi.fn(),
    onExportHighlights: vi.fn(),
  };
}

afterEach(() => {
  runCalls.count = 0;
  overlayHighlights = [];
});

describe("Highlights and notes across reader re-renders (issue #103)", () => {
  it("does not re-render its rows when only the handlers change", () => {
    overlayHighlights = [highlight("h1", 10, "first passage"), highlight("h2", 40, "second")];
    const { rerender } = render(<HighlightsAndNotes {...props()} />);
    const afterMount = runCalls.count;
    expect(afterMount).toBeGreaterThan(0);

    // A page turn: ArticleView re-renders with fresh inline handlers.
    act(() => rerender(<HighlightsAndNotes {...props()} />));
    expect(runCalls.count).toBe(afterMount);
  });

  it("row actions call the handlers of the latest render", () => {
    overlayHighlights = [highlight("h1", 10, "first passage")];
    const stale = props();
    const { rerender } = render(<HighlightsAndNotes {...stale} />);
    const latest = props();
    act(() => rerender(<HighlightsAndNotes {...latest} />));

    fireEvent.click(screen.getByRole("button", { name: /^Go to highlight: first passage/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit highlight: first passage/ }));

    expect(latest.onLocate).toHaveBeenCalledWith("h1");
    expect(latest.onOpen).toHaveBeenCalledWith("h1");
    expect(stale.onLocate).not.toHaveBeenCalled();
    expect(stale.onOpen).not.toHaveBeenCalled();
  });

  it("lists rows in reading order and rebuilds when the highlights change", () => {
    overlayHighlights = [highlight("h1", 10, "first passage")];
    const p = props();
    const { rerender } = render(<HighlightsAndNotes {...p} />);
    overlayHighlights = [highlight("h0", 2, "a new earlier one"), ...overlayHighlights];
    act(() => rerender(<HighlightsAndNotes {...p} />));
    const entries = screen
      .getAllByRole("button", { name: /^Go to highlight:/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(entries).toEqual([
      "Go to highlight: a new earlier one",
      "Go to highlight: first passage",
    ]);
  });
});
