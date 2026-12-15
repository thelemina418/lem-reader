// @vitest-environment jsdom
// Issue #204 — opening a chapter measures (and so paginates) exactly once
// unless something actually changes. The scope's immediate measurement on
// mount already used the current settings; the settings effect's first run
// in the same commit must not queue a second, identical pass 400 ms later
// (its new trusted view re-ran pagination and dropped the overflow guard's
// corrections right as the reader started turning).
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalArticle } from "../../../src/content/types";
import type { ReaderSettings } from "../../../src/content/schema";
import type { BlockWindow } from "../../../src/pagination/blockWindow";
import type { MeasurementResult } from "../../../src/measurement/types";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";

const engineMock = vi.hoisted(() => ({
  runs: [] as unknown[],
  trusted: null as ((result: unknown) => void) | null,
}));

vi.mock("../../../src/measurement/engine", () => ({
  MeasurementEngine: class {
    run(constraints: unknown) {
      engineMock.runs.push(constraints);
      return Promise.resolve();
    }
    onTrusted(handler: (result: unknown) => void) {
      engineMock.trusted = handler;
      return () => {
        if (engineMock.trusted === handler) engineMock.trusted = null;
      };
    }
    cancel() {}
  },
}));

let currentSettings: ReaderSettings = DEFAULT_SETTINGS;
vi.mock("../../../src/settings/SettingsContext", () => ({
  useSettings: () => ({ settings: currentSettings }),
}));

const { useMeasurement } = await import("../../../src/measurement/useMeasurement");

const article = { id: "chapter-1", blocks: [] } as unknown as CanonicalArticle;
const scope: BlockWindow = { startBlock: 0, endBlock: 4 };

function measurement(overrides: Partial<MeasurementResult> = {}): MeasurementResult {
  return {
    schemaVersion: 2,
    constraints: {
      font: "serif",
      size: 18,
      measure: 64,
      spacing: "comfortable",
      viewportWidthPx: 600,
      lang: "en",
    },
    blocks: [{ kind: "paragraph", heightPx: 40, lineCount: 2, lineBoxes: [] }],
    computedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("useMeasurement scheduling (#204)", () => {
  let articleEl: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    engineMock.runs = [];
    engineMock.trusted = null;
    currentSettings = DEFAULT_SETTINGS;
    articleEl = document.createElement("article");
    vi.spyOn(articleEl, "getBoundingClientRect").mockReturnValue({
      width: 600,
      height: 4000,
    } as DOMRect);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mount(retryEpoch = 0) {
    const ref = { current: articleEl };
    return renderHook(
      ({ epoch }: { epoch: number }) => useMeasurement(article, ref, scope, undefined, epoch),
      { initialProps: { epoch: retryEpoch } },
    );
  }

  it("measures a newly opened scope once, with no follow-up pass for unchanged settings", () => {
    mount();
    expect(engineMock.runs).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(engineMock.runs).toHaveLength(1);
  });

  it("still re-measures on a real settings change and on an explicit retry", () => {
    const view = mount();
    expect(engineMock.runs).toHaveLength(1);
    currentSettings = { ...DEFAULT_SETTINGS, size: DEFAULT_SETTINGS.size === 18 ? 20 : 18 };
    view.rerender({ epoch: 0 });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(engineMock.runs).toHaveLength(2);
    view.rerender({ epoch: 1 });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(engineMock.runs).toHaveLength(3);
  });

  it("keeps the committed view when a later pass measures exactly the same thing", () => {
    const view = mount();
    const first = measurement();
    act(() => engineMock.trusted!(first));
    expect(view.result.current.trustedView).toBe(first);
    // e.g. a font `loadingdone` or image `load` that changed nothing.
    act(() => engineMock.trusted!(measurement({ computedAt: "2030-01-01T00:00:00.000Z" })));
    expect(view.result.current.trustedView).toBe(first);
    const changed = measurement({
      blocks: [{ kind: "paragraph", heightPx: 60, lineCount: 3, lineBoxes: [] }],
    });
    act(() => engineMock.trusted!(changed));
    expect(view.result.current.trustedView).toBe(changed);
  });
});
