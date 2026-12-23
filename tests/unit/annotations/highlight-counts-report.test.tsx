// The provider reports its highlight counts to its parent (issue #3 nightly):
// highlights resolve after the parent's last render, and re-render only the
// provider, so a parent that reads them from apiRef while rendering can keep
// an empty count forever.
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { HighlightOverlayProvider } from "../../../src/reader/annotations/HighlightOverlay";
import { loadHighlights } from "../../../src/persistence/highlightsStore";
import type { CanonicalArticle } from "../../../src/content/types";
import type { Block } from "../../../src/content/schema";

vi.mock("../../../src/persistence/highlightsStore", () => ({
  loadHighlights: vi.fn(),
  saveHighlight: vi.fn(),
  deleteHighlight: vi.fn(),
  setHighlightColor: vi.fn(),
}));
vi.mock("../../../src/persistence/notesStore", () => ({
  loadNote: vi.fn().mockResolvedValue(null),
  saveNote: vi.fn(),
  deleteNote: vi.fn(),
}));

const article: CanonicalArticle = {
  id: "test-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/test",
    title: "Test Article",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks: [{ kind: "paragraph", content: [{ text: "Hello world.", marks: [] }] } as Block],
  footnotes: [],
};

function record(id: string, exact: string, start: number) {
  return {
    id,
    articleId: article.id,
    revision: 1,
    quote: { exact, prefix: "", suffix: "" },
    position: { start, end: start + exact.length },
  };
}

afterEach(cleanup);

it("reports highlights that finish loading after the parent's last render", async () => {
  let finishLoading!: (result: Awaited<ReturnType<typeof loadHighlights>>) => void;
  vi.mocked(loadHighlights).mockReturnValue(
    new Promise((resolve) => {
      finishLoading = resolve;
    }),
  );
  const onHighlightCounts = vi.fn();
  render(
    <HighlightOverlayProvider article={article} onHighlightCounts={onHighlightCounts}>
      {null}
    </HighlightOverlayProvider>,
  );
  expect(onHighlightCounts).toHaveBeenLastCalledWith(0, 0);

  await act(async () => {
    finishLoading({
      ok: true,
      highlights: [record("found", "Hello", 0), record("lost", "nowhere in this article", 3)],
    } as unknown as Awaited<ReturnType<typeof loadHighlights>>);
  });
  expect(onHighlightCounts).toHaveBeenLastCalledWith(2, 1);
});
