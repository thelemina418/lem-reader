// @vitest-environment jsdom
// Issue #205 — the reader's loading card: what it says, when it shows.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import {
  chapterTitleRest,
  loadingLabel,
  OPENING_ARTICLE,
} from "../../../src/reader/loading/loadingLabel";
import {
  LOADING_CARD_DELAY_MS,
  LOADING_CARD_MIN_VISIBLE_MS,
  useLoadingCard,
} from "../../../src/reader/loading/useLoadingCard";

describe("loadingLabel", () => {
  const book = BookSchema.parse({
    id: "b",
    title: "The Tide Ledger",
    authors: [],
    language: "en",
    chapterArticleIds: ["c1", "c2", "c3", "c4"],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: `sha256:${"1".repeat(64)}`,
    tags: [],
    addedAt: "2026-08-20T00:00:00.000Z",
  });
  const chapter = (id: string, title: string) =>
    ({ id, provenance: { title } }) as unknown as CanonicalArticle;
  const library = {
    books: [book],
    chaptersByBook: new Map([
      [
        "b",
        [chapter("c1", "Prologue"), chapter("c4", "The Long Field"), chapter("c3", "Chapter 3")],
      ],
    ]),
  };

  it("names a book chapter by its place in the book and its title", () => {
    expect(loadingLabel("c4", library)).toEqual({
      text: "Opening Chapter 4: The Long Field",
      announcement: "Opening Chapter 4",
    });
    expect(loadingLabel("c1", library).text).toBe("Opening Chapter 1: Prologue");
  });

  it("does not repeat a chapter number the title already carries", () => {
    expect(chapterTitleRest("Chapter 4. The Long Field", 4)).toBe("The Long Field");
    expect(chapterTitleRest("CHAPTER 4 — The Long Field", 4)).toBe("The Long Field");
    expect(chapterTitleRest("Chapter 40. Elsewhere", 4)).toBe("Chapter 40. Elsewhere");
    expect(loadingLabel("c3", library).text).toBe("Opening Chapter 3");
  });

  it("keeps the plain wording for articles, unknown chapters and an unsettled library", () => {
    const plain = { text: OPENING_ARTICLE, announcement: OPENING_ARTICLE };
    expect(OPENING_ARTICLE).toBe("Opening article…");
    expect(loadingLabel("standalone", library)).toEqual(plain);
    expect(loadingLabel("c4", null)).toEqual(plain);
    expect(loadingLabel("c2", library).text).toBe("Opening Chapter 2");
  });
});

describe("useLoadingCard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function render(initialBusy: boolean, context = "first") {
    return renderHook(({ busy, ctx, id }) => useLoadingCard(busy, id, ctx), {
      initialProps: { busy: initialBusy, ctx: context, id: "a" },
    });
  }

  it("never shows for a quick open", () => {
    const hook = render(true);
    act(() => vi.advanceTimersByTime(LOADING_CARD_DELAY_MS - 1));
    hook.rerender({ busy: false, ctx: "first", id: "a" });
    act(() => vi.advanceTimersByTime(2_000));
    expect(hook.result.current).toBeNull();
  });

  it("appears after the delay and stays the minimum time once shown", () => {
    const hook = render(true);
    expect(hook.result.current).toBeNull();
    act(() => vi.advanceTimersByTime(LOADING_CARD_DELAY_MS));
    expect(hook.result.current).toBe("first");
    // The open finishes 50 ms later: the card still keeps its minimum time.
    act(() => vi.advanceTimersByTime(50));
    hook.rerender({ busy: false, ctx: "first", id: "a" });
    act(() => vi.advanceTimersByTime(LOADING_CARD_MIN_VISIBLE_MS - 51));
    expect(hook.result.current).toBe("first");
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current).toBeNull();
  });

  it("hides at once when the open ends after the minimum time", () => {
    const hook = render(true);
    act(() => vi.advanceTimersByTime(LOADING_CARD_DELAY_MS + LOADING_CARD_MIN_VISIBLE_MS + 100));
    hook.rerender({ busy: false, ctx: "first", id: "a" });
    act(() => vi.advanceTimersByTime(0));
    expect(hook.result.current).toBeNull();
  });

  it("holds the context it appeared with, and stays up if the open resumes", () => {
    const hook = render(true, "loading screen");
    act(() => vi.advanceTimersByTime(LOADING_CARD_DELAY_MS));
    hook.rerender({ busy: true, ctx: "surface", id: "a" });
    expect(hook.result.current).toBe("loading screen");
    hook.rerender({ busy: false, ctx: "surface", id: "a" });
    act(() => vi.advanceTimersByTime(100));
    hook.rerender({ busy: true, ctx: "surface", id: "a" });
    act(() => vi.advanceTimersByTime(5_000));
    expect(hook.result.current).toBe("loading screen");
  });

  it("takes a new open's words at once while the previous card is still up", () => {
    const hook = render(true, "chapter 1");
    act(() => vi.advanceTimersByTime(LOADING_CARD_DELAY_MS));
    hook.rerender({ busy: false, ctx: "chapter 1", id: "a" });
    act(() => vi.advanceTimersByTime(100));
    hook.rerender({ busy: true, ctx: "chapter 2", id: "b" });
    expect(hook.result.current).toBe("chapter 2");
  });
});
