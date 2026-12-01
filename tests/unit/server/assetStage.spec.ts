// tests/unit/server/assetStage.spec.ts
// Plan 20-02 Task 1 — the per-article collect/budget/deadline/fetch/rewrite
// stage (IMG-01/IMG-02; T-20-07/T-20-08/T-20-09). fetchImageAsset is mocked
// (vi.mock on the module — the 20-01 seam stays the only fetch path; the
// stage's own scheduling/budget/rewrite logic is what runs for real here).
//
// Contract under test (D20-04/D20-05/D-05 substrate byte-identity):
//   - every per-figure refusal is a TYPED VALUE on the returned blocks —
//     NO cell in this file uses an expected-throw assertion
//   - one bad image never blocks the article: refused figures stay
//     FigureBlocks with alt + caption intact and src omitted
//   - the rewrite touches ONLY src/originalSrc/width/height — the
//     blockNormalizedText figure-case output ([alt, captionText] joined on
//     BLOCK_SEPARATOR) is byte-identical before vs after, for every figure
//     position (top-level, nested-in-list, nested-in-blockquote)
//   - caps are deterministic in document order: count cap before any fetch,
//     response budget as a running decoded-byte total, deadline before each
//     dispatch
import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock the 20-01 fetch seam — the stage must schedule/budget/rewrite; the
// network + sniff behavior is pinned by fetchImageAsset.spec.ts.
vi.mock("../../../server/fetchImageAsset", () => ({
  fetchImageAsset: vi.fn(),
}));

import { createHash } from "node:crypto";
import { fetchImageAsset } from "../../../server/fetchImageAsset";
import type { ImageAsset } from "../../../server/fetchImageAsset";
import {
  runAssetStage,
  rewriteFiguresWithAssets,
  type AssetResolution,
} from "../../../server/assetStage";
import type { Block } from "../../../src/content/schema";
import { blockNormalizedText } from "../../../src/content/normalizeText";

/** The figure arm of Block (schema.ts exports the zod schema, not the type). */
type FigureT = Extract<Block, { kind: "figure" }>;
import {
  MAX_FIGURES_PER_ARTICLE,
  MAX_ASSET_RESPONSE_BYTES,
  ASSET_FETCH_CONCURRENCY,
} from "../../../src/ingestion/types";

const fetchMock = fetchImageAsset as unknown as ReturnType<typeof vi.fn>;

// ── Fixtures ─────────────────────────────────────────────────────────────────

/** A fake sniff result for `src`. assetId follows the img-<12hex> contract
 * (sha256 of the bytes — here the src string stands in for the bytes). */
function fakeAsset(src: string, byteLength = 16): ImageAsset {
  return {
    assetId: "img-" + createHash("sha256").update(src).digest("hex").slice(0, 12),
    contentType: "image/png",
    width: 640,
    height: 480,
    bytes: new Uint8Array(byteLength),
  };
}

function fig(
  src: string | undefined,
  alt = "A figure",
  caption: { text: string; marks: [] }[] = [{ text: "A caption", marks: [] }],
): FigureT {
  return { kind: "figure", alt, ...(src !== undefined ? { src } : {}), caption };
}

/** The four-field omit — everything EXCEPT src/originalSrc/width/height must
 * deep-equal the pre-rewrite figure (the D-05 substrate). */
function omitFigureFields(b: FigureT): Record<string, unknown> {
  const { src: _s, originalSrc: _o, width: _w, height: _h, ...rest } = b;
  return rest;
}

function findFigures(blocks: Block[]): FigureT[] {
  const out: FigureT[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.kind === "figure") out.push(b);
      else if (b.kind === "blockquote") walk(b.children);
      else if (b.kind === "bulleted-list" || b.kind === "numbered-list") {
        for (const item of b.items) walk(item.content);
      }
    }
  };
  walk(blocks);
  return out;
}

/** Per-top-level-block normalized-text snapshot — the substrate
 * byte-identity comparison basis (containers recurse inside the real
 * helper; no forked reimplementation in this spec). */
function substrateSnapshot(blocks: Block[]): string[] {
  return blocks.map((b) => blockNormalizedText(b));
}

beforeEach(() => {
  fetchMock.mockReset();
});

// ── rewriteFiguresWithAssets (pure rewrite) ─────────────────────────────────

