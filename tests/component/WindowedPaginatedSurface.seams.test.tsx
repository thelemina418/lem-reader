// Issue #213 / ADR 0024 — layout-window edges are invisible. The real
// paginator lays out synthetic settled measurements (whole-block rows of
// varied heights, so window edges almost never coincide with page ends);
// the windowed surface's published pages are compared with ONE pass over
// the whole reading. Browsers own actual line geometry (Playwright).
import { createRef, useMemo } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CanonicalArticle } from "../../src/content/types";
import type { BlockWindow } from "../../src/pagination/blockWindow";
import type { MeasurementResult } from "../../src/measurement/types";

const PAGE_HEIGHT = 400;
const ROWS = 230;
/** Row heights 40–160px in an irregular cycle: 32-row tiles never end a page. */
const heightOf = (i: number) => 40 + ((i * 37) % 7) * 20;

function measurementFor(article: CanonicalArticle, scope?: BlockWindow): MeasurementResult {
  const start = scope?.startBlock ?? 0;
  const end = scope?.endBlock ?? article.blocks.length;
  return {
    schemaVersion: 2,
    constraints: {
      font: "serif",
      size: 18,
      measure: 64,
      spacing: "comfortable",
      viewportWidthPx: 800,
      lang: "en",
    },
    computedAt: "2026-01-01T00:00:00Z",
    ...(scope ? { scope: { ...scope, articleId: article.id, revision: article.revision } } : {}),
    blocks: article.blocks.slice(start, end).map((_, k) => ({
      kind: "paragraph",
      heightPx: heightOf(start + k),
      lineCount: 1,
      lineBoxes: [],
    })),
  };
}

vi.mock("../../src/measurement/useMeasurement", () => ({
  useMeasurement: (article: CanonicalArticle, _ref: unknown, scope: BlockWindow | undefined) => ({
    trustedView: useMemo(() => (scope ? measurementFor(article, scope) : null), [article, scope]),
  }),
}));

import { ArticleSchema } from "../../src/content/schema";
import { blockWindows } from "../../src/pagination/blockWindow";
import { paginateDocument } from "../../src/pagination/fragment";
import { pageStartGlobalOffset } from "../../src/pagination/anchor";
import { articleGraphemeIndex } from "../../src/content/normalizeText";
import { DiagnosticBus } from "../../src/measurement/diagnostics";
import { WindowedPaginatedSurface } from "../../src/reader/WindowedPaginatedSurface";
import type { PaginatedSurfaceHandle } from "../../src/reader/PaginatedSurface";
import type { PageFragment } from "../../src/pagination/types";

const article = ArticleSchema.parse({
  id: "seamless-windows",
  revision: 1,
  lang: "en",
  provenance: {
    title: "Seamless windows",
    retrievedAt: "2026-01-01T00:00:00Z",
    originalHtmlHash: "seamless-windows",
  },
  blocks: Array.from({ length: ROWS }, (_, i) => ({
    kind: "paragraph",
    content: [{ text: `Passage ${i}.` }],
  })),
});

/** A page as the block rows it shows (whole-block rows in this fixture). */
const rowsOf = (page: PageFragment) => page.blocks.map((entry) => entry.blockIndex);

/** One pass over the whole reading: the layout window edges must reproduce. */
function singlePassPages(): number[][] {
  const result = paginateDocument({
    article,
    measurement: measurementFor(article, { startBlock: 0, endBlock: ROWS }),
    pageContentBoxHeightPx: PAGE_HEIGHT,
    firstPageReservedPx: 0,
    diagnostics: new DiagnosticBus(),
    signal: new AbortController().signal,
  });
  expect(result.status).toBe("ok");
  return result.pages.map(rowsOf);
}

function mount(initialAnchorOffset = 0) {
  const articleEl = document.createElement("article");
  const viewport = document.createElement("div");
  viewport.className = "page-viewport";
  viewport.getBoundingClientRect = () => ({ height: PAGE_HEIGHT, top: 0 }) as DOMRect;
  Object.defineProperty(viewport, "clientHeight", { value: PAGE_HEIGHT });
  articleEl.appendChild(viewport);
  document.body.appendChild(articleEl);
  const ref = createRef<PaginatedSurfaceHandle>();
  const mounted = render(
    <WindowedPaginatedSurface
      ref={ref}
      article={article}
      articleEl={articleEl}
      windows={blockWindows(article)}
      initialAnchorOffset={initialAnchorOffset}
      diagnostics={new DiagnosticBus()}
    />,
    { container: viewport },
  );
  return {
    ref,
    viewport,
    cleanup: () => {
      mounted.unmount();
      articleEl.remove();
    },
  };
}

function currentPage(ref: React.RefObject<PaginatedSurfaceHandle | null>): number[] {
  const state = ref.current!.getState()!;
  return rowsOf(ref.current!.getPages()![state.page - 1]!);
}

