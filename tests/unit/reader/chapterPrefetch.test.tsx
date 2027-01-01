// @vitest-environment jsdom
// Issue #205 — preparing the next chapter ahead: the kept-chapter cache
// (previous / current / next, keyed by text and layout inputs), the
// last-pages trigger, idle scheduling, and the hook that ties them together.
import { act, render as rtlRender, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalArticle, Correction, ReaderSettings } from "../../../src/content/schema";
import type { MeasurementResult } from "../../../src/measurement/types";
import { longProseArticle } from "../../fixtures/longProse";
import {
  PREPARED_CHAPTER_LIMIT,
  PreparedChapters,
  layoutKey,
  nearChapterEnd,
  whenIdle,
} from "../../../src/reader/prefetch/preparedChapters";

const reads = vi.hoisted(() => ({
  articles: new Map<string, unknown>(),
  opened: [] as string[],
}));
vi.mock("../../../src/content/repository", () => ({
  openArticle: async (id: string) => {
    reads.opened.push(id);
    return reads.articles.get(id) ?? null;
  },
}));
vi.mock("../../../src/persistence/correctionsStore", () => ({
  loadCorrections: async () => [],
}));
// The offscreen measurement is a real-browser concern (e2e); here it is a
// marker the test can complete by hand.
const preparing = vi.hoisted(() => ({ current: null as null | ((v: unknown) => void) }));
vi.mock("../../../src/reader/prefetch/ChapterPreparation", () => ({
  ChapterPreparation: (props: { onPrepared: (v: unknown) => void }) => {
    preparing.current = props.onPrepared;
    return null;
  },
}));

const { useChapterPrefetch } = await import("../../../src/reader/prefetch/useChapterPrefetch");

function chapter(id: string, revision = 1): CanonicalArticle {
  return { ...longProseArticle(), id, revision };
}

const NO_CORRECTIONS: readonly Correction[] = [];
const SETTINGS: Pick<ReaderSettings, "font" | "size" | "measure" | "spacing"> = {
  font: "serif",
  size: 18,
  measure: 64,
  spacing: "comfortable",
};
const KEY = layoutKey(SETTINGS, { width: 360, height: 640 });

function view(articleId: string, revision = 1): MeasurementResult {
  return { scope: { articleId, revision } } as unknown as MeasurementResult;
}

describe("layoutKey", () => {
  it("changes with any typography or viewport input", () => {
    const base = layoutKey(SETTINGS, { width: 360, height: 640 });
    expect(layoutKey({ ...SETTINGS, size: 20 }, { width: 360, height: 640 })).not.toBe(base);
    expect(layoutKey({ ...SETTINGS, font: "sans" }, { width: 360, height: 640 })).not.toBe(base);
    expect(layoutKey({ ...SETTINGS, measure: 70 }, { width: 360, height: 640 })).not.toBe(base);
    expect(layoutKey({ ...SETTINGS, spacing: "compact" }, { width: 360, height: 640 })).not.toBe(
      base,
    );
    expect(layoutKey(SETTINGS, { width: 361, height: 640 })).not.toBe(base);
    expect(layoutKey(SETTINGS, { width: 360, height: 700 })).not.toBe(base);
    expect(layoutKey(SETTINGS, { width: 360, height: 640 })).toBe(base);
  });
});

describe("nearChapterEnd", () => {
  it("is true on the last three pages of the chapter's last scope", () => {
    expect(nearChapterEnd(null)).toBe(false);
    expect(nearChapterEnd({ page: 7, total: 10 })).toBe(false);
    expect(nearChapterEnd({ page: 8, total: 10 })).toBe(true);
    expect(nearChapterEnd({ page: 10, total: 10 })).toBe(true);
    expect(nearChapterEnd({ page: 1, total: 2 })).toBe(true);
    expect(nearChapterEnd({ page: 9, total: 10, inLastScope: false })).toBe(false);
    expect(nearChapterEnd({ page: 9, total: 10, inLastScope: true })).toBe(true);
  });
});

