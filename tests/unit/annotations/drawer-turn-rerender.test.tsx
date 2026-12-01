// Issue #103 — a page turn must not rebuild the (usually closed) annotations
// drawer's entry list. ArticleView re-renders on every turn and passes the
// drawer fresh inline handlers; on the heavy-library seed (~190 highlights
// on one article) rebuilding every row was about half of each turn's render
// task (trace evidence in the #103 report). The list is now derived from the
// highlights alone, and its actions call the LATEST handlers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AnnotationsDrawer } from "../../../src/reader/annotations/AnnotationsDrawer";
import type { ResolvedHighlight } from "../../../src/reader/annotations/useAnnotationState";

let overlayHighlights: ResolvedHighlight[] = [];
vi.mock("../../../src/reader/annotations/HighlightOverlay", () => ({
  useHighlightOverlay: () => ({ highlights: overlayHighlights }),
}));
vi.mock("../../../src/reader/annotations/ArticleNotes", () => ({
  ArticleNotes: () => null,
}));
// The per-entry excerpt derivation is the cost probe: one call per row per
// list build (two per row — the visible excerpt and the jump aria-label).
const excerptCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../../src/annotations/excerpt", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/annotations/excerpt")>();
  return {
    ...real,
    firstFragmentExcerpt: (...args: Parameters<typeof real.firstFragmentExcerpt>) => {
      excerptCalls.count++;
      return real.firstFragmentExcerpt(...args);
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

function handlers() {
  return {
    onClose: vi.fn(),
    onNavigate: vi.fn(),
    onEditNote: vi.fn(),
    onDelete: vi.fn(),
    onExportHighlights: vi.fn(),
  };
}

afterEach(() => {
  excerptCalls.count = 0;
  overlayHighlights = [];
});

describe("AnnotationsDrawer across reader re-renders (issue #103)", () => {
  it("does not rebuild the entry list when only the handlers change", () => {
    overlayHighlights = [highlight("h1", 10, "first passage"), highlight("h2", 40, "second")];
    const first = handlers();
    const { rerender } = render(
      <AnnotationsDrawer open={false} articleId="a" exportingHighlights={false} {...first} />,
    );
    const afterMount = excerptCalls.count;
    expect(afterMount).toBeGreaterThan(0);

    // A page turn: ArticleView re-renders with fresh inline handlers.
    act(() =>
      rerender(
        <AnnotationsDrawer
          open={false}
          articleId="a"
          exportingHighlights={false}
          {...handlers()}
        />,
      ),
    );
    expect(excerptCalls.count).toBe(afterMount);
  });

  it("entry actions call the handlers of the latest render", () => {
    overlayHighlights = [highlight("h1", 10, "first passage")];
    const stale = handlers();
    const { rerender } = render(
      <AnnotationsDrawer open={false} articleId="a" exportingHighlights={false} {...stale} />,
    );
    const latest = handlers();
    act(() =>
      rerender(
        <AnnotationsDrawer open={false} articleId="a" exportingHighlights={false} {...latest} />,
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: /^Go to highlight: first passage/, hidden: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit note", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "Delete", hidden: true }));

    expect(latest.onNavigate).toHaveBeenCalledWith("h1");
    expect(latest.onEditNote).toHaveBeenCalledWith("h1");
    expect(latest.onDelete).toHaveBeenCalledWith("h1");
    expect(stale.onNavigate).not.toHaveBeenCalled();
    expect(stale.onEditNote).not.toHaveBeenCalled();
    expect(stale.onDelete).not.toHaveBeenCalled();
  });

  it("rebuilds the list when the highlights change", () => {
    overlayHighlights = [highlight("h1", 10, "first passage")];
    const props = handlers();
    const { rerender } = render(
      <AnnotationsDrawer open={false} articleId="a" exportingHighlights={false} {...props} />,
    );
    overlayHighlights = [highlight("h0", 2, "a new earlier one"), ...overlayHighlights];
    act(() =>
      rerender(
        <AnnotationsDrawer open={false} articleId="a" exportingHighlights={false} {...props} />,
      ),
    );
    const entries = screen
      .getAllByRole("button", { name: /^Go to highlight:/, hidden: true })
      .map((b) => b.getAttribute("aria-label"));
    expect(entries).toEqual([
      "Go to highlight: a new earlier one",
      "Go to highlight: first passage",
    ]);
  });
});