describe("rewriteFiguresWithAssets", () => {
  it("rewrites an accepted figure to the asset ref with originalSrc + dims (ONLY those four fields differ)", () => {
    const before = fig("https://example.com/a.png");
    const asset = fakeAsset("https://example.com/a.png");
    const out = rewriteFiguresWithAssets([before], new Map([["https://example.com/a.png", asset]]));
    const after = out[0];
    if (!after || after.kind !== "figure") throw new Error("expected figure");
    expect(after.src).toBe("asset:" + asset.assetId);
    expect(after.src).toMatch(/^asset:img-[a-z0-9]{12}$/);
    expect(after.originalSrc).toBe("https://example.com/a.png");
    expect(after.width).toBe(640);
    expect(after.height).toBe(480);
    // Everything else deep-equals the pre-rewrite figure.
    expect(omitFigureFields(after)).toEqual(omitFigureFields(before));
  });

  it("refuses a figure by omitting src, keeping originalSrc provenance, alt + caption intact", () => {
    const before = fig("https://example.com/bad.png", "Broken art", [
      { text: "Caption stays ", marks: [] },
      { text: "intact", marks: [] },
    ]);
    const out = rewriteFiguresWithAssets(
      [before],
      new Map([["https://example.com/bad.png", "fetch"]]),
    );
    const after = out[0];
    if (!after || after.kind !== "figure") throw new Error("expected figure");
    expect(after.src).toBeUndefined();
    expect("src" in after).toBe(false);
    expect(after.originalSrc).toBe("https://example.com/bad.png");
    expect(after.alt).toBe("Broken art");
    expect(after.caption).toEqual(before.caption);
    expect(omitFigureFields(after)).toEqual(omitFigureFields(before));
  });

  it("leaves a no-src figure and a non-map-src figure unchanged", () => {
    const noSrc = fig(undefined, "Already refused");
    const out = rewriteFiguresWithAssets([noSrc], new Map());
    expect(out[0]).toEqual(noSrc);
  });

  it("recurses through blockquote children and list-item content", () => {
    const nested = fig("https://example.com/nested.png", "Nested");
    const inQuote = fig("https://example.com/quote.png", "Quoted");
    const blocks: Block[] = [
      {
        kind: "blockquote",
        children: [inQuote, { kind: "paragraph", content: [{ text: "p", marks: [] }] }],
      },
      {
        kind: "bulleted-list",
        items: [{ content: [nested] }],
      },
      {
        kind: "numbered-list",
        items: [{ content: [fig(undefined, "No src in list")] }],
        start: 1,
      },
    ];
    const out = rewriteFiguresWithAssets(
      blocks,
      new Map<string, AssetResolution>([
        ["https://example.com/nested.png", fakeAsset("https://example.com/nested.png")],
        ["https://example.com/quote.png", "type"],
      ]),
    );
    const figs = findFigures(out);
    expect(figs).toHaveLength(3);
    // Walk order: blockquote children first, then list items.
    expect(figs[0]?.src).toBeUndefined(); // "type"-refused quote figure
    expect(figs[0]?.originalSrc).toBe("https://example.com/quote.png");
    expect(figs[1]?.src).toMatch(/^asset:img-[a-z0-9]{12}$/); // list-nested accept
    expect(figs[2]?.src).toBeUndefined(); // pre-existing no-src figure
  });

  it("applies the caller's claimedSrc at every depth — quotation, bulleted and numbered list items (#92)", () => {
    const ok = fakeAsset("../images/ok.png");
    const blocks: Block[] = [
      { kind: "blockquote", children: [fig("../images/ok.png", "Quoted")] },
      { kind: "bulleted-list", items: [{ content: [fig("../images/bad.gif", "Bulleted")] }] },
      {
        kind: "numbered-list",
        items: [{ content: [fig("../images/ok.png", "Numbered")] }],
        start: 1,
      },
    ];
    const out = rewriteFiguresWithAssets(
      blocks,
      new Map<string, AssetResolution>([
        ["../images/ok.png", ok],
        ["../images/bad.gif", "animated"],
      ]),
      () => true,
    );
    const figs = findFigures(out);
    expect(figs).toHaveLength(3);
    expect(figs[0]?.src).toBe("asset:" + ok.assetId);
    expect(figs[0]?.width).toBe(640);
    expect(figs[0]?.height).toBe(480);
    expect(figs[0]?.originalSrc).toBeUndefined();
    expect(figs[1] && "src" in figs[1]).toBe(false);
    expect(figs[1]?.originalSrc).toBeUndefined();
    expect(figs[1]?.alt).toBe("Bulleted");
    expect(figs[2]?.src).toBe("asset:" + ok.assetId);
  });
});

