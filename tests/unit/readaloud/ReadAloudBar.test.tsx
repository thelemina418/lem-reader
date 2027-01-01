// tests/unit/readaloud/ReadAloudBar.test.tsx
// Issue #40 — RTL component suite for the read-aloud transport bar
// (MarkReadAndClose.test.tsx house style — semantic component glue ONLY;
// layout truth stays in Playwright). The acceptance contract pinned here:
//   1. Real buttons; the primary button's accessible NAME carries the state
//      as visible text ("Read aloud" stopped / "Pause" playing / "Play"
//      paused — never color).
//   2. Issue #90 — the idle collapse: stopped, the bar is the ONE quiet
//      entry ("Read aloud") — no Stop, no follow text, no rate — even with
//      the hook's floor follow level supplied; mid-session the follow level
//      shows as plain TEXT, the floor ("Shows progress only") until the
//      session's probe resolves. The configured rate shows beside it while
//      a session exists (issue #43, O1, session-gated by #90).
//   3. Exactly ONE polite role="status" region owns the transport
//      announcements.
//   4. Clicks route: primary → onPrimary in every state; Stop always routes
//      onStop. (Speech-unavailable refusal is hook behavior: the entry/Play
//      button always stays enabled here — the press never dead-ends.)
//   5. Issue #43 (O3): the skip controls render only while a session exists
//      and route their clicks without touching the transport.
//   6. Issue #167 — the failed state: the bar STAYS OPEN with the visible
//      calm explanation, the primary reads "Retry", Stop + voice + speed
//      stay reachable, and every playback-only control (seek, skips,
//      passage steps, jump, follow text) retires — no dead controls.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
// The label maps are asserted LIVE from the component's own tables — one
// rename site (the labels never drift out of sync with the bar).
import {
  ReadAloudBar,
  FOLLOW_LABELS,
  READALOUD_HEIGHT_VAR,
  SEEK_LABEL,
  seekValueText,
} from "../../../src/reader/ReadAloudBar";
import { ReadAloudVoicePopover } from "../../../src/reader/ReadAloudVoicePopover";
import type { FollowLevel, TransportState } from "../../../src/readaloud/types";

afterEach(cleanup);

type BarProps = Partial<Parameters<typeof ReadAloudBar>[0]>;

/** jsdom 30 applies the UA popover rule ([popover] → display:none when
 *  closed) but implements no open lifecycle. Lift the panel with an inline
 *  display override — the row-tags.test.tsx discipline (inline beats UA in
 *  the cascade; test-only; the real open/close/anchor lifecycle is the e2e
 *  suite's job). */
function liftPanel() {
  const panel = document.querySelector(".readaloud-voice-popover") as HTMLElement | null;
  if (panel) panel.style.display = "block";
}

/** Render the bar with the hook's honest defaults (floor follow level,
 * no announcement) and return the props (spies) + the container. */
function renderBar(state: TransportState, overrides: BarProps = {}) {
  const props = {
    state,
    followLevel: "progress-only" as FollowLevel,
    announcement: null,
    rate: 1,
    onPrimary: vi.fn(),
    onStop: vi.fn(),
    ...overrides,
  };
  const { container, rerender } = render(<ReadAloudBar {...props} />);
  return { ...props, container, rerender };
}

