// Issue #258 — Highlight adjusting through the real provider + hook over
// mocked persistence: the live extent shows in `highlights` while adjusting,
// Escape (cancel) restores the original exactly with no write, Done persists
// the SAME record (id, note, tags, color, createdAt) with only its selectors
// changed, and a failed write rolls the passage back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import {
  HighlightOverlayProvider,
  type HighlightOverlayValue,
} from "../../../src/reader/annotations/HighlightOverlay";
import { saveHighlight } from "../../../src/persistence/highlightsStore";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import { deriveQuoteSelector } from "../../../src/content/normalizeText";
import { textStamp } from "../../../src/content/sameText";

const article: CanonicalArticle = ArticleSchema.parse({
  id: "adjust-article",
  revision: 1,
  lang: "en",
  provenance: {
    title: "Adjust",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "0".repeat(64),
  },
  blocks: [{ kind: "paragraph", content: [{ text: "One two three four five six." }] }],
});

// "two" = [4, 7); neighbor "five" = [19, 23).
const mocks = vi.hoisted(() => ({ records: [] as unknown[] }));
mocks.records = [
  {
    schemaVersion: 1,
    id: "hl-a",
    articleId: "adjust-article",
    ...textStamp(article),
    position: { start: 4, end: 7 },
    quote: deriveQuoteSelector(article, { start: 4, end: 7 }),
    createdAt: "2026-08-07T12:00:00.000Z",
    tags: ["kept"],
    color: "blue",
  },
  {
    schemaVersion: 1,
    id: "hl-b",
    articleId: "adjust-article",
    ...textStamp(article),
    position: { start: 19, end: 23 },
    quote: deriveQuoteSelector(article, { start: 19, end: 23 }),
    createdAt: "2026-08-07T12:00:00.000Z",
    tags: [],
    color: "default",
  },
];

vi.mock("../../../src/persistence/highlightsStore", () => ({
  loadHighlights: vi.fn(async () => ({ ok: true, highlights: mocks.records })),
  saveHighlight: vi.fn().mockResolvedValue(undefined),
  deleteHighlight: vi.fn().mockResolvedValue(undefined),
  setHighlightColor: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/persistence/notesStore", () => ({
  loadNote: vi.fn(async (id: string) =>
    id === "hl-a"
      ? { schemaVersion: 1, id: "n-a", highlightId: "hl-a", text: "My note", updatedAt: "x" }
      : null,
  ),
  saveNote: vi.fn().mockResolvedValue(undefined),
  deleteNote: vi.fn().mockResolvedValue(undefined),
}));

async function mount() {
  const apiRef = { current: null } as React.MutableRefObject<HighlightOverlayValue | null>;
  const onStatusAnnounce = vi.fn();
  render(
    <HighlightOverlayProvider article={article} apiRef={apiRef} onStatusAnnounce={onStatusAnnounce}>
      <span />
    </HighlightOverlayProvider>,
  );
  await waitFor(() => expect(apiRef.current?.highlights).toHaveLength(2));
  return { api: () => apiRef.current!, onStatusAnnounce };
}

const shown = (api: HighlightOverlayValue, id: string) =>
  api.highlights.find((h) => h.record.id === id)!;

describe("Highlight adjusting — provider + persistence (issue #258)", () => {
  afterEach(() => vi.clearAllMocks());

  it("bounds the session by the neighbor and shows the live extent", async () => {
    const { api } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    expect(api().adjusting).toMatchObject({
      id: "hl-a",
      original: { extent: { start: 4, end: 7 }, skips: [] },
      limits: { lower: 0, upper: 19 },
    });
    act(() => api().setAdjustingPassage({ extent: { start: 4, end: 13 }, skips: [] }));
    expect(shown(api(), "hl-a").resolvedPosition).toEqual({ start: 4, end: 13 });
    // The stored record is untouched until Done.
    expect(shown(api(), "hl-a").record.position).toEqual({ start: 4, end: 7 });
  });

  it("cancel restores the original exactly and writes nothing", async () => {
    const { api, onStatusAnnounce } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    act(() => api().setAdjustingPassage({ extent: { start: 0, end: 13 }, skips: [] }));
    act(() => api().cancelAdjusting());
    expect(api().adjusting).toBeNull();
    expect(shown(api(), "hl-a").resolvedPosition).toEqual({ start: 4, end: 7 });
    expect(saveHighlight).not.toHaveBeenCalled();
    expect(onStatusAnnounce).toHaveBeenCalledWith(expect.stringMatching(/cancelled/i));
  });

  it("Done persists the same highlight with only its passage changed", async () => {
    const { api } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    act(() => api().setAdjustingPassage({ extent: { start: 0, end: 13 }, skips: [] }));
    await act(async () => void (await api().finishAdjusting()));
    expect(saveHighlight).toHaveBeenCalledTimes(1);
    const written = vi.mocked(saveHighlight).mock.calls[0]![0];
    expect(written).toMatchObject({
      id: "hl-a",
      createdAt: "2026-08-07T12:00:00.000Z",
      tags: ["kept"],
      color: "blue",
      position: { start: 0, end: 13 },
      quote: { exact: "One two three" },
    });
    const after = shown(api(), "hl-a");
    expect(after.record.position).toEqual({ start: 0, end: 13 });
    expect(after.resolvedPosition).toEqual({ start: 0, end: 13 });
    expect(after.note?.text).toBe("My note");
  });

  it("Done with no change writes nothing", async () => {
    const { api } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    await act(async () => void (await api().finishAdjusting()));
    expect(saveHighlight).not.toHaveBeenCalled();
  });

  it("a failed write rolls the passage back and reports it", async () => {
    vi.mocked(saveHighlight).mockRejectedValueOnce(new Error("quota"));
    const { api, onStatusAnnounce } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    act(() => api().setAdjustingPassage({ extent: { start: 0, end: 13 }, skips: [] }));
    let ok = true;
    await act(async () => {
      ok = await api().finishAdjusting();
    });
    expect(ok).toBe(false);
    expect(shown(api(), "hl-a").record.position).toEqual({ start: 4, end: 7 });
    expect(shown(api(), "hl-a").resolvedPosition).toEqual({ start: 4, end: 7 });
    expect(onStatusAnnounce).toHaveBeenCalledWith(expect.stringMatching(/couldn't save/i));
  });

  it("a new selection over the live extent is refused as overlap", async () => {
    const { api } = await mount();
    act(() => void api().beginAdjusting("hl-a"));
    act(() => api().setAdjustingPassage({ extent: { start: 4, end: 13 }, skips: [] }));
    const result = await api().createHighlightAt({ blockIndex: 0, start: 8, end: 13 });
    expect(result).toEqual({ ok: false, reason: "overlap" });
  });
});