// ── runAssetStage (collect / budget / deadline / fetch) ─────────────────────

describe("runAssetStage", () => {
  it("fetches unique http(s) srcs and returns rewritten blocks + assets + zero refusedCount on full success", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const blocks: Block[] = [
      fig("https://example.com/a.png"),
      { kind: "paragraph", content: [{ text: "text", marks: [] }] },
      fig("https://example.com/a.png"), // duplicate src — ONE fetch
      fig("https://example.com/b.png"),
    ];
    const before = substrateSnapshot(blocks);
    const result = await runAssetStage(blocks);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.refusedCount).toBe(0);
    expect(result.assets).toHaveLength(2);
    expect(result.assets.map((a) => a.assetId).sort()).toEqual(
      [
        fakeAsset("https://example.com/a.png").assetId,
        fakeAsset("https://example.com/b.png").assetId,
      ].sort(),
    );
    const figs = findFigures(result.blocks);
    expect(figs).toHaveLength(3);
    for (const f of figs) {
      expect(f.src).toMatch(/^asset:img-[a-z0-9]{12}$/);
      expect(f.originalSrc).toMatch(/^https:\/\//);
      expect(f.width).toBe(640);
      expect(f.height).toBe(480);
    }
    // Substrate byte-identity across the rewrite (D-05 / D19-01).
    expect(substrateSnapshot(result.blocks)).toEqual(before);
  });

  it("per-figure refusal: one refusing src among three — every block survives, refused figure keeps alt + caption with src omitted", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === "https://example.com/bad.png" ? "fetch" : fakeAsset(url),
    );
    const blocks: Block[] = [
      fig("https://example.com/one.png", "One"),
      fig("https://example.com/bad.png", "The bad one", [{ text: "caption", marks: [] }]),
      fig("https://example.com/three.png", "Three"),
    ];
    const before = substrateSnapshot(blocks);
    const result = await runAssetStage(blocks);

    expect(result.refusedCount).toBe(1);
    expect(result.assets).toHaveLength(2);
    const figs = findFigures(result.blocks);
    expect(figs).toHaveLength(3);
    expect(figs[1]?.src).toBeUndefined();
    expect(figs[1]?.alt).toBe("The bad one");
    expect(figs[1]?.caption).toEqual([{ text: "caption", marks: [] }]);
    expect(figs[0]?.src).toMatch(/^asset:img-/);
    expect(figs[2]?.src).toMatch(/^asset:img-/);
    expect(substrateSnapshot(result.blocks)).toEqual(before);
  });

  it("never throws when the fetch seam unexpectedly rejects — calm per-figure refusal instead", async () => {
    fetchMock.mockRejectedValue(new Error("unexpected infrastructure fault"));
    const blocks: Block[] = [fig("https://example.com/x.png", "X")];
    const result = await runAssetStage(blocks);
    expect(result.refusedCount).toBe(1);
    expect(findFigures(result.blocks)[0]?.src).toBeUndefined();
  });

  it("count cap: srcs beyond MAX_FIGURES_PER_ARTICLE refuse 'count' with NO fetch performed", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const over = 3;
    const blocks: Block[] = Array.from({ length: MAX_FIGURES_PER_ARTICLE + over }, (_, i) =>
      fig(`https://example.com/f${i}.png`),
    );
    const result = await runAssetStage(blocks);

    // Exactly the cap's worth of fetches — the beyond-cap srcs never fetch.
    expect(fetchMock).toHaveBeenCalledTimes(MAX_FIGURES_PER_ARTICLE);
    expect(result.assets).toHaveLength(MAX_FIGURES_PER_ARTICLE);
    expect(result.refusedCount).toBe(over);
    // The LAST `over` figures in document order are the refused ones.
    const figs = findFigures(result.blocks);
    for (let i = 0; i < over; i++) {
      const f = figs[MAX_FIGURES_PER_ARTICLE + i];
      expect(f?.src).toBeUndefined();
      expect(f?.originalSrc).toBe(`https://example.com/f${MAX_FIGURES_PER_ARTICLE + i}.png`);
    }
  });

  it("response budget: the first-come figure in document order admits; the one that would exceed refuses 'budget'", async () => {
    const half = Math.floor(MAX_ASSET_RESPONSE_BYTES / 2) + 1024; // two of these exceed 3MB together
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url, half));
    const blocks: Block[] = [
      fig("https://example.com/first.png", "First"),
      fig("https://example.com/second.png", "Second"),
      fig("https://example.com/third.png", "Third"),
    ];
    const before = substrateSnapshot(blocks);
    const result = await runAssetStage(blocks);

    // All three fetched (they are under the per-asset cap); only the first
    // admits to the running response budget — the second would push the
    // total over, and the third is beyond an already-exhausted budget.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.assets).toHaveLength(1);
    expect(result.assets[0]?.bytes.byteLength).toBe(half);
    expect(result.refusedCount).toBe(2);
    const figs = findFigures(result.blocks);
    expect(figs[0]?.src).toMatch(/^asset:img-/);
    expect(figs[1]?.src).toBeUndefined();
    expect(figs[2]?.src).toBeUndefined();
    expect(substrateSnapshot(result.blocks)).toEqual(before);
  });

  it("deadline: an already-expired deadline refuses every figure 'deadline' with zero fetches", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const blocks: Block[] = [fig("https://example.com/d1.png"), fig("https://example.com/d2.png")];
    const result = await runAssetStage(blocks, { deadlineMs: -1 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.assets).toHaveLength(0);
    expect(result.refusedCount).toBe(2);
    for (const f of findFigures(result.blocks)) {
      expect(f.src).toBeUndefined();
    }
  });

  it("deadline mid-flight: remaining srcs refuse 'deadline' once the wall-clock budget passes", async () => {
    fetchMock.mockImplementation(
      (url: string) => new Promise((resolve) => setTimeout(() => resolve(fakeAsset(url)), 30)),
    );
    const blocks: Block[] = Array.from({ length: 8 }, (_, i) =>
      fig(`https://example.com/slow${i}.png`),
    );
    // 20ms deadline: the in-flight batch (concurrency 4) resolves; the rest
    // refuse "deadline" at their dispatch check.
    const result = await runAssetStage(blocks, { deadlineMs: 20 });

    expect(fetchMock.mock.calls.length).toBeLessThan(8);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(result.refusedCount).toBe(8 - result.assets.length);
  });

  it("bounded concurrency: never more than ASSET_FETCH_CONCURRENCY fetches in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    fetchMock.mockImplementation((url: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise((resolve) =>
        setTimeout(() => {
          inFlight -= 1;
          resolve(fakeAsset(url));
        }, 10),
      );
    });
    const blocks: Block[] = Array.from({ length: 10 }, (_, i) =>
      fig(`https://example.com/c${i}.png`),
    );
    const result = await runAssetStage(blocks);
    expect(peak).toBeLessThanOrEqual(ASSET_FETCH_CONCURRENCY);
    expect(result.assets).toHaveLength(10);
    expect(result.refusedCount).toBe(0);
  });

  // ── Quick task 260908-ef5 — refererOrigin threading ────────────────────────
  // The stage forwards the orchestrator-derived article origin to the
  // fetchImageAsset seam's SECOND argument; an absent option forwards
  // undefined (the exact pre-260908-ef5 call shape — byte-stable).
  it("threads refererOrigin to fetchImageAsset's second argument; undefined when absent", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));

    await runAssetStage([fig("https://example.com/no-origin.png")]);
    expect(fetchMock).toHaveBeenCalledWith("https://example.com/no-origin.png", undefined);

    await runAssetStage([fig("https://example.com/with-origin.png")], {
      refererOrigin: "https://news.example.com",
    });
    const lastCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(lastCall?.[0]).toBe("https://example.com/with-origin.png");
    expect(lastCall?.[1]).toEqual({ refererOrigin: "https://news.example.com" });
  });

  it("substrate byte-identity for every figure position: top-level, nested-in-list, nested-in-blockquote", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("refuse") ? "type" : fakeAsset(url),
    );
    const blocks: Block[] = [
      fig("https://example.com/top-accept.png", "Top accepted", [
        { text: "top caption", marks: [] },
      ]),
      fig("https://example.com/refuse-top.png", "Top refused", [
        { text: "refused caption", marks: [] },
      ]),
      {
        kind: "blockquote",
        children: [
          fig("https://example.com/quote-accept.png", "Quote accepted"),
          fig("https://example.com/refuse-quote.png", "Quote refused"),
        ],
      },
      {
        kind: "bulleted-list",
        items: [
          { content: [fig("https://example.com/list-accept.png", "List accepted")] },
          { content: [fig("https://example.com/refuse-list.png", "List refused")] },
        ],
      },
      {
        kind: "numbered-list",
        items: [{ content: [fig(undefined, "Already refused in list")] }],
        start: 1,
      },
    ];
    const before = substrateSnapshot(blocks);
    const result = await runAssetStage(blocks);
    expect(substrateSnapshot(result.blocks)).toEqual(before);

    const figs = findFigures(result.blocks);
    expect(figs).toHaveLength(7);
    const accepted = figs.filter((f) => f.src?.startsWith("asset:"));
    const refused = figs.filter((f) => f.src === undefined);
    expect(accepted).toHaveLength(3);
    // 4 placeholder figures, but refusedCount covers only the figures THIS
    // stage refused — the pre-existing no-src figure is disclosed by its
    // placeholder surface (D20-06), not the stage's warning count.
    expect(refused).toHaveLength(4);
    expect(result.refusedCount).toBe(3);
  });
});

