// @vitest-environment jsdom
// Issue #204 — a landed position save must not reload the whole library.
// Both snapshot hooks (the eager one ArticleView/LibraryView read and the
// shell's deferred twin) patch their location folds in place from the
// position channel; a save landing while a load is in flight is re-applied
// to that load's result so the earlier read cannot roll it back.
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationRecord } from "../../../src/content/schema";
import type { LibrarySnapshot } from "../../../src/ingestion/library/librarySnapshot";

const loads = vi.hoisted(() => ({
  calls: 0,
  next: null as null | (() => Promise<LibrarySnapshot>),
}));

vi.mock("../../../src/ingestion/library/librarySnapshot", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/ingestion/library/librarySnapshot")>();
  return {
    ...actual,
    loadLibrarySnapshot: () => {
      loads.calls += 1;
      return loads.next ? loads.next() : Promise.resolve(actual.EMPTY_LIBRARY_SNAPSHOT);
    },
  };
});

vi.mock("../../../src/measurement/fontGate", () => ({
  whenFontsReady: () => Promise.resolve(),
}));

const { EMPTY_LIBRARY_SNAPSHOT } = await import("../../../src/ingestion/library/librarySnapshot");
const { publishLocationSaved } = await import("../../../src/ingestion/library/librarySnapshotBus");
const { useLibrarySnapshot } = await import("../../../src/ingestion/library/useLibrarySnapshot");
const { useDeferredLibrarySnapshot } =
  await import("../../../src/ingestion/library/useDeferredLibrarySnapshot");

function location(articleId: string, graphemeOffset: number, savedAt: string): LocationRecord {
  return { schemaVersion: 1, articleId, revision: 1, graphemeOffset, savedAt };
}

const OLD = location("chapter-a", 3, "2026-09-10T00:00:00.000Z");
const BASE: LibrarySnapshot = {
  ...EMPTY_LIBRARY_SNAPSHOT,
  locations: [OLD],
  latestLocationByArticleId: new Map([[OLD.articleId, OLD]]),
};

type HookResult = { status: string; snapshot: LibrarySnapshot | null };
const hooks: Array<[string, () => HookResult]> = [
  ["useLibrarySnapshot", () => useLibrarySnapshot()],
  ["useDeferredLibrarySnapshot", () => useDeferredLibrarySnapshot()],
];

describe.each(hooks)("%s — position saves patch in place (#204)", (_name, useHook) => {
  beforeEach(() => {
    loads.calls = 0;
    loads.next = () => Promise.resolve(BASE);
  });
  afterEach(() => {
    loads.next = null;
  });

  it("applies a saved position without reloading the library", async () => {
    const { result } = renderHook(useHook);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(loads.calls).toBe(1);
    const articles = result.current.snapshot!.articles;

    const saved = location("chapter-a", 40, "2026-09-11T00:00:00.000Z");
    act(() => publishLocationSaved(saved));

    expect(loads.calls).toBe(1);
    expect(result.current.snapshot!.latestLocationByArticleId.get("chapter-a")).toEqual(saved);
    expect(result.current.snapshot!.locations).toEqual([saved]);
    expect(result.current.snapshot!.articles).toBe(articles);
  });

  it("re-applies a save that lands while the first load is in flight", async () => {
    let resolveLoad!: (snapshot: LibrarySnapshot) => void;
    loads.next = () => new Promise((resolve) => (resolveLoad = resolve));
    const { result } = renderHook(useHook);
    await waitFor(() => expect(loads.calls).toBe(1));

    const saved = location("chapter-a", 40, "2026-09-11T00:00:00.000Z");
    act(() => publishLocationSaved(saved));
    // The load read the store before the write: it returns the old row.
    await act(async () => resolveLoad(BASE));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.snapshot!.latestLocationByArticleId.get("chapter-a")).toEqual(saved);
    expect(loads.calls).toBe(1);
  });
});

// The session snapshot: a surface mounting later in the session (back to the
// Library from the reader, on to the Notebook) starts from the last settled
// snapshot and re-reads behind it; position saves landing while no surface
// is mounted still reach it.
describe("useLibrarySnapshot — the session snapshot", () => {
  beforeEach(() => {
    loads.calls = 0;
    loads.next = () => Promise.resolve(BASE);
  });
  afterEach(() => {
    loads.next = null;
  });

  it("a later mount starts ready with the last settled snapshot, then re-reads", async () => {
    const first = renderHook(() => useLibrarySnapshot());
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    first.unmount();

    const saved = location("chapter-a", 40, "2026-09-11T00:00:00.000Z");
    act(() => publishLocationSaved(saved)); // no surface mounted

    const fresh = { ...BASE, locations: [saved] };
    let settle: (s: LibrarySnapshot) => void = () => {};
    loads.next = () => new Promise((resolve) => (settle = resolve));
    const { result } = renderHook(() => useLibrarySnapshot());
    expect(result.current.status).toBe("ready");
    expect(result.current.snapshot.latestLocationByArticleId.get("chapter-a")).toEqual(saved);
    expect(loads.calls).toBe(2); // the re-read behind it

    await act(async () => settle(fresh));
    expect(result.current.snapshot).toBe(fresh);
  });

  it("the first mount of a session starts loading", () => {
    const { result } = renderHook(() => useLibrarySnapshot());
    expect(result.current.status).toBe("loading");
  });
});