describe("PreparedChapters", () => {
  it("keeps at most previous, current and next", () => {
    const cache = new PreparedChapters();
    for (const id of ["a", "b", "c", "d"]) cache.put(chapter(id), NO_CORRECTIONS);
    expect(cache.ids()).toHaveLength(PREPARED_CHAPTER_LIMIT);
    expect(cache.has("a")).toBe(false);
    cache.retain(["b", "c", undefined]);
    expect(cache.ids()).toEqual(["b", "c"]);
  });

  it("serves a prepared view only for the same text and layout inputs", () => {
    const cache = new PreparedChapters();
    const next = chapter("next", 2);
    cache.put(next, NO_CORRECTIONS);
    cache.setLayout("next", { view: view("next", 2), revision: 2, fingerprint: "", key: KEY });
    expect(cache.layoutFor("next", 2, undefined, KEY)).not.toBeNull();
    expect(cache.layoutFor("next", 3, undefined, KEY)).toBeNull(); // new revision
    expect(cache.layoutFor("next", 2, "corrected", KEY)).toBeNull(); // corrections
    expect(cache.layoutFor("next", 2, undefined, `${KEY}!`)).toBeNull(); // layout inputs
    expect(cache.layoutFor("other", 2, undefined, KEY)).toBeNull();
  });

  it("drops measured views on a settings change or resize, keeping the text", () => {
    const cache = new PreparedChapters();
    cache.put(chapter("next"), NO_CORRECTIONS);
    cache.setLayout("next", { view: view("next"), revision: 1, fingerprint: "", key: KEY });
    cache.dropLayouts();
    expect(cache.layoutFor("next", 1, undefined, KEY)).toBeNull();
    expect(cache.get("next")?.original.id).toBe("next");
  });

  it("keeps a view when the same text is stored again; new corrections drop it", () => {
    const cache = new PreparedChapters();
    const next = chapter("next");
    cache.put(next, NO_CORRECTIONS);
    cache.setLayout("next", { view: view("next"), revision: 1, fingerprint: "", key: KEY });
    cache.put(next, NO_CORRECTIONS);
    expect(cache.layoutFor("next", 1, undefined, KEY)).not.toBeNull();
    cache.put(next, [] as readonly Correction[]);
    expect(cache.get("next")?.layout).toBeUndefined();
  });

  it("ignores a view for a chapter it no longer keeps", () => {
    const cache = new PreparedChapters();
    cache.setLayout("gone", { view: view("gone"), revision: 1, fingerprint: "", key: KEY });
    expect(cache.has("gone")).toBe(false);
  });
});

describe("whenIdle", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as { requestIdleCallback?: unknown }).requestIdleCallback;
    delete (window as { cancelIdleCallback?: unknown }).cancelIdleCallback;
  });

  it("uses requestIdleCallback when the browser has it", () => {
    const callbacks: (() => void)[] = [];
    Object.assign(window, {
      requestIdleCallback: (cb: () => void) => callbacks.push(cb),
      cancelIdleCallback: vi.fn(),
    });
    const task = vi.fn();
    whenIdle(task);
    expect(task).not.toHaveBeenCalled();
    callbacks[0]!();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("falls back to a timeout, and can be cancelled", () => {
    vi.useFakeTimers();
    const task = vi.fn();
    whenIdle(task);
    const cancelled = vi.fn();
    whenIdle(cancelled)();
    vi.advanceTimersByTime(100);
    expect(task).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });
});

describe("useChapterPrefetch", () => {
  beforeEach(() => {
    reads.articles.clear();
    reads.opened.length = 0;
    preparing.current = null;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 640 });
  });

  function render(initial: { nearEnd: boolean; settings?: typeof SETTINGS }) {
    const current = chapter("c1");
    reads.articles.set("c2", chapter("c2"));
    return renderHook(
      (props: { nearEnd: boolean; settings?: typeof SETTINGS }) =>
        useChapterPrefetch({
          original: current,
          corrections: NO_CORRECTIONS,
          prevId: "c0",
          nextId: "c2",
          nearEnd: props.nearEnd,
          enabled: true,
          settings: props.settings ?? SETTINGS,
        }),
      { initialProps: initial },
    );
  }

  it("reads nothing until the reader is on the chapter's last pages", async () => {
    const hook = render({ nearEnd: false });
    await new Promise((r) => setTimeout(r, 120));
    expect(reads.opened).toEqual([]);
    expect(hook.result.current.take("c2")).toBeUndefined();
    // The current chapter is kept (it becomes the previous one after a turn).
    expect(hook.result.current.take("c1")?.original.id).toBe("c1");
  });

  it("near the end, reads the next chapter in idle time and prepares its first pages", async () => {
    const hook = render({ nearEnd: true });
    await waitFor(() => expect(hook.result.current.take("c2")?.original.id).toBe("c2"));
    await waitFor(() => expect(hook.result.current.preparation).not.toBeNull());
    // Render the preparation element so the (mocked) component reports in.
    rtlRender(<>{hook.result.current.preparation}</>);
    expect(preparing.current).not.toBeNull();
    act(() => preparing.current!(view("c2")));
    const c2 = hook.result.current.take("c2")!.original;
    expect(hook.result.current.preparedView(c2, undefined)).not.toBeNull();
    expect(hook.result.current.preparation).toBeNull();
    expect(reads.opened).toEqual(["c2"]);
  });

  it("a settings change drops the prepared view", async () => {
    const hook = render({ nearEnd: true });
    await waitFor(() => expect(hook.result.current.preparation).not.toBeNull());
    rtlRender(<>{hook.result.current.preparation}</>);
    act(() => preparing.current!(view("c2")));
    const c2 = hook.result.current.take("c2")!.original;
    expect(hook.result.current.preparedView(c2, undefined)).not.toBeNull();
    hook.rerender({ nearEnd: true, settings: { ...SETTINGS, size: 20 } });
    expect(hook.result.current.preparedView(c2, undefined)).toBeNull();
    // The chapter's text is still kept: opening it needs no read.
    expect(hook.result.current.take("c2")?.original.id).toBe("c2");
  });
});