// ── Issue #86 — embed card thumbnails ride the asset stage ──────────────────

type CardT = Extract<Block, { kind: "embed-card" }>;

function card(id: string, title?: string): CardT {
  return {
    kind: "embed-card",
    embedKind: "video",
    provider: { id: "youtube", name: "YouTube" },
    url: `https://www.youtube.com/watch?v=${id}`,
    ...(title !== undefined ? { title: [{ text: title, marks: [] }] } : {}),
    author: { name: "A Channel" },
    capture: "captured",
  };
}

function findCards(blocks: Block[]): CardT[] {
  const out: CardT[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.kind === "embed-card") out.push(b);
      else if (b.kind === "blockquote") walk(b.children);
      else if (b.kind === "bulleted-list" || b.kind === "numbered-list") {
        for (const item of b.items) walk(item.content);
      }
    }
  };
  walk(blocks);
  return out;
}

describe("runAssetStage — embed card thumbnails (#86)", () => {
  it("fetches a captured card's thumbnail and stores it as an img- asset the card references", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const c = card("abc", "A talk");
    const thumb = "https://i.ytimg.com/vi/abc/hqdefault.jpg";
    const result = await runAssetStage([c], { thumbnailUrls: new Map([[c, thumb]]) });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.assets.map((a) => a.assetId)).toEqual([fakeAsset(thumb).assetId]);
    expect(findCards(result.blocks)[0]?.thumbnail).toEqual({
      src: "asset:" + fakeAsset(thumb).assetId,
      originalSrc: thumb,
      alt: "",
      width: 640,
      height: 480,
    });
    expect(result.refusedCount).toBe(0);
  });

  it("a refused, oversized or animated thumbnail leaves the card with no image and adds nothing to refusedCount", async () => {
    const refusals: Record<string, string> = {
      "https://i.ytimg.com/vi/a/x.jpg": "fetch",
      "https://i.ytimg.com/vi/b/x.jpg": "bytes",
      "https://i.ytimg.com/vi/c/x.jpg": "animated",
    };
    fetchMock.mockImplementation(async (url: string) => refusals[url] ?? fakeAsset(url));
    const cards = ["a", "b", "c"].map((id) => card(id, "T"));
    const thumbnailUrls = new Map(cards.map((c, i) => [c, Object.keys(refusals)[i] as string]));
    const result = await runAssetStage(cards, { thumbnailUrls });

    expect(result.assets).toHaveLength(0);
    expect(result.refusedCount).toBe(0);
    for (const c of findCards(result.blocks)) {
      expect(c).not.toHaveProperty("thumbnail");
      expect(c.capture).toBe("captured");
    }
  });

  it("thumbnails share the per-article image count with figures, in document order", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const figures: Block[] = Array.from({ length: MAX_FIGURES_PER_ARTICLE }, (_, i) =>
      fig(`https://example.com/f${i}.png`),
    );
    const c = card("late", "Late");
    const result = await runAssetStage([...figures, c], {
      thumbnailUrls: new Map([[c, "https://i.ytimg.com/vi/late/hqdefault.jpg"]]),
    });

    expect(fetchMock).toHaveBeenCalledTimes(MAX_FIGURES_PER_ARTICLE);
    expect(findCards(result.blocks)[0]).not.toHaveProperty("thumbnail");
    expect(result.refusedCount).toBe(0);
  });

  it("thumbnails share the response-byte budget with figures", async () => {
    const half = Math.floor(MAX_ASSET_RESPONSE_BYTES / 2) + 1024;
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url, half));
    const c = card("big", "Big");
    const result = await runAssetStage(
      [fig("https://example.com/first.png"), c, fig("https://example.com/third.png")],
      { thumbnailUrls: new Map([[c, "https://i.ytimg.com/vi/big/hqdefault.jpg"]]) },
    );

    expect(result.assets).toHaveLength(1);
    expect(findCards(result.blocks)[0]).not.toHaveProperty("thumbnail");
    // Only the over-budget FIGURE counts toward the images warning.
    expect(result.refusedCount).toBe(1);
  });

  it("sends the article Referer for figures only — never for a card thumbnail", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const c = card("ref", "Ref");
    const thumb = "https://i.ytimg.com/vi/ref/hqdefault.jpg";
    await runAssetStage([fig("https://example.com/figure.png"), c], {
      refererOrigin: "https://news.example.com",
      thumbnailUrls: new Map([[c, thumb]]),
    });
    const callFor = (url: string) => fetchMock.mock.calls.find((call) => call[0] === url);
    expect(callFor("https://example.com/figure.png")?.[1]).toEqual({
      refererOrigin: "https://news.example.com",
    });
    expect(callFor(thumb)?.[1]).toBeUndefined();
  });

  it("a card without a title gets a meaningful alt naming the card", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const c = card("untitled");
    const result = await runAssetStage([c], {
      thumbnailUrls: new Map([[c, "https://i.ytimg.com/vi/untitled/hqdefault.jpg"]]),
    });
    expect(findCards(result.blocks)[0]?.thumbnail?.alt).toBe(
      "Thumbnail for a YouTube video by A Channel",
    );
  });

  it.each([
    [{ id: "instagram", name: "Instagram" }, "post", "Thumbnail for an Instagram post"],
    [{ id: "x", name: "X" }, "post", "Thumbnail for an X post"],
    [{ id: "vimeo", name: "Vimeo" }, "video", "Thumbnail for a Vimeo video"],
    [
      { id: "unknown", name: "media.example.org" },
      "other",
      "Thumbnail for embedded content from media.example.org",
    ],
  ] as const)("an untitled %o %s card's alt reads naturally", async (provider, embedKind, alt) => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const c: CardT = {
      kind: "embed-card",
      embedKind,
      provider,
      url: "https://media.example.org/item/1",
      capture: "not-captured",
    };
    const result = await runAssetStage([c], {
      thumbnailUrls: new Map([[c, "https://media.example.org/item/1.jpg"]]),
    });
    expect(findCards(result.blocks)[0]?.thumbnail?.alt).toBe(alt);
  });

  it("finds cards in quotations and list items; cards without a thumbnail URL are untouched", async () => {
    fetchMock.mockImplementation(async (url: string) => fakeAsset(url));
    const quoted = card("q", "Quoted");
    const listed = card("l", "Listed");
    const plain = card("p", "Plain");
    const result = await runAssetStage(
      [
        { kind: "blockquote", children: [quoted] },
        { kind: "bulleted-list", items: [{ content: [listed] }] },
        plain,
      ],
      {
        thumbnailUrls: new Map([
          [quoted, "https://i.ytimg.com/vi/q/hqdefault.jpg"],
          [listed, "https://i.ytimg.com/vi/l/hqdefault.jpg"],
        ]),
      },
    );
    const [q, l, p] = findCards(result.blocks);
    expect(q?.thumbnail?.src).toMatch(/^asset:img-/);
    expect(l?.thumbnail?.src).toMatch(/^asset:img-/);
    expect(p).toBe(plain);
  });
});