/** Turn until the reading's end/start, recording every page shown. */
async function walk(
  ref: React.RefObject<PaginatedSurfaceHandle | null>,
  direction: "next" | "previous",
): Promise<number[][]> {
  const shown = [currentPage(ref)];
  for (let guard = 0; guard < 200; guard++) {
    const state = ref.current!.getState()!;
    if (direction === "next" ? state.atEnd : state.atStart) return shown;
    const settled = vi.fn();
    act(() => {
      void ref.current!.turnAsync!(direction).then(settled);
    });
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    expect(settled.mock.calls[0]![0]).toMatchObject({ moved: true });
    shown.push(currentPage(ref));
  }
  throw new Error("walk did not reach the reading's edge");
}

describe("layout-window edges are invisible (issue #213)", () => {
  it("uses several tiles whose source edges do not fall on page ends", () => {
    const windows = blockWindows(article);
    expect(windows.length).toBeGreaterThan(5);
    const pageStarts = new Set(singlePassPages().map((rows) => rows[0]));
    const tileEdgesOnPageStarts = windows.slice(1).filter((w) => pageStarts.has(w.startBlock));
    // The fixture would prove nothing if the tiles already aligned.
    expect(tileEdgesOnPageStarts.length).toBeLessThan(windows.length - 1);
  });

  it("publishes exactly the single-pass pages, reading forward from the start", async () => {
    const { ref, cleanup } = mount();
    try {
      await waitFor(() => expect(ref.current?.getState()).not.toBeNull());
      expect(await walk(ref, "next")).toEqual(singlePassPages());
    } finally {
      cleanup();
    }
  });

  it("never ends a page short at a window edge", async () => {
    const { ref, cleanup } = mount();
    try {
      await waitFor(() => expect(ref.current?.getState()).not.toBeNull());
      const shown = await walk(ref, "next");
      // Every page but the last is full: its next row would not have fit.
      shown.slice(0, -1).forEach((rows, i) => {
        const used = rows.reduce((sum, row) => sum + heightOf(row), 0);
        expect(used + heightOf(shown[i + 1]![0]!)).toBeGreaterThan(PAGE_HEIGHT);
      });
    } finally {
      cleanup();
    }
  });

  it("reads backward through settled edges onto the same pages", async () => {
    const { ref, cleanup } = mount();
    try {
      await waitFor(() => expect(ref.current?.getState()).not.toBeNull());
      await walk(ref, "next");
      expect((await walk(ref, "previous")).reverse()).toEqual(singlePassPages());
    } finally {
      cleanup();
    }
  });

  it("after a deep entry, settles earlier edges by reading back, then matches one pass", async () => {
    const deep = articleGraphemeIndex(article).blockStartOffsets[170]!;
    const { ref, cleanup } = mount(deep);
    try {
      await waitFor(() => expect(ref.current?.getState()).not.toBeNull());
      const pages = ref.current!.getPages()!;
      expect(pages.some((page) => pageStartGlobalOffset(article, page) <= deep)).toBe(true);
      // Back to the start: every passage stays reachable on the way …
      const back = (await walk(ref, "previous")).reverse().flat();
      for (let row = 0; row <= 170; row++) expect(back).toContain(row);
      // … and the settled edges then reproduce the single pass exactly.
      expect(await walk(ref, "next")).toEqual(singlePassPages());
    } finally {
      cleanup();
    }
  });

  it("opens a passage on a window's dropped last page in the next window", async () => {
    const tile = blockWindows(article)[5]!;
    const tilePages = paginateDocument({
      article,
      measurement: measurementFor(article, tile),
      pageContentBoxHeightPx: PAGE_HEIGHT,
      firstPageReservedPx: 0,
      diagnostics: new DiagnosticBus(),
      signal: new AbortController().signal,
    }).pages.map(rowsOf);
    const dropped = tilePages.at(-1)!;
    const target = dropped.at(-1)!;
    const { ref, cleanup } = mount(articleGraphemeIndex(article).blockStartOffsets[target]!);
    try {
      await waitFor(() => expect(ref.current?.getState()?.windowStart).toBe(dropped[0]));
      // The dropped page's source is the next window's first page.
      expect(ref.current!.getState()?.page).toBe(1);
      expect(currentPage(ref).slice(0, dropped.length)).toEqual(dropped);
      expect(currentPage(ref)).toContain(target);
    } finally {
      cleanup();
    }
  });
  it("turning back from a deep entry lands on the page holding the passage before it", async () => {
    const tile = blockWindows(article)[5]!;
    const { ref, cleanup } = mount(
      articleGraphemeIndex(article).blockStartOffsets[tile.startBlock]!,
    );
    try {
      await waitFor(() => expect(ref.current?.getState()?.windowStart).toBe(tile.startBlock));
      expect(ref.current!.getState()?.page).toBe(1);
      const settled = vi.fn();
      act(() => {
        void ref.current!.turnAsync!("previous").then(settled);
      });
      await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
      expect(currentPage(ref)).toContain(tile.startBlock - 1);
    } finally {
      cleanup();
    }
  });
});
