// tests/unit/readaloud/useReadAloud-retry.test.tsx
// Issue #279 — Retry resumes at the first unheard chunk even when the page's
// own position moved after the failure. The bug: the failure bar resized the
// page, the reflow reported the page's start, and a Retry pressed after that
// reflow restarted the article.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArticleSchema } from "../../../src/content/schema";
import type { SpeakRequest, UtteranceEvents } from "../../../src/readaloud/types";
import { useReadAloud } from "../../../src/reader/useReadAloud";

const { spoken } = vi.hoisted(() => ({
  spoken: [] as { request: SpeakRequest; events: UtteranceEvents }[],
}));

vi.mock("../../../src/readaloud/webSpeech", () => ({
  speechSynthesisAvailable: () => true,
  speechSynthesisUnavailableMessage: () => null,
  storedVoiceAvailable: () => true,
  createWebSpeechAdapter: () => ({
    speak: (request: SpeakRequest, events: UtteranceEvents) => {
      spoken.push({ request, events });
    },
    cancel: () => {},
    pause: () => {},
    resume: () => {},
  }),
}));

vi.mock("../../../src/settings/SettingsContext", () => ({
  useSettings: () => ({ settings: { voice: null, rate: 1 } }),
}));

function makeArticle(first: string) {
  return ArticleSchema.parse({
    id: "retry-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/retry",
      title: "Retry",
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: "sha256:test",
    },
    blocks: [
      { kind: "paragraph", content: [{ text: first }] },
      { kind: "paragraph", content: [{ text: "Second passage." }] },
      { kind: "paragraph", content: [{ text: "Third passage." }] },
    ],
    footnotes: [],
  });
}

const last = () => spoken.at(-1)!;
const audible = () => spoken.filter((u) => u.request.volume === 1).map((u) => u.request.text);

/** The hook over a host whose position is one mutable anchor, like the route. */
function setup() {
  const host = { anchor: 0 };
  const view = renderHook(
    ({ article }) =>
      useReadAloud(article, {
        getStartOffset: () => host.anchor,
        onListenProgress: (offset) => {
          host.anchor = offset;
        },
        onListenFinished: () => undefined,
      }),
    { initialProps: { article: makeArticle("First passage.") } },
  );
  return { host, ...view };
}

/** Play or Retry, then resolve the silent probe so a chunk is queued. */
function press(result: { current: ReturnType<typeof useReadAloud> }) {
  act(() => result.current.play());
  act(() => last().events.onboundary?.({ name: "word", charIndex: 0 }));
}

function hearFirstThenFail(result: { current: ReturnType<typeof useReadAloud> }) {
  press(result);
  act(() => last().events.onend?.());
  act(() => last().events.onerror?.("synthesis-failed"));
  expect(result.current.state).toBe("failed");
  expect(audible()).toEqual(["First passage.", "Second passage."]);
}

beforeEach(() => {
  vi.useFakeTimers();
  spoken.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Retry after a playback failure (issue #279)", () => {
  it.each([
    ["back to the page's start", 0],
    ["ahead to a later passage", 35],
  ])("speaks the first unheard chunk when the page's position moved %s", (_name, moved) => {
    const { host, result } = setup();
    hearFirstThenFail(result);
    host.anchor = moved;
    press(result);
    expect(audible().at(-1)).toBe("Second passage.");
  });

  it("keeps the place through a Retry that fails before it speaks", () => {
    const { host, result } = setup();
    hearFirstThenFail(result);
    host.anchor = 0;
    press(result);
    act(() => last().events.onerror?.("synthesis-failed"));
    host.anchor = 0;
    press(result);
    expect(audible().at(-1)).toBe("Second passage.");
  });

  it("Stop then Play starts at the page's position, not the failed place", () => {
    const { host, result } = setup();
    hearFirstThenFail(result);
    act(() => result.current.stop());
    host.anchor = 0;
    press(result);
    expect(audible().at(-1)).toBe("First passage.");
  });

  it("uses the page's position when the text was replaced after the failure", () => {
    const { host, result, rerender } = setup();
    hearFirstThenFail(result);
    rerender({ article: makeArticle("A longer corrected first passage.") });
    host.anchor = 0;
    press(result);
    expect(audible().at(-1)).toBe("A longer corrected first passage.");
  });
});