describe("ReadAloudBar — transport buttons", () => {
  it("stopped (idle): no bar at all — the entry is the band's Read aloud tool", () => {
    // The hook supplies the floor ("progress-only") even when stopped — the
    // idle state must still show nothing (issue #90's regression case). The
    // reader-band critique moved the entry into the header band, so a
    // stopped reader has no transport on the page.
    const { container } = renderBar("stopped", { followLevel: "progress-only" });
    expect(container.querySelector(".readaloud-bar")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.textContent).not.toContain(FOLLOW_LABELS["progress-only"]);
    // The ONE polite region stays mounted while idle: a refusal from the
    // band entry is still announced.
    expect(screen.getByRole("status")).not.toBeNull();
  });

  it("the pill mounts with the session, wearing its raised anatomy", () => {
    const active = renderBar("playing");
    expect(active.container.querySelector(".readaloud-bar--expanded")).not.toBeNull();
    expect(active.container.querySelector(".readaloud-cluster")).not.toBeNull();
  });

  it("a session ending with focus inside the bar hands focus back (onSessionEndFocus)", () => {
    const onSessionEndFocus = vi.fn();
    const h = renderBar("playing", { onSessionEndFocus });
    screen.getByRole("button", { name: "Stop" }).focus();
    h.rerender(<ReadAloudBar {...h} state="stopped" onSessionEndFocus={onSessionEndFocus} />);
    expect(onSessionEndFocus).toHaveBeenCalledTimes(1);
  });

  it("a session ending with focus elsewhere leaves focus alone", () => {
    const onSessionEndFocus = vi.fn();
    const h = renderBar("playing", { onSessionEndFocus });
    h.rerender(<ReadAloudBar {...h} state="stopped" onSessionEndFocus={onSessionEndFocus} />);
    expect(onSessionEndFocus).not.toHaveBeenCalled();
  });

  it("playing: the primary button's name flips to 'Pause' (state, not color)", () => {
    renderBar("playing");
    expect(screen.getByRole("button", { name: "Pause" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
  });

  it("paused: the primary button reads 'Play' again (resume affordance)", () => {
    renderBar("paused");
    expect(screen.getByRole("button", { name: "Play" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
  });

  it("clicks route: primary in every session state; Stop → onStop while a session exists", () => {
    const paused = renderBar("paused");
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(paused.onPrimary).toHaveBeenCalledTimes(1);
    expect(paused.onStop).not.toHaveBeenCalled();
    cleanup();

    const playing = renderBar("playing");
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(playing.onPrimary).toHaveBeenCalledTimes(1);
    expect(playing.onStop).not.toHaveBeenCalled();
    cleanup();

    const active = renderBar("playing");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(active.onStop).toHaveBeenCalledTimes(1);
  });
});

describe("ReadAloudBar — pending book continuation (issue #239)", () => {
  it("keeps Pause/Stop reachable between engines without dead playback controls", () => {
    const h = renderBar("stopped", {
      continuationPending: true,
      onRateChange: vi.fn(),
      onVoiceChange: vi.fn(),
      progress: 100,
      totalGraphemes: 100,
      onSeek: vi.fn(),
      onJumpToSpoken: vi.fn(),
      onSkipSentenceBack: vi.fn(),
      onSkipSentenceForward: vi.fn(),
      onSkipParagraphForward: vi.fn(),
      onSkipPassageBack: vi.fn(),
      onSkipPassageForward: vi.fn(),
    });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(h.onPrimary).toHaveBeenCalledTimes(1);
    expect(h.onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Voice" })).not.toBeNull();
    expect(screen.getByRole("combobox", { name: "Read-aloud speed" })).not.toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByRole("button", { name: /Skip|passage|spoken position/i })).toBeNull();
    expect(h.container.querySelector(".readaloud-follow")).toBeNull();

    h.rerender(<ReadAloudBar {...h} continuationPending={false} />);
    expect(h.container.querySelector(".readaloud-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
});

describe("ReadAloudBar — the failed state (issue #167)", () => {
  /** Every optional handler wired: the failed state must RETIRE the
   * playback controls even when their wiring exists. */
  function renderFailed(overrides: BarProps = {}) {
    return renderBar("failed", {
      failure: "Speech didn't start. Try a different voice, then press Retry.",
      rate: 1,
      onRateChange: vi.fn(),
      onVoiceChange: vi.fn(),
      progress: 12,
      totalGraphemes: 100,
      onSeek: vi.fn(),
      onJumpToSpoken: vi.fn(),
      onSkipSentenceBack: vi.fn(),
      onSkipSentenceForward: vi.fn(),
      onSkipParagraphForward: vi.fn(),
      onSkipPassageBack: vi.fn(),
      onSkipPassageForward: vi.fn(),
      ...overrides,
    });
  }

  it("the bar stays open: the cluster stays expanded and the primary reads 'Retry'", () => {
    const h = renderFailed();
    expect(h.container.querySelector(".readaloud-bar--expanded")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Read aloud" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("Retry routes through onPrimary (the hook's play — the preserved-position resume)", () => {
    const h = renderFailed();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(h.onPrimary).toHaveBeenCalledTimes(1);
  });

  it("the calm explanation is VISIBLE text on the bar (and the region announces it)", () => {
    // The hook sets BOTH: failure (the visible line) and announcement (the
    // ONE polite region) to the same copy — the bar renders each in its place.
    const { container } = renderFailed({
      announcement: "Speech didn't start. Try a different voice, then press Retry.",
    });
    const line = container.querySelector(".readaloud-failure");
    expect(line).not.toBeNull();
    expect(line?.textContent).toBe("Speech didn't start. Try a different voice, then press Retry.");
    expect(screen.getByRole("status").textContent).toBe(
      "Speech didn't start. Try a different voice, then press Retry.",
    );
  });

  it("Stop + voice + speed stay reachable while failed (voice selection is the remedy)", () => {
    const h = renderFailed();
    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Voice" })).not.toBeNull();
    expect(screen.getByRole("combobox", { name: "Read-aloud speed" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(h.onStop).toHaveBeenCalledTimes(1);
  });

  it("the playback-only controls retire — no dead slider, skips, passage steps, jump, or follow text", () => {
    const { container } = renderFailed();
    expect(container.querySelector(".readaloud-seek")).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip sentence backward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip sentence forward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip paragraph forward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous passage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next passage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Jump to spoken position" })).toBeNull();
    expect(container.textContent).not.toContain(FOLLOW_LABELS["progress-only"]);
  });

  it("no failure line renders while playing (the copy belongs to the failed state alone)", () => {
    const { container } = renderBar("playing", {
      failure: "Speech didn't start. Try a different voice, then press Retry.",
    });
    expect(container.querySelector(".readaloud-failure")).toBeNull();
  });
});

describe("ReadAloudBar — follow level + the ONE polite region", () => {
  it("follow level renders as plain text mid-session (the floor until the probe), never idle", () => {
    const idle = renderBar("stopped", { followLevel: "progress-only" });
    expect(idle.container.textContent).not.toContain("Highlights");
    expect(idle.container.textContent).not.toContain(FOLLOW_LABELS["progress-only"]);
    cleanup();

    // Mid-session before the probe resolves, the hook holds the FLOOR — it
    // shows as text (never stale, issue #43 O1).
    const floor = renderBar("playing");
    expect(floor.container.textContent).toContain(FOLLOW_LABELS["progress-only"]);
    cleanup();

    const probed = renderBar("playing", {
      followLevel: "word",
      announcement: "Reading aloud.",
    });
    expect(probed.container.textContent).toContain(FOLLOW_LABELS.word);
  });

  it.each(Object.entries(FOLLOW_LABELS) as [FollowLevel, string][])(
    "label table maps %s → '%s'",
    (level, label) => {
      renderBar("playing", { followLevel: level });
      expect(screen.getByText(label)).not.toBeNull();
      cleanup();
    },
  );

  it("exactly ONE role=status region carries the announcement", () => {
    const { container } = renderBar("playing", {
      followLevel: "sentence",
      announcement: "Reading aloud.",
    });
    const regions = container.querySelectorAll('[role="status"]');
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute("aria-live")).toBe("polite");
    expect(regions[0]!.textContent).toBe("Reading aloud.");
  });
});

describe("ReadAloudBar — jump to spoken position (issue #42)", () => {
  it("renders only while a session exists AND a jump handler is provided", () => {
    renderBar("stopped", { onJumpToSpoken: vi.fn() });
    expect(screen.queryByRole("button", { name: "Jump to spoken position" })).toBeNull();
    cleanup();

    renderBar("playing");
    expect(screen.queryByRole("button", { name: "Jump to spoken position" })).toBeNull();
    cleanup();

    renderBar("playing", { onJumpToSpoken: vi.fn() });
    expect(screen.getByRole("button", { name: "Jump to spoken position" })).not.toBeNull();
    cleanup();

    renderBar("paused", { onJumpToSpoken: vi.fn() });
    expect(screen.getByRole("button", { name: "Jump to spoken position" })).not.toBeNull();
  });

  it("clicks route to onJumpToSpoken without touching the transport", () => {
    const props = renderBar("playing", { onJumpToSpoken: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Jump to spoken position" }));
    expect(props.onJumpToSpoken).toHaveBeenCalledTimes(1);
    expect(props.onPrimary).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
  });

  it("the jump notice rides the SAME single status region, fresh over the transport copy", () => {
    const { container } = renderBar("playing", {
      followLevel: "word",
      announcement: "Reading aloud.",
      notice: "Jumped to spoken position.",
      onJumpToSpoken: () => {},
    });
    const regions = container.querySelectorAll('[role="status"]');
    expect(regions).toHaveLength(1);
    // The notice is the feedback for the reader's LAST action — it takes
    // precedence while fresh (the route clears it when the transport next
    // announces).
    expect(regions[0]!.textContent).toBe("Jumped to spoken position.");
    cleanup();

    const noNotice = renderBar("playing", {
      followLevel: "word",
      announcement: "Read aloud paused.",
      onJumpToSpoken: () => {},
    });
    const region = noNotice.container.querySelector('[role="status"]');
    expect(region!.textContent).toBe("Read aloud paused.");
  });
});

describe("ReadAloudBar — speed select (issue #165; session-gated by #90)", () => {
  it("the speed is an editable select while a session exists, hidden when idle", () => {
    renderBar("stopped", { rate: 1.5, followLevel: "progress-only" });
    expect(screen.queryByRole("combobox", { name: "Read-aloud speed" })).toBeNull();
    cleanup();

    renderBar("playing", {
      rate: 0.75,
      followLevel: "word",
      onRateChange: vi.fn(),
    });
    const speed = screen.getByRole("combobox", { name: "Read-aloud speed" });
    expect((speed as HTMLSelectElement).value).toBe("0.75");
    // The ladder is the RATE_STEPS steps, each labelled with its "×" value.
    const labels = Array.from(speed.querySelectorAll("option")).map((o) => o.textContent ?? "");
    expect(labels).toContain("0.5×");
    expect(labels).toContain("1×");
    expect(labels).toContain("3×");
  });

  it("renders without the select when no rate handler is provided (the older pure-text bar)", () => {
    renderBar("playing", { rate: 1 });
    expect(screen.queryByRole("combobox", { name: "Read-aloud speed" })).toBeNull();
  });

  it("a change routes the picked number to onRateChange without touching the transport", () => {
    const props = renderBar("playing", { rate: 1, onRateChange: vi.fn() });
    fireEvent.change(screen.getByRole("combobox", { name: "Read-aloud speed" }), {
      target: { value: "1.5" },
    });
    expect(props.onRateChange).toHaveBeenCalledTimes(1);
    expect(props.onRateChange).toHaveBeenCalledWith(1.5);
    expect(props.onPrimary).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
  });

  it("a stored rate off the ladder is appended so the select never shows a valueless state", () => {
    renderBar("playing", { rate: 1.1, onRateChange: vi.fn() });
    const speed = screen.getByRole("combobox", { name: "Read-aloud speed" });
    const labels = Array.from(speed.querySelectorAll("option")).map((o) => o.textContent ?? "");
    expect((speed as HTMLSelectElement).value).toBe("1.1");
    expect(labels).toContain("1.1×");
  });
});

describe("ReadAloudBar — the Voice popover (issue #165)", () => {
  function stubSpeech(voices: Array<Record<string, unknown>>): void {
    Object.defineProperty(window, "speechSynthesis", {
      value: { getVoices: () => voices },
      configurable: true,
      writable: true,
    });
  }

  // jsdom has no popover lifecycle (the row-tags.test.tsx discipline): the
  // sync open/close effect only needs the calls not to throw. The REAL
  // open/close/anchor geometry is the e2e suite's job.
  beforeEach(() => {
    HTMLDivElement.prototype.showPopover = vi.fn();
    HTMLDivElement.prototype.hidePopover = vi.fn();
  });

  it("the Voice button renders only while a session exists AND a voice handler is provided", () => {
    renderBar("stopped", { onVoiceChange: vi.fn() });
    expect(screen.queryByRole("button", { name: "Voice" })).toBeNull();
    cleanup();

    renderBar("playing");
    expect(screen.queryByRole("button", { name: "Voice" })).toBeNull();
    cleanup();

    const props = renderBar("playing", { onVoiceChange: vi.fn() });
    const voice = screen.getByRole("button", { name: "Voice" });
    expect(voice.getAttribute("aria-haspopup")).toBe("dialog");
    expect(voice.getAttribute("aria-expanded")).toBe("false");
    // Opening flips the expansion state (the panel content itself is the
    // popover component's own suite below).
    fireEvent.click(voice);
    expect(props.rerender).toBeDefined();
    expect(screen.getByRole("button", { name: "Voice" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("opening the popover shows the probed FILTERED local-voice list (system default first)", async () => {
    stubSpeech([
      { voiceURI: "cloud", name: "Cloud Voice", lang: "en", localService: false },
      { voiceURI: "zora", name: "Zora", lang: "fr", localService: true },
    ]);
    render(
      <ReadAloudVoicePopover
        open
        voice={undefined}
        onVoiceChange={vi.fn()}
        onClose={vi.fn()}
        triggerRef={{ current: null }}
      />,
    );
    liftPanel();
    const select = (await screen.findByRole("combobox", {
      name: "Read-aloud voice",
    })) as HTMLSelectElement;
    await screen.findByRole("option", { name: "Zora (fr)" });
    const labels = Array.from(select.querySelectorAll("option")).map((o) => o.textContent ?? "");
    expect(labels).toContain("System default voice");
    expect(labels).toContain("Zora (fr)");
    expect(labels).not.toContain("Cloud Voice (en)");
  });

  it("a stored voice the filter hid is appended so the select always shows the live truth", async () => {
    stubSpeech([
      { voiceURI: "zora", name: "Zora", lang: "fr", localService: true },
      { voiceURI: "gone", name: "Uninstalled", lang: "en", localService: false },
    ]);
    render(
      <ReadAloudVoicePopover
        open
        voice="gone"
        onVoiceChange={vi.fn()}
        onClose={vi.fn()}
        triggerRef={{ current: null }}
      />,
    );
    liftPanel();
    // The filtered list drops the remote voice; the stored-but-hidden voice
    // is appended under its real name (the unfiltered probe labels it).
    await screen.findByRole("option", { name: "Uninstalled" });
    const select = screen.getByRole("combobox", { name: "Read-aloud voice" }) as HTMLSelectElement;
    expect(select.value).toBe("gone");
  });

  it("labels an unavailable saved voice with the effective system fallback", async () => {
    stubSpeech([{ voiceURI: "zora", name: "Zora", lang: "fr", localService: true }]);
    render(
      <ReadAloudVoicePopover
        open
        voice="gone"
        onVoiceChange={vi.fn()}
        onClose={vi.fn()}
        triggerRef={{ current: null }}
      />,
    );
    liftPanel();
    const option = await screen.findByRole("option", {
      name: "gone (unavailable — using system default)",
    });
    expect((option as HTMLOptionElement).selected).toBe(true);
  });

  it("a voice pick routes '' and URIs through onVoiceChange without touching the transport", async () => {
    stubSpeech([{ voiceURI: "zora", name: "Zora", lang: "fr", localService: true }]);
    const onVoiceChange = vi.fn();
    render(
      <ReadAloudVoicePopover
        open
        voice="zora"
        onVoiceChange={onVoiceChange}
        onClose={vi.fn()}
        triggerRef={{ current: null }}
      />,
    );
    liftPanel();
    const select = (await screen.findByRole("combobox", {
      name: "Read-aloud voice",
    })) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "" } });
    expect(onVoiceChange).toHaveBeenCalledWith("");
    fireEvent.change(select, { target: { value: "zora" } });
    expect(onVoiceChange).toHaveBeenCalledWith("zora");
  });

  it("Done routes through onClose exactly once and restores focus to the invoker ref", async () => {
    stubSpeech([{ voiceURI: "zora", name: "Zora", lang: "fr", localService: true }]);
    const onClose = vi.fn();
    // The invoker ref is the bar's Voice button (WebKit never focuses
    // buttons on click, so the popover cannot rely on activeElement).
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    const focusSpy = vi.spyOn(trigger, "focus");
    const triggerRef = { current: trigger as HTMLElement };
    render(
      <ReadAloudVoicePopover
        open
        voice={undefined}
        onVoiceChange={vi.fn()}
        onClose={onClose}
        triggerRef={triggerRef}
      />,
    );
    liftPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    trigger.remove();
  });
});

describe("ReadAloudBar — skip controls (issue #43, O3)", () => {
  const skipHandlers = {
    onSkipSentenceBack: vi.fn(),
    onSkipSentenceForward: vi.fn(),
    onSkipParagraphForward: vi.fn(),
  };

  it("renders the three skip buttons only while a session exists AND handlers are provided", () => {
    renderBar("stopped", { ...skipHandlers });
    expect(screen.queryByRole("button", { name: "Skip sentence backward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip sentence forward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip paragraph forward" })).toBeNull();
    cleanup();

    for (const state of ["playing", "paused"] as const) {
      renderBar(state, { ...skipHandlers });
      expect(screen.getByRole("button", { name: "Skip sentence backward" })).not.toBeNull();
      expect(screen.getByRole("button", { name: "Skip sentence forward" })).not.toBeNull();
      expect(screen.getByRole("button", { name: "Skip paragraph forward" })).not.toBeNull();
      cleanup();
    }

    renderBar("playing"); // no handlers — the bar renders without skips
    expect(screen.queryByRole("button", { name: "Skip sentence backward" })).toBeNull();
  });

  it("clicks route to the skip handlers without touching the transport", () => {
    const props = renderBar("playing", { ...skipHandlers });
    fireEvent.click(screen.getByRole("button", { name: "Skip sentence backward" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip sentence forward" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip paragraph forward" }));
    expect(skipHandlers.onSkipSentenceBack).toHaveBeenCalledTimes(1);
    expect(skipHandlers.onSkipSentenceForward).toHaveBeenCalledTimes(1);
    expect(skipHandlers.onSkipParagraphForward).toHaveBeenCalledTimes(1);
    expect(props.onPrimary).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
  });
});

describe("ReadAloudBar — the seek slider (issue #166)", () => {
  // Fresh spies per call — the slider's commit tests count calls, so the
  // shared-object pattern would leak counts across tests.
  function seekProps() {
    return { progress: 420, totalGraphemes: 1000, onSeek: vi.fn() };
  }

  it("renders only while a session exists AND seek wiring is provided", () => {
    renderBar("stopped", { ...seekProps() });
    expect(screen.queryByRole("slider", { name: SEEK_LABEL })).toBeNull();
    cleanup();

    renderBar("playing"); // no wiring — no slider (the pre-#166 bar shape)
    expect(screen.queryByRole("slider", { name: SEEK_LABEL })).toBeNull();
    cleanup();

    for (const state of ["playing", "paused"] as const) {
      renderBar(state, { ...seekProps() });
      expect(screen.getByRole("slider", { name: SEEK_LABEL })).not.toBeNull();
      cleanup();
    }
  });

  it("carries the article-position feedback: aria-valuetext, percent value, 0–100 range", () => {
    renderBar("playing", { ...seekProps() });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    expect(slider.getAttribute("aria-valuetext")).toBe(seekValueText(42));
    expect(slider.value).toBe("42");
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("100");
    // No duration anywhere: the value feedback is article-percent currency.
    expect(slider.getAttribute("aria-valuetext")).not.toMatch(/second|minute|duration|time/i);
  });

  it("a keyboard change commits the picked percent per change (no pointer down)", () => {
    const props = renderBar("playing", { ...seekProps() });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "80" } });
    expect(props.onSeek).toHaveBeenCalledTimes(1);
    expect(props.onSeek).toHaveBeenCalledWith(80);
    expect(props.onPrimary).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
  });

  it("keyboard picks survive snapped progress until blur", () => {
    const props = renderBar("paused", { ...seekProps(), progress: 0 });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    slider.focus();
    for (let percent = 1; percent <= 5; percent++) {
      fireEvent.change(slider, { target: { value: String(percent) } });
      // Speech remains in the same passage despite the increasing pick.
      props.rerender(<ReadAloudBar {...props} progress={0} />);
      expect(slider.value).toBe(String(percent));
      expect(props.onSeek).toHaveBeenLastCalledWith(percent);
    }
    expect(slider.getAttribute("aria-valuetext")).toBe("5% through the article");
    fireEvent.blur(slider);
    expect(slider.value).toBe("0");
  });

  it("a pointer drag shows the picked value and commits ONCE on release (no fighting the finger)", () => {
    const props = renderBar("playing", { ...seekProps() });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    fireEvent.pointerDown(slider, { pointerId: 1 });
    // Moves while down only update the shown value — no per-move commits.
    fireEvent.change(slider, { target: { value: "10" } });
    fireEvent.change(slider, { target: { value: "55" } });
    expect(props.onSeek).not.toHaveBeenCalled();
    expect((screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement).value).toBe("55");
    // The release commits once, at the last picked value.
    fireEvent.pointerUp(slider);
    expect(props.onSeek).toHaveBeenCalledTimes(1);
    expect(props.onSeek).toHaveBeenCalledWith(55);
    // Playback-driven progress arrives again → the slider follows it.
    props.rerender(<ReadAloudBar {...props} progress={300} />);
    expect((screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement).value).toBe("30");
  });

  it("a lingering scrub commits on blur (the release that never fired)", () => {
    const props = renderBar("playing", { ...seekProps() });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "66" } });
    fireEvent.blur(slider);
    expect(props.onSeek).toHaveBeenCalledWith(66);
  });

  it("a release that lands back on the live percent is a no-op (no self-seek)", () => {
    const props = renderBar("playing", { ...seekProps() });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    // A thumb click without a move: down → up at the live percent (42).
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.pointerUp(slider);
    expect(props.onSeek).not.toHaveBeenCalled();
    // A drag that returns home commits nothing either — and the scrub clears
    // so playback-driven progress shows again.
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "90" } });
    fireEvent.change(slider, { target: { value: "42" } });
    fireEvent.pointerUp(slider);
    expect(props.onSeek).not.toHaveBeenCalled();
    expect((screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement).value).toBe("42");
  });

  it("null progress (no event yet) shows 0 without crashing; percent clamps to 0–100", () => {
    renderBar("playing", { ...seekProps(), progress: null });
    const slider = screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement;
    expect(slider.value).toBe("0");
    cleanup();

    renderBar("playing", { ...seekProps(), progress: 5000 });
    expect((screen.getByRole("slider", { name: SEEK_LABEL }) as HTMLInputElement).value).toBe(
      "100",
    );
  });
});

describe("ReadAloudBar — previous/next passage (issue #166)", () => {
  const passageHandlers = {
    onSkipPassageBack: vi.fn(),
    onSkipPassageForward: vi.fn(),
  };

  it("renders only while a session exists AND handlers are provided", () => {
    renderBar("stopped", { ...passageHandlers });
    expect(screen.queryByRole("button", { name: "Previous passage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next passage" })).toBeNull();
    cleanup();

    renderBar("playing"); // no handlers — the bar renders without them
    expect(screen.queryByRole("button", { name: "Previous passage" })).toBeNull();
    cleanup();

    for (const state of ["playing", "paused"] as const) {
      renderBar(state, { ...passageHandlers });
      expect(screen.getByRole("button", { name: "Previous passage" })).not.toBeNull();
      expect(screen.getByRole("button", { name: "Next passage" })).not.toBeNull();
      cleanup();
    }
  });

  it("clicks route to the passage handlers without touching the transport", () => {
    const props = renderBar("playing", { ...passageHandlers });
    fireEvent.click(screen.getByRole("button", { name: "Previous passage" }));
    fireEvent.click(screen.getByRole("button", { name: "Next passage" }));
    expect(passageHandlers.onSkipPassageBack).toHaveBeenCalledTimes(1);
    expect(passageHandlers.onSkipPassageForward).toHaveBeenCalledTimes(1);
    expect(props.onPrimary).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
  });
});

describe("ReadAloudBar — expanded-band reservation (issue #90)", () => {
  // setup.ts installs a never-firing RO stub so mounts don't crash; the
  // band reservation needs DELIVERIES (the PaginatedSurface.test.tsx
  // controllable-mock precedent — each test file gets a fresh environment,
  // so the shared stub is unaffected elsewhere). The component's publish
  // re-reads offsetHeight (never the entries), so fire() only needs to
  // redeliver the callback.
  const roInstances: BandResizeObserverMock[] = [];
  let measuredHeight: number;

  class BandResizeObserverMock {
    callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      roInstances.push(this);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    fire() {
      this.callback([] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
    }
  }

  beforeEach(() => {
    roInstances.length = 0;
    measuredHeight = 72;
    vi.stubGlobal("ResizeObserver", BandResizeObserverMock);
    // jsdom reports 0 for offsetHeight (it does no layout); pin the
    // cluster's measured band through the prototype and restore after.
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => measuredHeight,
    });
  });

  afterEach(() => {
    delete (HTMLElement.prototype as { offsetHeight?: unknown }).offsetHeight;
    vi.unstubAllGlobals();
  });

  it("idle reserves nothing; a live session marks the bar expanded", () => {
    const idle = renderBar("stopped");
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("");
    expect(idle.container.querySelector(".readaloud-bar--expanded")).toBeNull();
    cleanup();

    const active = renderBar("playing");
    expect(active.container.querySelector(".readaloud-bar--expanded")).not.toBeNull();
  });

  it("publishes --readaloud-h live (wrap-count aware) and un-publishes at session end", () => {
    const playing = renderBar("playing");
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("72px");

    // The pill wraps on a narrow viewport → the observer redelivers and the
    // fresh height wins (the wrap-count-aware contract).
    measuredHeight = 88;
    for (const ro of roInstances) ro.fire();
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("88px");

    // Session end (state flip, not unmount) un-publishes — idle reserves
    // nothing.
    playing.rerender(<ReadAloudBar {...playing} state="stopped" />);
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("");
  });

  it("unmount mid-session un-publishes (the cleanup path)", () => {
    renderBar("playing");
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("72px");
    cleanup();
    expect(document.body.style.getPropertyValue(READALOUD_HEIGHT_VAR)).toBe("");
  });
});
