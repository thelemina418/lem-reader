// Issue #213 / ADR 0024 — the pure seam: moving a layout-window edge to a
// page start re-partitions the windows without losing or repeating source.
import { describe, expect, it } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import {
  blockWindows,
  seamWindows,
  trailingPageSeam,
  windowGlobalEnd,
  windowGlobalStart,
} from "../../../src/pagination/blockWindow";
import type { BlockWindow } from "../../../src/pagination/blockWindow";
import type { PageFragment } from "../../../src/pagination/types";

function articleOf(blocks: unknown[], footnotes: unknown[] = []) {
  return ArticleSchema.parse({
    id: "seams",
    revision: 1,
    lang: "en",
    provenance: {
      title: "Seams",
      retrievedAt: "2026-01-01T00:00:00Z",
      originalHtmlHash: "seams",
    },
    blocks,
    footnotes,
  });
}

const prose = articleOf(
  Array.from({ length: 100 }, (_, i) => ({
    kind: "paragraph",
    content: [{ text: `Passage ${i}. Ordinary prose.` }],
  })),
);

/** The windows tile the reading: each starts where the previous one ends. */
function expectContiguous(article: typeof prose, windows: readonly BlockWindow[]) {
  expect(windowGlobalStart(article, windows[0]!)).toBe(0);
  for (let i = 1; i < windows.length; i++) {
    expect(windowGlobalStart(article, windows[i]!)).toBe(windowGlobalEnd(article, windows[i - 1]!));
  }
}

describe("seamWindows (issue #213)", () => {
  const windows = blockWindows(prose);

  it("moves the edge to the dropped page's start and hands the rest on", () => {
    expect(windows[0]).toEqual({ startBlock: 0, endBlock: 32 });
    const next = seamWindows(prose, windows, windows[0]!, { blockIndex: 27, startGrapheme: 0 })!;
    expect(next.slice(0, 2)).toEqual([
      { startBlock: 0, endBlock: 27 },
      { startBlock: 27, endBlock: 64 },
    ]);
    expect(next.slice(2)).toEqual(windows.slice(2));
    expectContiguous(prose, next);
  });

  it("is idempotent: the same cut over the same measured scope changes nothing", () => {
    const once = seamWindows(prose, windows, windows[0]!, { blockIndex: 27, startGrapheme: 0 })!;
    // The window is re-measured over its original (wider) scope.
    expect(seamWindows(prose, once, windows[0]!, { blockIndex: 27, startGrapheme: 0 })).toBe(once);
  });

  it("moves an already-moved edge again when a re-layout ends the page elsewhere", () => {
    const once = seamWindows(prose, windows, windows[0]!, { blockIndex: 27, startGrapheme: 0 })!;
    const again = seamWindows(prose, once, windows[0]!, { blockIndex: 30, startGrapheme: 0 })!;
    expect(again.slice(0, 2)).toEqual([
      { startBlock: 0, endBlock: 30 },
      { startBlock: 30, endBlock: 64 },
    ]);
    expectContiguous(prose, again);
  });

  it("merges a one-page window into its successor", () => {
    const next = seamWindows(prose, windows, windows[1]!, { blockIndex: 32, startGrapheme: 0 })!;
    expect(next).toHaveLength(windows.length - 1);
    expect(next[1]).toEqual({ startBlock: 32, endBlock: 96 });
    expectContiguous(prose, next);
  });

  it("never moves the reading's last edge (a true end, never a seam)", () => {
    const last = windows.at(-1)!;
    expect(
      seamWindows(prose, windows, last, { blockIndex: last.startBlock + 1, startGrapheme: 0 }),
    ).toBeNull();
  });

  it("refuses a cursor outside the measured scope", () => {
    expect(seamWindows(prose, windows, windows[0]!, { blockIndex: 40, startGrapheme: 0 })).toBe(
      null,
    );
  });

  it("cuts a giant paragraph mid-block at a legal slice boundary", () => {
    const giant = articleOf([
      { kind: "paragraph", content: [{ text: "word ".repeat(4000).trim() }] },
    ]);
    const tiles = blockWindows(giant);
    expect(tiles.length).toBeGreaterThan(1);
    const next = seamWindows(giant, tiles, tiles[0]!, { blockIndex: 0, startGrapheme: 5000 })!;
    expect(next[0]).toEqual({ startBlock: 0, endBlock: 1, endGrapheme: 5000 });
    expect(next[1]).toMatchObject({ startBlock: 0, startGrapheme: 5000 });
    expectContiguous(giant, next);
  });

  it("keeps the body→notes edge: body and note rows never share a page", () => {
    const noted = articleOf(
      [
        ...Array.from({ length: 40 }, (_, i) => ({
          kind: "paragraph",
          content: [{ text: `Passage ${i}.` }],
        })),
        { kind: "footnote-reference", footnoteId: "fn-1", marker: "[1]" },
      ],
      [{ id: "fn-1", content: [{ text: "A note body.", marks: [] }] }],
    );
    const tiles = blockWindows(noted);
    const lastBody = tiles.findIndex((w) => w.startFootnote !== undefined) - 1;
    expect(tiles[lastBody + 1]?.startFootnote).toBe(0);
    const body = tiles[lastBody]!;
    expect(
      seamWindows(noted, tiles, body, { blockIndex: body.startBlock + 2, startGrapheme: 0 }),
    ).toBeNull();
  });
});

describe("trailingPageSeam (issue #213)", () => {
  const page = (pageIndex: number, blockIndex: number): PageFragment => ({
    schemaVersion: 1,
    pageIndex,
    blocks: [{ blockIndex, startGrapheme: 0, endGrapheme: 5 }],
  });

  it("publishes every page but the last and names the last page's start", () => {
    const pages = [page(0, 0), page(1, 3), page(2, 7)];
    const seam = trailingPageSeam(pages)!;
    expect(seam.pages).toEqual(pages.slice(0, 2));
    expect(seam.cursor).toEqual({ blockIndex: 7, startGrapheme: 0 });
  });

  it("keeps a one-page window's page (the host merges the window instead)", () => {
    const seam = trailingPageSeam([page(0, 4)])!;
    expect(seam.pages).toHaveLength(1);
    expect(seam.cursor).toEqual({ blockIndex: 4, startGrapheme: 0 });
  });

  it("has no seam without pages", () => {
    expect(trailingPageSeam([])).toBeNull();
  });

  it("carries a note row's footnote index in the cursor", () => {
    const notePage: PageFragment = {
      schemaVersion: 1,
      pageIndex: 1,
      blocks: [{ blockIndex: 9, footnoteIndex: 2, startGrapheme: 4, endGrapheme: 9 }],
    };
    expect(trailingPageSeam([page(0, 0), notePage])!.cursor).toEqual({
      blockIndex: 9,
      startGrapheme: 4,
      footnoteIndex: 2,
    });
  });
});
