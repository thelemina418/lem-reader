// tests/unit/annotations/use-selection-toolbar.test.tsx
// Issue #9 — component-level tests of the useSelectionToolbar hook. The
// selection lifecycle (selectionchange tracking + coalescing, containment
// guards, Gecko/WebKit saved-range restore, the keyboard routing matrix,
// focus-exit dismissal, article-swap reset) is proven HERE at hook level,
// against a small harness that renders the hook + the real SelectionToolbar.
//
// Semantic-only (RTL + jsdom — NO layout assertions): jsdom's Selection /
// Range APIs cover the lifecycle invariants (addRange/isCollapsed/cloneRange/
// focus/focusout); layout truth (real selection geometry, engine focus
// quirks) stays in the Playwright annotation specs (tests/e2e/annotations/*).
//
// jsdom gaps bridged here (test-only shims, NOT production behavior):
//   - Range.getBoundingClientRect is unimplemented in jsdom → stubbed to a
//     constant rect (the hook only transports the value into toolbar state).
//   - requestAnimationFrame is stubbed to a manually-flushed queue so the
//     coalescing invariant (multiple selectionchange events → ONE update per
//     frame) is deterministic.
import { describe, expect, it, vi, afterEach, beforeEach, beforeAll } from "vitest";
import { render, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useSelectionToolbar } from "../../../src/reader/annotations/useSelectionToolbar";
import type { SelectionToolbarController } from "../../../src/reader/annotations/useSelectionToolbar";
import { SelectionToolbarHost } from "../../../src/reader/annotations/SelectionToolbarHost";
import type {
  HighlightOverlayValue,
  ToolbarCaptureResult,
  CreateFromSelectionResult,
} from "../../../src/reader/annotations/HighlightOverlay";
import type { CanonicalArticle } from "../../../src/content/types";
import { defaultHighlightSlots } from "../../../src/content/schema";
import type { Block } from "../../../src/content/types";
import type { HighlightSlot } from "../../../src/content/schema";
import type { BlockStepTarget } from "../../../src/reader/blockStepping";
import type { ResolvedHighlight } from "../../../src/reader/annotations/useAnnotationState";

// ── jsdom shims ─────────────────────────────────────────────────────────────

const FAKE_RECT = {
  left: 10,
  top: 20,
  right: 110,
  bottom: 44,
  width: 100,
  height: 24,
  x: 10,
  y: 20,
  toJSON: () => ({}),
};

beforeAll(() => {
  // jsdom does not implement Range.getBoundingClientRect (layout is
  // browser-owned). The hook only transports the value into toolbar state.
  Range.prototype.getBoundingClientRect = function () {
    return FAKE_RECT as DOMRect;
  };
});

// Manual rAF queue — deterministic coalescing tests.
let rafQueue: FrameRequestCallback[] = [];
beforeEach(() => {
  rafQueue = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
function flushRaf(): void {
  const cbs = rafQueue;
  rafQueue = [];
  for (const cb of cbs) cb(performance.now());
}
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
});

// ── Fixtures ────────────────────────────────────────────────────────────────

const paragraph = (text: string): Block => ({
  kind: "paragraph",
  content: [{ text, marks: [] }],
});

const makeArticle = (): CanonicalArticle => ({
  id: "test-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/test",
    title: "Test Article",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks: [paragraph("Hello highlightable world.")],
  footnotes: [],
});

/** The valid capture the fake creation "validated" (the toolbar's saved
 * state re-displays it — issue #195 carries the real capture on the result). */
const VALID_CAPTURE = {
  ok: true as const,
  blockIndex: 0,
  position: { start: 6, end: 19 },
};

interface FakeApi extends HighlightOverlayValue {
  captureCalls: number;
  createCalls: number;
  /** Issue #211 — whole-block creations (createHighlightAt). */
  createAtCalls: number;
  /** isCollapsed of the LIVE selection at createHighlightFromSelection time. */
  collapsedAtCreate: boolean | null;
}

function makeApi(overrides?: {
  captureResult?: ToolbarCaptureResult;
  createResult?: CreateFromSelectionResult;
}): FakeApi {
  const api: FakeApi = {
    captureCalls: 0,
    createCalls: 0,
    createAtCalls: 0,
    collapsedAtCreate: null,
    article: makeArticle(),
    highlights: [],
    highlightSlots: defaultHighlightSlots(),
    captureCurrentSelection: vi.fn((_root: HTMLElement): ToolbarCaptureResult => {
      api.captureCalls += 1;
      return (
        overrides?.captureResult ?? {
          ok: true,
          blockIndex: 0,
          position: { start: 6, end: 19 },
        }
      );
    }),
    createHighlightFromSelection: vi.fn(
      async (
        _root: HTMLElement,
        _preset?: unknown,
        _undoable?: boolean,
        onShown?: (id: string) => void,
      ): Promise<CreateFromSelectionResult> => {
        api.createCalls += 1;
        const sel = window.getSelection();
        api.collapsedAtCreate = sel ? sel.isCollapsed : null;
        const result: CreateFromSelectionResult = overrides?.createResult ?? {
          ok: true,
          highlightId: "hl-new",
          position: { start: 6, end: 19 },
          capture: VALID_CAPTURE,
        };
        // As in production: shown at once, resolved after the save (#309).
        if (result.ok) onShown?.(result.highlightId);
        return result;
      },
    ),
    createHighlightAt: vi.fn(
      async (
        target: { blockIndex: number; start: number; end: number },
        _preset?: unknown,
        _undoable?: boolean,
        onShown?: (id: string) => void,
      ) => {
        api.createAtCalls += 1;
        onShown?.("hl-block");
        return {
          ok: true as const,
          highlightId: "hl-block",
          position: { start: target.start, end: target.end },
          capture: {
            ok: true as const,
            blockIndex: target.blockIndex,
            position: { start: target.start, end: target.end },
          },
        };
      },
    ),
    deleteHighlight: vi.fn(async () => {}),
    updateNote: vi.fn(),
    flushNoteSave: vi.fn(),
    ensureNoteSaved: vi.fn(async () => true),
    restoreNoteDraft: vi.fn(async () => null),
    noteSavePhase: "idle",
    resetNoteSaveState: vi.fn(),
    updateHighlightTags: vi.fn(async () => {}),
    updateHighlightColor: vi.fn(async () => {}),
    applyHighlightSlot: vi.fn(async () => {}),
    openPopoverFor: null,
    setOpenPopoverFor: vi.fn(),
    controlsFor: null,
    setControlsFor: vi.fn(),
    confirmDeleteFor: null,
    setConfirmDeleteFor: vi.fn(),
    adjusting: null,
    beginAdjusting: vi.fn(() => false),
    setAdjustingPassage: vi.fn(),
    finishAdjusting: vi.fn(async () => true),
    cancelAdjusting: vi.fn(),
    adjustAvailable: false,
    registerAdjustHost: vi.fn(() => () => {}),
    storageState: "ok",
  };
  return api;
}

// ── Harness ─────────────────────────────────────────────────────────────────

function Harness({
  article,
  api,
  extraBody,
  onController,
  surfaceKey,
  highlightSlots,
  defaultHighlightSlotIndex,
  blockTarget,
}: {
  article: CanonicalArticle | null;
  blockTarget?: BlockStepTarget | null;
  api: HighlightOverlayValue;
  extraBody?: ReactNode;
  surfaceKey?: number;
  onController?: (ctl: SelectionToolbarController) => void;
  highlightSlots?: HighlightSlot[];
  defaultHighlightSlotIndex?: number;
}) {
  // Mirror the route's callback-ref pattern: the ref for imperative reads +
  // the state so the hook's effects re-run when the element mounts.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const cbRef = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
    setEl(node);
  }, []);
  const apiRef = useRef<HighlightOverlayValue | null>(api);
  apiRef.current = api;
  const blockTargetRef = useRef<BlockStepTarget | null>(blockTarget ?? null);
  blockTargetRef.current = blockTarget ?? null;
  const ctl = useSelectionToolbar({
    article,
    readingRootRef: ref,
    articleEl: el,
    highlightApiRef: apiRef,
    surfaceKey,
    highlightSlots,
    defaultHighlightSlotIndex,
    blockTargetRef,
  });
  onController?.(ctl);
  return (
    <div>
      {/* Focus sink OUTSIDE the reading root (focus-exit + outside-selection
          cases); the toolbar's DOM sits AFTER the root, matching the route. */}
      <button type="button" data-testid="outside">
        Outside
      </button>
      {/* Issue #220 — the reading root receives the route's armed-hold
          paint (the held-slot-armed class + the inline --held-slot-tint
          custom property) from SelectionToolbarHost, as in the route
          (issue #177). */}
      <div ref={cbRef} data-testid="reading-root">
        <p data-block-index="0">Hello highlightable world.</p>
        {extraBody}
      </div>
      <SelectionToolbarHost
        view={ctl.view}
        paintRoot={el}
        onHighlightAndNote={ctl.handleHighlightAndNote}
        slots={ctl.slots}
        onActivateSlot={ctl.handleActivateSlot}
        onFocusExit={ctl.dismissFromFocusExit}
      />
    </div>
  );
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Select grapheme [start, end) of the root's first <p> text node. */
function selectInRoot(start = 0, end = 5): void {
  const root = document.querySelector('[data-testid="reading-root"]')!;
  const textNode = root.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function selectInContainer(container: Element, start = 0, end = 5): void {
  const textNode = container.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function fireSelectionChange(): void {
  document.dispatchEvent(new Event("selectionchange"));
}

function pressKey(
  key: string,
  target?: Element,
  modifiers: { shiftKey?: boolean } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  (target ?? window).dispatchEvent(event);
  return event;
}

function queryToolbar(): HTMLElement | null {
  return document.querySelector(".selection-toolbar");
}

function renderHarness(
  api: HighlightOverlayValue,
  opts?: {
    article?: CanonicalArticle | null;
    extraBody?: ReactNode;
    highlightSlots?: HighlightSlot[];
    defaultHighlightSlotIndex?: number;
    blockTarget?: BlockStepTarget | null;
  },
) {
  return render(
    <Harness
      article={opts?.article ?? makeArticle()}
      blockTarget={opts?.blockTarget}
      api={api}
      extraBody={opts?.extraBody}
      highlightSlots={opts?.highlightSlots}
      defaultHighlightSlotIndex={opts?.defaultHighlightSlotIndex}
    />,
  );
}

/** Select + flush → the actionable toolbar is mounted. */
async function mountActionableToolbar(api: FakeApi) {
  renderHarness(api);
  selectInRoot(6, 19); // "highlightable"
  fireSelectionChange();
  flushRaf();
  await waitFor(() => expect(queryToolbar()).not.toBeNull());
  return waitFor(() =>
    expect(document.querySelector<HTMLElement>(".selection-toolbar button")).not.toBeNull(),
  );
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("useSelectionToolbar — selection tracking", () => {
  it("tracks a valid selection: toolbar mounts with buttons, capture computed", async () => {
    const api = makeApi();
    renderHarness(api);
    expect(queryToolbar()).toBeNull();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    expect(api.captureCalls).toBe(1);
    // Issue #222 — the generic "Highlight" button is GONE (the default-slot
    // creation is the default slot's pill): the row is the five slot pills +
    // "Highlight + note".
    expect(document.querySelectorAll(".selection-toolbar button").length).toBe(6);
    expect(document.querySelectorAll(".selection-toolbar button")[0]?.textContent).toBe("1");
    expect(
      document.querySelectorAll(".selection-toolbar button")[0]?.getAttribute("aria-label"),
    ).toBe("Slot 1: Default");
    expect(
      Array.from(document.querySelectorAll(".selection-toolbar button")).some(
        (b) => b.textContent === "Highlight",
      ),
    ).toBe(false);
  });

  it("coalesces multiple selectionchange events into ONE update per frame", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    // Three events in the same frame (selection shaping) — one rAF update.
    fireSelectionChange();
    fireSelectionChange();
    fireSelectionChange();
    expect(api.captureCalls).toBe(0); // deferred — not yet flushed
    flushRaf();
    expect(api.captureCalls).toBe(1);
  });

  it("clears toolbar state on a collapsed selection", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    window.getSelection()?.removeAllRanges();
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });

  it("ignores selections OUTSIDE the reading root", async () => {
    const api = makeApi();
    render(
      <div>
        <p id="chrome-text">chrome text here</p>
        <Harness article={makeArticle()} api={api} />
      </div>,
    );
    selectInContainer(document.getElementById("chrome-text")!.parentElement!);
    fireSelectionChange();
    flushRaf();
    await new Promise((r) => setTimeout(r, 0));
    expect(queryToolbar()).toBeNull();
    expect(api.captureCalls).toBe(0);
  });

  it("ignores selections inside the hidden measurement body (D5-08)", async () => {
    const api = makeApi();
    renderHarness(api, {
      extraBody: (
        <div className="article-body-measurement" aria-hidden="true">
          <p>hidden measurement text</p>
        </div>
      ),
    });
    selectInContainer(document.querySelector(".article-body-measurement")!, 0, 6);
    fireSelectionChange();
    flushRaf();
    await new Promise((r) => setTimeout(r, 0));
    expect(queryToolbar()).toBeNull();
    expect(api.captureCalls).toBe(0);
  });
});

describe("useSelectionToolbar — focus containment (Gecko/WebKit hold)", () => {
  it("keeps the toolbar mounted while it owns focus, even when the selection collapses", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    // Simulate the engine behavior: focus moves onto the toolbar and the
    // selection collapses synchronously inside focus().
    document.querySelector<HTMLElement>(".selection-toolbar button")!.focus();
    window.getSelection()?.removeAllRanges();
    fireSelectionChange();
    flushRaf();
    // The containment hold: toolbar stays mounted with its last state.
    expect(queryToolbar()).not.toBeNull();
    expect(api.captureCalls).toBe(1); // no re-capture
  });

  it("dismisses via focusout when focus EXITS the toolbar", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    const btn = document.querySelector<HTMLElement>(".selection-toolbar button")!;
    btn.focus();
    expect(queryToolbar()).not.toBeNull();
    // Focus leaves the toolbar root → the native focusout fires → dismissal.
    document.querySelector<HTMLElement>('[data-testid="outside"]')!.focus();
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });
});

describe("useSelectionToolbar — saved-range restore (Plan 13-11 G6)", () => {
  it("restores the saved range before creating from a toolbar button", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    const btn = document.querySelector<HTMLElement>(".selection-toolbar button")!;
    btn.focus();
    // The Gecko/WebKit collapse: live selection gone, toolbar held.
    window.getSelection()?.removeAllRanges();
    fireSelectionChange();
    flushRaf();
    expect(queryToolbar()).not.toBeNull();
    // Activation: the restore branch re-enters the ONE creation path.
    fireEvent.click(btn);
    await waitFor(() => expect(api.createCalls).toBe(1));
    // The saved range was restored: the create path saw a NON-collapsed
    // selection (capture re-validated against the live DOM).
    expect(api.collapsedAtCreate).toBe(false);
    // Success clears the selection and auto-dismisses the toolbar (#220).
    await waitFor(() => expect(queryToolbar()).toBeNull());
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });

  it("never resurrects a stale selection when focus is OUTSIDE the toolbar", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    // The G6 flow: focus moves onto the toolbar (selection collapses in
    // Gecko/WebKit), then EXITS → focusout dismissal clears the saved range
    // with the toolbar.
    const btn = document.querySelector<HTMLElement>(".selection-toolbar button")!;
    btn.focus();
    document.querySelector<HTMLElement>('[data-testid="outside"]')!.focus();
    await waitFor(() => expect(queryToolbar()).toBeNull());
    // H with a collapsed selection + focus outside the toolbar: calm bail.
    pressKey("h");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createCalls).toBe(0);
  });
});

describe("useSelectionToolbar — H/N shortcuts", () => {
  it("H creates a highlight from the live selection, dismisses, and arms the grace", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    pressKey("h");
    await waitFor(() => expect(api.createCalls).toBe(1));
    await waitFor(() => expect(queryToolbar()).toBeNull());
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
    // The grace is armed: Escape deletes exactly the new highlight.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });

  it("N creates a highlight AND opens the note popover for it", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    pressKey("n");
    await waitFor(() => expect(api.createCalls).toBe(1));
    await waitFor(() => expect(api.setOpenPopoverFor).toHaveBeenCalled());
    expect(api.setOpenPopoverFor).toHaveBeenCalledWith("hl-new");
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });

  it("H/N bail (no hijack) with no selection", async () => {
    const api = makeApi();
    renderHarness(api);
    pressKey("h");
    pressKey("n");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createCalls).toBe(0);
    expect(queryToolbar()).toBeNull();
  });

  it("an invalid capture keeps the hint toolbar and never creates", async () => {
    // Production: createHighlightFromSelection re-captures and returns the
    // typed not-ok (the toolbar keeps showing the hint — no clear, no toast).
    const api = makeApi({
      captureResult: { ok: false, reason: "overlap" },
      createResult: { ok: false, reason: "overlap" },
    });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    // Hint variant: no buttons.
    expect(document.querySelectorAll(".selection-toolbar button").length).toBe(0);
    expect(queryToolbar()?.textContent).toContain("This overlaps an existing highlight.");
    pressKey("h");
    await waitFor(() => expect(api.createCalls).toBe(1));
    // Not-ok → calm bail: the toolbar stays mounted, nothing announced.
    expect(queryToolbar()).not.toBeNull();
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });
});

describe("useSelectionToolbar — Block stepping's current block (issue #211)", () => {
  const BLOCK = {
    key: "0.0",
    blockIndex: 0,
    leaf: 0,
    spoken: true,
    start: 0,
    end: 26,
  };
  /** A current block over the harness paragraph; selectText selects it. */
  function blockTarget(current: typeof BLOCK | null = BLOCK): BlockStepTarget {
    return {
      current: () => current,
      selectText: () => {
        if (!current) return false;
        selectInRoot(0, 26);
        return true;
      },
      moves: () => 0,
    };
  }
  function tapDigit(key: string) {
    pressKey(key);
    fireEvent(window, new KeyboardEvent("keyup", { key, bubbles: true }));
  }

  it("a digit tap with nothing selected creates over the whole block with that slot and arms the grace", async () => {
    const api = makeApi();
    renderHarness(api, { blockTarget: blockTarget() });
    tapDigit("2");
    await waitFor(() => expect(api.createAtCalls).toBe(1));
    expect(api.createHighlightAt).toHaveBeenCalledWith(
      BLOCK,
      expect.objectContaining({ color: defaultHighlightSlots()[1]!.color }),
      true,
      expect.any(Function),
    );
    expect(api.createCalls).toBe(0);
    await waitFor(() => {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).toHaveBeenCalledWith("hl-block");
    });
  });

  it("H uses the default slot and N opens the note, both over the whole block", async () => {
    const api = makeApi();
    renderHarness(api, { blockTarget: blockTarget(), defaultHighlightSlotIndex: 0 });
    pressKey("h");
    await waitFor(() => expect(api.createAtCalls).toBe(1));
    pressKey("n");
    await waitFor(() => expect(api.createAtCalls).toBe(2));
    await waitFor(() => expect(api.setOpenPopoverFor).toHaveBeenCalledWith("hl-block"));
  });

  it("a passage selected while the block's highlight is saving keeps its toolbar (issue #313)", async () => {
    const api = makeApi();
    let finish!: () => void;
    vi.mocked(api.createHighlightAt).mockImplementationOnce(
      (target, _preset, _undoable, onShown) => {
        onShown?.("hl-block");
        const position = { start: target.start, end: target.end };
        return new Promise((resolve) => {
          finish = () =>
            resolve({ ok: true, highlightId: "hl-block", position, capture: VALID_CAPTURE });
        });
      },
    );
    renderHarness(api, { blockTarget: blockTarget() });
    pressKey("h");
    selectInRoot(6, 19);
    fireSelectionChange();
    act(() => flushRaf());
    expect(queryToolbar()).not.toBeNull();
    await act(async () => finish());
    expect(queryToolbar()).not.toBeNull();
  });

  it("Enter with nothing selected selects the block's text and the toolbar shows", async () => {
    const api = makeApi();
    renderHarness(api, { blockTarget: blockTarget() });
    const event = pressKey("Enter");
    expect(event.defaultPrevented).toBe(true);
    expect(window.getSelection()?.toString()).toBe("Hello highlightable world.");
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    expect(api.createAtCalls).toBe(0);
  });

  it("a live selection wins: H highlights the selection, not the block", async () => {
    const api = makeApi();
    renderHarness(api, { blockTarget: blockTarget() });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    pressKey("h");
    await waitFor(() => expect(api.createCalls).toBe(1));
    expect(api.createAtCalls).toBe(0);
  });

  it("with no current block the keys keep their ordinary no-selection behavior", async () => {
    const api = makeApi();
    renderHarness(api, { blockTarget: blockTarget(null) });
    tapDigit("1");
    pressKey("h");
    const enter = pressKey("Enter");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createAtCalls).toBe(0);
    expect(api.createCalls).toBe(0);
    expect(enter.defaultPrevented).toBe(false);
  });
});

describe("useSelectionToolbar — keyboard routing matrix", () => {
  it("Enter on a focused <mark> exposes the highlight controls with focus (issue #175)", async () => {
    const api = makeApi();
    renderHarness(api, {
      extraBody: (
        <mark className="highlight" data-highlight-id="hl-7" tabIndex={0}>
          world
        </mark>
      ),
    });
    const mark = document.querySelector<HTMLElement>('mark[data-highlight-id="hl-7"]')!;
    mark.focus();
    const event = pressKey("Enter", mark);
    expect(event.defaultPrevented).toBe(true);
    // Keyboard activation requests the CONTROLS (not the note editor) and
    // moves focus into them.
    expect(api.setControlsFor).toHaveBeenCalledTimes(1);
    const request = vi.mocked(api.setControlsFor).mock.calls[0]?.[0];
    expect(request?.id).toBe("hl-7");
    expect(request?.focus).toBe(true);
    expect(request?.rect).not.toBeNull();
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });

  // GitHub issue #175: Space always turns the page in the reading context
  // (PageTurnControls) or scrolls natively (scrolling mode), even with a
  // highlight focused. Only Enter opens a focused highlight's controls.
  for (const shiftKey of [false, true]) {
    it(`${shiftKey ? "Shift+" : ""}Space on a focused <mark> leaves the controls closed and the key unhandled`, async () => {
      const api = makeApi();
      renderHarness(api, {
        extraBody: (
          <mark className="highlight" data-highlight-id="hl-8" tabIndex={0}>
            world
          </mark>
        ),
      });
      const mark = document.querySelector<HTMLElement>('mark[data-highlight-id="hl-8"]')!;
      mark.focus();
      const event = pressKey(" ", mark, { shiftKey });
      expect(api.setControlsFor).not.toHaveBeenCalled();
      expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
      // The page-turn bundle (paginated) or the browser's native scroll
      // (scrolling) owns Space, so nothing here may cancel it.
      expect(event.defaultPrevented).toBe(false);
    });
  }

  it("ONE plain Tab routes focus onto the toolbar's first button", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    expect(document.activeElement).toBe(document.body);
    const event = pressKey("Tab");
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement === document.querySelector(".selection-toolbar button")).toBe(
      true,
    );
  });

  it("Tab does NOT route into a hint-only toolbar (no buttons to focus)", async () => {
    const api = makeApi({
      captureResult: { ok: false, reason: "boundary-ineligible" },
    });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    const event = pressKey("Tab");
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(document.body);
    // The hint toolbar stays mounted (not dismissed by the failed routing).
    expect(queryToolbar()).not.toBeNull();
  });

  it("Tab ON the last button dismisses the toolbar (tab-past, no preventDefault)", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    const buttons = document.querySelectorAll<HTMLElement>(".selection-toolbar button");
    const lastBtn = buttons[buttons.length - 1]!;
    lastBtn.focus();
    const event = pressKey("Tab");
    expect(event.defaultPrevented).toBe(false);
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });

  it("Tab after a focus-exit dismissal proceeds natively (no bounce-back trap)", async () => {
    const api = makeApi();
    await mountActionableToolbar(api);
    // Tab #1 routes onto the first button...
    pressKey("Tab");
    expect(document.activeElement === document.querySelector(".selection-toolbar button")).toBe(
      true,
    );
    // ...focus exits → dismissal → toolbar unmounted...
    document.querySelector<HTMLElement>('[data-testid="outside"]')!.focus();
    await waitFor(() => expect(queryToolbar()).toBeNull());
    // ...Tab from body now proceeds natively (nothing to route into).
    const event = pressKey("Tab");
    expect(event.defaultPrevented).toBe(false);
  });

  it("keystrokes inside form fields never reach the matrix (isFormField guard)", async () => {
    const api = makeApi();
    renderHarness(api, {
      extraBody: <input data-testid="field" aria-label="field" />,
    });
    const field = document.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    // Focus (event target) inside an input — H must not hijack.
    pressKey("h", field);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createCalls).toBe(0);
  });
});

describe("useSelectionToolbar — article lifecycle", () => {
  it("clears toolbar state across an article swap", async () => {
    const api = makeApi();
    const article = makeArticle();
    const { rerender } = renderHarness(api, { article });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    // Swap: article → null (the route's load effect) clears the trio.
    rerender(<Harness article={null} api={api} onController={undefined} />);
    await waitFor(() => expect(queryToolbar()).toBeNull());
    // And a fresh selection on the new article mounts it again.
    rerender(<Harness article={makeArticle()} api={api} onController={undefined} />);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
  });
});

describe("completed pointer selection", () => {
  function releasePointer() {
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    const event = new Event("pointerup", { bubbles: true });
    Object.defineProperty(event, "button", { value: 0 });
    document.querySelector('[data-testid="reading-root"] p')!.dispatchEvent(event);
  }

  it("saves on release, auto-dismisses the toolbar, and arms the undo grace", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    selectInRoot(6, 19);
    fireEvent(document, new Event("selectionchange"));
    flushRaf();
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy());
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    expect(api.createCalls).toBe(1);
    // Issue #220 — auto-dismiss: the toolbar leaves on the creation (the
    // saved-state variant is gone), and the undo grace is armed: Escape
    // deletes exactly the new highlight.
    await waitFor(() => expect(queryToolbar()).toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });

  it("the pointer path never opens the note popover (N is the note route)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    releasePointer();
    await waitFor(() => expect(api.createCalls).toBe(1));
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });

  it("does not save while shaping a selection or for invalid content", () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    expect(api.createCalls).toBe(0);
    releasePointer();
    // The shared capture boundary refuses before anything persists.
    expect(api.createCalls).toBe(0);
  });
});

describe("pending pointer saves", () => {
  function deferredSave(api: FakeApi, id = "hl-first") {
    let resolve!: (result: CreateFromSelectionResult) => void;
    const promise = new Promise<CreateFromSelectionResult>((done) => {
      resolve = done;
    });
    vi.mocked(api.createHighlightFromSelection).mockImplementationOnce(
      (_root, _preset, _undoable, onShown) => {
        onShown?.(id);
        return promise;
      },
    );
    return async () => {
      await act(async () => {
        resolve({
          ok: true,
          highlightId: id,
          position: { start: 6, end: 19 },
          capture: VALID_CAPTURE,
        });
        await promise;
      });
    };
  }

  function release() {
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
  }

  it.each(["live range", "replacement range"])(
    "preserves a newer keyboard selection (%s)",
    async (kind) => {
      const api = makeApi();
      const finish = deferredSave(api);
      const view = renderHarness(api);
      selectInRoot(6, 19);
      release();
      if (kind === "live range")
        window
          .getSelection()!
          .getRangeAt(0)
          .setEnd(window.getSelection()!.getRangeAt(0).endContainer, 24);
      else selectInRoot(20, 24);
      fireEvent(document, new Event("selectionchange"));
      act(() => flushRaf());
      await finish();
      expect(window.getSelection()!.isCollapsed).toBe(false);
      expect(window.getSelection()!.getRangeAt(0).endOffset).toBe(24);
      // The superseded creation returned without clearing: the newer
      // selection's freshly published toolbar stays.
      expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy();
    },
  );

  it("saves a second completed pointer selection while the first is pending", async () => {
    const api = makeApi();
    const finish = deferredSave(api);
    renderHarness(api);
    selectInRoot(6, 19);
    release();
    fireEvent.pointerDown(document.querySelector('[data-testid="reading-root"] p')!);
    selectInRoot(20, 24);
    release();
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(2));
    await finish();
    // The grace targets the NEWEST creation only: Escape deletes exactly it.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledWith("hl-new");
    expect(api.deleteHighlight).not.toHaveBeenCalledWith("hl-first");
    expect(queryToolbar()).toBeNull();
  });

  it("Escape undoes a highlight that is still being saved, once (issue #309)", async () => {
    const api = makeApi();
    const finish = deferredSave(api);
    renderHarness(api);
    selectInRoot(6, 19);
    release();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-first");
    await finish();
    // The finished save must not make it undoable a second time.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
    expect(queryToolbar()).toBeNull();
  });

  it("Escape during a save never undoes the older highlight instead (issue #309)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await act(async () => {}); // hl-new is saved and still undoable
    const finish = deferredSave(api, "hl-second");
    selectInRoot(20, 24);
    release();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-second");
    await finish();
  });

  it("N undone while saving opens no note (issue #309)", async () => {
    const api = makeApi();
    const finish = deferredSave(api);
    renderHarness(api);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "n" });
    fireEvent.keyDown(window, { key: "Escape" });
    await finish();
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-first");
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "the undo window starts when the save finishes (newer gesture meanwhile: %s)",
    async (newerGesture) => {
      vi.useFakeTimers();
      try {
        const api = makeApi();
        const finish = deferredSave(api);
        renderHarness(api);
        selectInRoot(6, 19);
        release();
        await vi.advanceTimersByTimeAsync(10_000); // a very slow save
        if (newerGesture)
          fireEvent.pointerDown(document.querySelector('[data-testid="reading-root"] p')!);
        await finish();
        await vi.advanceTimersByTimeAsync(3900);
        fireEvent.keyDown(window, { key: "Escape" });
        expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-first");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("the undo window still ends after a save outlived by a newer gesture", async () => {
    vi.useFakeTimers();
    try {
      const api = makeApi();
      const finish = deferredSave(api);
      renderHarness(api);
      selectInRoot(6, 19);
      release();
      fireEvent.pointerDown(document.querySelector('[data-testid="reading-root"] p')!);
      await finish();
      await act(() => vi.advanceTimersByTimeAsync(4001));
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("pointer save after highlight rendering", () => {
  it("completes the creation when rendering replaces selection text nodes", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    selectInRoot(6, 19);
    vi.mocked(api.createHighlightFromSelection).mockImplementationOnce(async (...args) => {
      args[3]?.("hl-new");
      const paragraph = view.getByTestId("reading-root").querySelector("p")!;
      // Highlight rendering replaces inline text nodes while the selection
      // still covers the same passage (especially across multiple blocks).
      paragraph.innerHTML = "Hello <mark>highlightable</mark> world.";
      const range = document.createRange();
      // The browser can retarget a cross-block range to block boundaries.
      range.selectNodeContents(paragraph);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      return {
        ok: true,
        highlightId: "hl-new",
        position: { start: 6, end: 19 },
        capture: VALID_CAPTURE,
      };
    });
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    fireEvent(
      view.getByTestId("reading-root").querySelector("p")!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    // The creation lands (same-DOM-endpoint guard) and the grace arms.
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryToolbar()).toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });
});

describe("reading surface transitions", () => {
  it("the undo grace survives page changes without deleting the highlight", async () => {
    const api = makeApi();
    const article = makeArticle();
    const view = render(<Harness article={article} api={api} surfaceKey={1} />);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    fireEvent(
      view.getByTestId("reading-root").querySelector("p")!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    await waitFor(() => expect(api.createCalls).toBe(1));
    // A page turn (surfaceKey change) clears the toolbar but NOT the grace —
    // issue #220: the grace survives scrolling/resizing/surface movement.
    view.rerender(<Harness article={article} api={api} surfaceKey={2} />);
    expect(queryToolbar()).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });
});

// ── Issue #195 — highlight slots: the visible slot row + the default slot ───

describe("highlight slots (issue #195)", () => {
  /** Custom slot configuration: renamed slot 1 with tags, and slot 3 the
   * explicit default (recolored + tagged). */
  const SLOTS: HighlightSlot[] = [
    {
      id: "t-1",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-2", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-3", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-4", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-5", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];

  function releasePointerOnParagraph() {
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
  }

  it("renders the visible slot row with number + name labels (color never the sole identifier)", async () => {
    const api = makeApi();
    const view = renderHarness(api, {
      highlightSlots: SLOTS,
      defaultHighlightSlotIndex: 2,
    });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Slot 1: Reading list" })).toBeTruthy(),
    );
    expect(view.getByRole("button", { name: "Slot 3: Key ideas" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Slot 5: Pink" })).toBeTruthy();
    // Compact controls keep the number visible and the full accessible name.
    expect(view.getByRole("button", { name: "Slot 2: Yellow" }).textContent).toBe("2");
  });

  it("the default slot is visible in the row but is NOT promoted by other activations", async () => {
    const api = makeApi();
    const view = renderHarness(api, {
      highlightSlots: SLOTS,
      defaultHighlightSlotIndex: 2,
    });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    // Activating slot 4 (a one-off choice) must not rewrite the saved
    // default — the hook's own state never carries that write.
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 4: Blue" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Slot 4: Blue" }));
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: [],
    });
    // The default choice lives in settings; the toolbar exposes no setter.
    expect(api.updateHighlightTags).not.toHaveBeenCalled();
    expect(api.updateHighlightColor).not.toHaveBeenCalled();
  });

  it.each(["H", "button"])(
    "%s quick creation auto-dismisses and arms the grace for only the new highlight",
    async (route) => {
      const api = makeApi();
      const view = renderHarness(api);
      selectInRoot(6, 19);
      fireSelectionChange();
      flushRaf();
      await waitFor(() =>
        expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy(),
      );
      if (route === "H") fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
      else fireEvent.click(view.getByRole("button", { name: "Slot 1: Default" }));
      // Issue #220 — the toolbar leaves on the creation; the grace is armed.
      await waitFor(() => expect(queryToolbar()).toBeNull());
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).toHaveBeenCalledWith("hl-new");
      expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
    },
  );

  it("a new native selection keeps the grace AND mounts fresh creation actions", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
    await waitFor(() => expect(queryToolbar()).toBeNull());
    // Selection can also be changed by assistive technology without a
    // pointerdown or Shift+arrow event reaching the page. The toolbar
    // mounts fresh over it — and the grace SURVIVES the new selection.
    selectInRoot(20, 24);
    fireSelectionChange();
    act(() => flushRaf());
    expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy();
    // Ladder precedence: the grace rung sits ABOVE the fresh toolbar, so
    // Escape undoes the earlier creation; the toolbar stays for the live
    // selection.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy();
  });

  it.each(["H", "slot"])(
    "%s uses a newer live selection before selectionchange is processed",
    async (route) => {
      const api = makeApi();
      const view = renderHarness(api);
      selectInRoot(6, 19);
      fireSelectionChange();
      flushRaf();
      fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
      await waitFor(() => expect(api.createCalls).toBe(1));
      // The first creation dismissed the toolbar; mount a fresh one over a
      // processed selection, THEN shape a newer live selection whose
      // selectionchange is deliberately not delivered yet.
      selectInRoot(20, 24);
      fireSelectionChange();
      act(() => flushRaf());
      await waitFor(() =>
        expect(view.getByRole("button", { name: "Slot 2: Yellow" })).toBeTruthy(),
      );
      selectInRoot(6, 12);
      if (route === "H") fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
      else fireEvent.click(view.getByRole("button", { name: "Slot 2: Yellow" }));
      await waitFor(() => expect(api.createCalls).toBe(2));
      expect(api.applyHighlightSlot).not.toHaveBeenCalled();
      expect(api.deleteHighlight).not.toHaveBeenCalled();
    },
  );

  it("H creates with the EXPLICIT default slot's payload", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 2 });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
  });

  it("H falls back to the shipped slot 1 when no settings are wired (pre-#195 behavior)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "default",
      tags: [],
    });
  });

  it("the completed held-slot gesture creates with that slot's payload", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerOnParagraph();
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "default",
      tags: ["to-read"],
    });
  });

  it("a slot activation with no selection no-ops (the panel owns applying)", async () => {
    const api = makeApi();
    let ctl: SelectionToolbarController | undefined;
    render(
      <Harness
        article={makeArticle()}
        api={api}
        highlightSlots={SLOTS}
        defaultHighlightSlotIndex={0}
        onController={(c) => {
          ctl = c;
        }}
      />,
    );
    // Issue #220 — the saved-state apply variant is gone: with the selection
    // collapsed (no toolbar mounted), a slot activation never writes.
    act(() => ctl!.handleActivateSlot(0));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(api.applyHighlightSlot).not.toHaveBeenCalled();
  });

  it("retireGraceFor retires the grace only for the edited highlight", async () => {
    const api = makeApi();
    let ctl: SelectionToolbarController | undefined;
    render(
      <Harness
        article={makeArticle()}
        api={api}
        onController={(c) => {
          ctl = c;
        }}
      />,
    );
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerOnParagraph();
    await waitFor(() => expect(api.createCalls).toBe(1));
    // An edit to a DIFFERENT highlight never retires this creation's grace.
    act(() => ctl!.retireGraceFor("hl-older"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");

    // A fresh creation arms a new grace; an edit to ITS highlight retires
    // it — Escape stays inert (no double delete, no stale grace).
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerOnParagraph();
    await waitFor(() => expect(api.createCalls).toBe(2));
    act(() => ctl!.retireGraceFor("hl-new"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
    expect(queryToolbar()).toBeNull();
  });
});

// ── Issue #261 — N opens the current highlight's note ───────────────────────

describe("useSelectionToolbar — the current highlight (issue #261)", () => {
  const BLOCK = { key: "0.0", blockIndex: 0, leaf: 0, spoken: true, start: 0, end: 26 };
  /** A movable current block: `step()` is a block step. */
  function steppingTarget() {
    let moves = 1;
    const target: BlockStepTarget = {
      current: () => BLOCK,
      selectText: () => false,
      moves: () => moves,
    };
    return {
      target,
      step: () => {
        moves += 1;
      },
    };
  }
  function resolved(id: string, start: number, end: number): ResolvedHighlight {
    return {
      record: { id } as ResolvedHighlight["record"],
      status: "confident",
      resolvedPosition: { start, end },
      note: null,
    };
  }
  /** Rendered marks — the on-screen ones get a client rect (jsdom has no
   * layout); `data-offscreen` marks have none, like a mark scrolled away. */
  const marks = (
    <p data-block-index="1">
      <mark className="highlight" data-highlight-id="hl-new">
        new
      </mark>
      <mark className="highlight" data-highlight-id="hl-block">
        block
      </mark>
      <mark className="highlight" data-highlight-id="hl-old">
        old
      </mark>
      <mark className="highlight" data-highlight-id="hl-away" data-offscreen="">
        away
      </mark>
    </p>
  );
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
      this: HTMLElement,
    ) {
      const onScreen = this.matches("mark") && !this.hasAttribute("data-offscreen");
      return (onScreen ? [FAKE_RECT] : []) as unknown as DOMRectList;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  function setup(opts?: { blockTarget?: BlockStepTarget | null }) {
    const api = makeApi();
    api.highlights = [
      resolved("hl-new", 6, 19),
      resolved("hl-block", 0, 26),
      resolved("hl-old", 0, 5),
      resolved("hl-away", 0, 3),
    ];
    let ctl: SelectionToolbarController | undefined;
    render(
      <Harness
        article={makeArticle()}
        api={api}
        extraBody={marks}
        blockTarget={opts?.blockTarget}
        onController={(c) => {
          ctl = c;
        }}
      />,
    );
    return { api, controller: () => ctl! };
  }

  it("H then N opens the new highlight's note, creating nothing more", async () => {
    const { api } = setup();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    pressKey("h");
    await waitFor(() => expect(queryToolbar()).toBeNull());
    const n = pressKey("n");
    expect(n.defaultPrevented).toBe(true);
    expect(api.setOpenPopoverFor).toHaveBeenCalledExactlyOnceWith("hl-new");
    expect(api.createCalls).toBe(1);
  });

  it("with block stepping on, H on a block then N opens the new highlight (no overlap refused)", async () => {
    const { target } = steppingTarget();
    const { api } = setup({ blockTarget: target });
    api.highlights = [resolved("hl-new", 6, 19)]; // the block has no highlight yet
    pressKey("h");
    await waitFor(() => expect(api.createAtCalls).toBe(1));
    api.highlights = [resolved("hl-block", 0, 26)]; // the creation landed
    pressKey("n");
    expect(api.setOpenPopoverFor).toHaveBeenCalledExactlyOnceWith("hl-block");
    expect(api.createAtCalls).toBe(1);
  });

  it("the highlight on a stepped-to current block is current", () => {
    const { target, step } = steppingTarget();
    const { api } = setup({ blockTarget: target });
    api.highlights = [resolved("hl-block", 0, 26)];
    step();
    pressKey("n");
    expect(api.setOpenPopoverFor).toHaveBeenCalledExactlyOnceWith("hl-block");
    expect(api.createAtCalls).toBe(0);
  });

  it("highlight stepping's landing is current; a block step hands over to the block's highlight", () => {
    const { target, step } = steppingTarget();
    const { api, controller } = setup({ blockTarget: target });
    api.highlights = [resolved("hl-old", 0, 5), resolved("hl-block", 6, 19)];
    act(() => controller().setCurrentHighlight("hl-block"));
    pressKey("n");
    expect(api.setOpenPopoverFor).toHaveBeenLastCalledWith("hl-block");
    act(() => controller().setCurrentHighlight("hl-old")); // a newer step wins
    step(); // ...until a block step: the block's first highlight
    pressKey("n");
    expect(api.setOpenPopoverFor).toHaveBeenLastCalledWith("hl-old");
    act(() => controller().setCurrentHighlight("hl-block"));
    pressKey("n");
    expect(api.setOpenPopoverFor).toHaveBeenLastCalledWith("hl-block");
  });

  it.each([
    [
      "a new selection",
      () => {
        selectInRoot(0, 5);
        fireSelectionChange();
        flushRaf();
        window.getSelection()?.removeAllRanges();
        fireSelectionChange();
        flushRaf();
      },
    ],
    ["a page turn", (ctl: SelectionToolbarController) => act(() => ctl.endCurrentHighlight())],
    [
      "a panel opening",
      () => {
        const dialog = document.createElement("dialog");
        dialog.setAttribute("open", "");
        const button = document.createElement("button");
        dialog.append(button);
        document.body.append(dialog);
        act(() => button.focus());
        dialog.remove();
      },
    ],
  ])("%s ends the current highlight: N falls back to today's behavior", async (_name, end) => {
    const { target } = steppingTarget();
    const { api, controller } = setup({ blockTarget: target });
    act(() => controller().setCurrentHighlight("hl-new"));
    await end(controller());
    pressKey("n");
    expect(api.setOpenPopoverFor).not.toHaveBeenCalledWith("hl-new");
    // The block path runs again (its overlap refusal is the overlay's).
    await waitFor(() => expect(api.createAtCalls).toBe(1));
  });

  it("a highlight that left the screen is no current highlight", async () => {
    const { api, controller } = setup();
    act(() => controller().setCurrentHighlight("hl-away"));
    pressKey("n");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });

  it.each([{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }])(
    "N with a modifier (%o) never opens the current highlight",
    (modifiers) => {
      const { api, controller } = setup();
      act(() => controller().setCurrentHighlight("hl-new"));
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "N", bubbles: true, cancelable: true, ...modifiers }),
      );
      expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
    },
  );

  it("a live selection wins over the current highlight (N is Highlight + note)", async () => {
    const { api, controller } = setup();
    act(() => controller().setCurrentHighlight("hl-old"));
    selectInRoot(6, 19);
    pressKey("n");
    await waitFor(() => expect(api.createCalls).toBe(1));
    await waitFor(() => expect(api.setOpenPopoverFor).toHaveBeenCalledWith("hl-new"));
    expect(api.setOpenPopoverFor).not.toHaveBeenCalledWith("hl-old");
  });

  it("the current highlight resets across an article swap", () => {
    const api = makeApi();
    api.highlights = [resolved("hl-new", 6, 19)];
    let ctl: SelectionToolbarController | undefined;
    const onController = (c: SelectionToolbarController) => {
      ctl = c;
    };
    const { rerender } = render(
      <Harness article={makeArticle()} api={api} extraBody={marks} onController={onController} />,
    );
    act(() => ctl!.setCurrentHighlight("hl-new"));
    rerender(
      <Harness article={makeArticle()} api={api} extraBody={marks} onController={onController} />,
    );
    pressKey("n");
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
  });
});

// ── Issue #197 — hold-a-slot-number selection gesture ───────────────────────

describe("held-number selection (issue #197)", () => {
  const SLOTS: HighlightSlot[] = [
    {
      id: "t-6",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-7", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-8", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-9", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-10", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];

  function paragraphEl(): Element {
    return document.querySelector('[data-testid="reading-root"] p')!;
  }

  function pressPointerButton(): void {
    fireEvent(paragraphEl(), new Event("pointerdown", { bubbles: true }));
  }

  function releasePointerButton(): void {
    fireEvent(
      paragraphEl(),
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
  }

  function pressDigit(key: string, target?: Window | Node, init?: KeyboardEventInit): void {
    fireEvent(target ?? window, new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  }

  function releaseDigit(key: string): void {
    fireEvent(window, new KeyboardEvent("keyup", { key, bubbles: true }));
  }

  /** The real reader order: digit down → press → drag (selection changes) →
   * release. The toolbar's rAF flush keeps it assertable. */
  async function holdAndSelect(api: FakeApi, digit = "3"): Promise<void> {
    pressDigit(digit);
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
  }

  it("a digit held while the selection completes creates with that slot's payload, dismisses, and arms the grace", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    await holdAndSelect(api, "3");
    // Slot 3 ("Key ideas") — color + tags ride the ONE creation path; the
    // explicit default (slot 1) is NOT used.
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
    // Issue #220 — auto-dismiss + grace: the toolbar leaves on the creation
    // and Escape deletes exactly it. Quick creation never opens the
    // annotation panel, and the temporary choice never writes settings.
    await waitFor(() => expect(queryToolbar()).toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    expect(api.setOpenPopoverFor).not.toHaveBeenCalled();
    expect(api.updateHighlightTags).not.toHaveBeenCalled();
    expect(api.updateHighlightColor).not.toHaveBeenCalled();
  });

  it("releasing the number before the pointer STILL creates (release order does not matter)", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("2");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    // Mid-drag the toolbar is suppressed (issue #220: pointer-up mount
    // only) — the digit's early release does not surface anything.
    expect(queryToolbar()).toBeNull();
    releaseDigit("2");
    releasePointerButton();
    // The arm survived the mid-gesture digit release: the creation fires on
    // the pointer release, with slot 2's payload.
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "yellow",
      tags: [],
    });
  });

  it("a digit pressed MID-GESTURE arms the slot and the release creates", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    // The digit arrives at any point during the gesture — here, after the
    // sweep shaped its selection. The paint is live while it is armed.
    expect(document.querySelector('[data-testid="reading-root"]')?.className).not.toContain(
      "held-slot-armed",
    );
    pressDigit("4");
    expect(document.querySelector('[data-testid="reading-root"]')?.className).toContain(
      "held-slot-armed",
    );
    expect(
      (
        document.querySelector('[data-testid="reading-root"]') as HTMLElement
      ).style.getPropertyValue("--held-slot-tint"),
    ).toBe("var(--highlight-blue)");
    releasePointerButton();
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: [],
    });
    // The paint cleared with the pointer release (the mark takes over).
    expect(document.querySelector('[data-testid="reading-root"]')?.className).not.toContain(
      "held-slot-armed",
    );
  });

  it("Escape during the hold cancels creation, leaves the selection, and the release shows the toolbar", async () => {
    const api = makeApi();
    const view = renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("4");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    // Mid-drag the toolbar is suppressed — the sweep must not be blocked.
    expect(queryToolbar()).toBeNull();
    fireEvent(window, new KeyboardEvent("keydown", { key: "Escape" }));
    releasePointerButton();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(window.getSelection()!.isCollapsed).toBe(false);
    // The release still publishes the surviving selection's toolbar (the
    // keyboard/touch alternative stays intact).
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Slot 1: Reading list" })).toBeTruthy(),
    );
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 4: Blue" })).toBeTruthy());
  });

  it("auto-repeat of the held digit does not re-arm an Escape-cancelled gesture", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("5");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "Escape" }));
    // The OS auto-repeat keeps firing keydown while the digit is down —
    // repeats must re-affirm the hold WITHOUT clearing the cancellation.
    pressDigit("5", window, { repeat: true });
    releasePointerButton();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("a fresh digit press mid-gesture does not re-arm an Escape-cancelled gesture", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("3");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "Escape" }));
    // Even a deliberate second digit during the SAME cancelled gesture
    // cannot resurrect the creation — only a new pointerdown re-arms.
    pressDigit("4");
    releasePointerButton();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(window.getSelection()!.isCollapsed).toBe(false);
  });

  it("Escape with a digit held but no gesture in progress still fires the grace", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    // A just-created highlight's grace is live; then the reader presses a
    // digit WITHOUT starting a drag (the hold alone is inert).
    pressDigit("1");
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    await waitFor(() => expect(api.createCalls).toBe(1));
    pressDigit("3");
    fireEvent(window, new KeyboardEvent("keydown", { key: "Escape" }));
    // Escape still means undo for the fresh creation — the held digit with
    // no gesture never blocks it (the grace rung sits above the armed rung).
    expect(api.deleteHighlight).toHaveBeenCalledWith("hl-new");
    expect(queryToolbar()).toBeNull();
  });

  it("a fresh gesture re-arms after an Escape cancellation (new pointerdown, digit still held)", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("3");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(window, new KeyboardEvent("keydown", { key: "Escape" }));
    releasePointerButton();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    // A new pointer gesture while the digit is STILL down is new intent.
    pressPointerButton();
    releasePointerButton();
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
  });

  it("digit keydowns inside editable fields never arm the gesture", async () => {
    const api = makeApi();
    renderHarness(api, {
      highlightSlots: SLOTS,
      defaultHighlightSlotIndex: 0,
      extraBody: <input data-testid="field" aria-label="field" />,
    });
    const field = document.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    // The reader types "3" into a field; the hold state must stay clean so
    // the NEXT ordinary selection creates nothing.
    pressDigit("3", field);
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it.each(["ctrlKey", "metaKey", "altKey", "shiftKey"])(
    "a %s-modified digit never arms the gesture",
    async (modifier) => {
      const api = makeApi();
      renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
      fireEvent(
        window,
        new KeyboardEvent("keydown", { key: "3", bubbles: true, [modifier]: true }),
      );
      pressPointerButton();
      selectInRoot(6, 19);
      fireSelectionChange();
      flushRaf();
      releasePointerButton();
      expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    },
  );

  it("a window blur mid-hold leaves later ordinary selections ordinary", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("2");
    // The keyup can never arrive once the window loses focus mid-hold.
    fireEvent(window, new Event("blur"));
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("releasing a digit after Shift cancels creation and clears the hold", () => {
    const api = makeApi();
    renderHarness(api);
    pressDigit("2", window, { code: "Digit2" });
    pressPointerButton();
    selectInRoot(6, 19);
    fireEvent.keyUp(window, { key: "@", code: "Digit2", shiftKey: true });
    releasePointerButton();
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    pressPointerButton();
    releasePointerButton();
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).not.toBe("");
  });

  it("releasing a DIFFERENT digit does not end the held slot", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("3");
    releaseDigit("4");
    await holdAndSelect(api, "3");
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
  });

  it("a digit held while selecting never auto-creates without a pointer gesture", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("3");
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await new Promise((r) => setTimeout(r, 0));
    // The hold alone is inert: only a completed pointer selection can
    // create — ordinary (keyboard/AT) selections never auto-create.
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(queryToolbar()).not.toBeNull();
  });
});

// ── Issue #220 — the Escape ladder (topmost layer wins) ─────────────────────

describe("Escape ladder (issue #220)", () => {
  it("rung 3 over a fresh selection: dismisses, collapses the selection, returns focus to the reading context", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    // Park focus on a page button (the Tab-routed toolbar case behaves the
    // same: its unmount drops focus; the ladder makes it explicit).
    document.querySelector<HTMLElement>(".selection-toolbar button")!.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    // The toolbar's first explicit keyboard dismissal: unmount + collapse +
    // focus back on the neutral reading context (body — where focus rests
    // during ordinary keyboard reading).
    expect(queryToolbar()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
    expect(document.activeElement).toBe(document.body);
    expect(api.deleteHighlight).not.toHaveBeenCalled();
    // Otherwise nothing: a second Escape over no toolbar/no grace is inert.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).not.toHaveBeenCalled();
  });

  it("the hint toolbar is also dismissed by the fresh-toolbar rung", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(queryToolbar()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it("the grace rung sits above the fresh-toolbar rung", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    selectInRoot(6, 19);
    fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
    await waitFor(() => expect(api.createCalls).toBe(1));
    // A NEW selection mounts the toolbar while the grace is still live.
    selectInRoot(20, 24);
    fireSelectionChange();
    act(() => flushRaf());
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy());
    fireEvent.keyDown(window, { key: "Escape" });
    // Topmost layer wins: the grace fires; the toolbar stays for the live
    // selection (a second Escape then takes the toolbar rung).
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(window.getSelection()!.isCollapsed).toBe(true);
    expect(queryToolbar()).toBeNull();
  });

  it("the armed-hold rung sits below the grace rung", async () => {
    const api = makeApi();
    renderHarness(api);
    // Creation arms the grace.
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await waitFor(() => expect(api.createCalls).toBe(1));
    // Then a digit + pointer gesture starts (mid-drag, no toolbar).
    fireEvent.keyDown(window, { key: "3", code: "Digit3" });
    fireEvent.pointerDown(document.querySelector('[data-testid="reading-root"] p')!);
    selectInRoot(6, 19);
    fireEvent(document, new Event("selectionchange"));
    act(() => flushRaf());
    fireEvent.keyDown(window, { key: "Escape" });
    // Grace wins over the mid-hold cancel: the just-created highlight is
    // deleted; the gesture is NOT cancelled, so its release still creates.
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(2));
  });

  it("an armed hold without a grace cancels on Escape (rung 4)", async () => {
    const api = makeApi();
    renderHarness(api);
    fireEvent.keyDown(window, { key: "3", code: "Digit3" });
    fireEvent.pointerDown(document.querySelector('[data-testid="reading-root"] p')!);
    selectInRoot(6, 19);
    fireEvent(document, new Event("selectionchange"));
    act(() => flushRaf());
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    expect(api.deleteHighlight).not.toHaveBeenCalled();
  });
});

// ── Issue #220 — the undo grace ──────────────────────────────────────────────

describe("undo grace (issue #220)", () => {
  it("expires after ~4s: a later Escape does nothing", async () => {
    vi.useFakeTimers();
    try {
      const api = makeApi();
      renderHarness(api);
      selectInRoot(6, 19);
      fireEvent.keyDown(window, { key: "h" });
      await vi.advanceTimersByTimeAsync(0);
      expect(api.createCalls).toBe(1);
      // Just inside the window the grace is live.
      await vi.advanceTimersByTimeAsync(3900);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
      // Past the window (a fresh creation, then expiry): Escape is inert.
      selectInRoot(6, 19);
      fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.createCalls).toBe(2);
      await vi.advanceTimersByTimeAsync(4001);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a newer creation becomes the new target (one shot, one target)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await waitFor(() => expect(api.createCalls).toBe(1));
    selectInRoot(20, 24);
    fireSelectionChange();
    act(() => flushRaf());
    fireEvent(window, new KeyboardEvent("keydown", { key: "h" }));
    await waitFor(() => expect(api.createCalls).toBe(2));
    fireEvent.keyDown(window, { key: "Escape" });
    // Exactly the newest creation, exactly once.
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
  });

  it("survives scroll and resize (the old dismiss-on-scroll is gone)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await waitFor(() => expect(api.createCalls).toBe(1));
    fireEvent(document, new Event("scroll"));
    fireEvent(window, new Event("resize"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });

  it("a dialog opening retires the grace: focus landing inside dialog[open]", async () => {
    const api = makeApi();
    renderHarness(api, {
      extraBody: (
        <dialog data-testid="panel" aria-label="Panel">
          <button type="button">Panel button</button>
        </dialog>
      ),
    });
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await waitFor(() => expect(api.createCalls).toBe(1));
    // The dialog opens (showModal moves focus inside): the observable
    // "dialog opening" moment. The grace retires at open — BEFORE Escape.
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="panel"]')!;
    dialog.open = true;
    fireEvent.focusIn(dialog.querySelector("button")!);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).not.toHaveBeenCalled();
  });

  it("the article swap clears the grace (never deletes across articles)", async () => {
    const api = makeApi();
    const article = makeArticle();
    const view = render(<Harness article={article} api={api} />);
    selectInRoot(6, 19);
    fireEvent.keyDown(window, { key: "h" });
    await waitFor(() => expect(api.createCalls).toBe(1));
    view.rerender(<Harness article={makeArticle()} api={api} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).not.toHaveBeenCalled();
  });
});

// ── Issue #220 — pointer-up toolbar mount (mid-drag suppression) ────────────

describe("toolbar suppression during drag (issue #220)", () => {
  it("no mount and no reposition while the pointer is down; mounts on release", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    const paragraph = document.querySelector('[data-testid="reading-root"] p')!;
    fireEvent.pointerDown(paragraph);
    selectInRoot(6, 12);
    fireSelectionChange();
    flushRaf();
    // Mid-drag: the sweep is never blocked by a floating toolbar.
    expect(queryToolbar()).toBeNull();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    expect(queryToolbar()).toBeNull(); // still shaping — still suppressed
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    // Release: the toolbar mounts with the FINAL selection's geometry —
    // capture runs once for the published state.
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy());
  });

  it("a fresh pointerdown dismisses a mounted toolbar immediately (tap-vs-hold enabler)", async () => {
    const api = makeApi();
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    const paragraph = document.querySelector('[data-testid="reading-root"] p')!;
    // Field-feedback round: the PRESS itself dismisses — old chrome never
    // survives into a new gesture, so a digit pressed during the next sweep
    // can only ever arm (the keyup tap-commit never sees the previous
    // selection). The collapse + release that follow stay quiet.
    fireEvent.pointerDown(paragraph);
    expect(queryToolbar()).toBeNull();
    window.getSelection()!.removeAllRanges();
    fireSelectionChange(); // suppressed mid-gesture
    flushRaf();
    expect(queryToolbar()).toBeNull();
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });

  it("keyboard selections keep the immediate mount (no pointer involved)", async () => {
    const api = makeApi();
    const view = renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(view.getByRole("button", { name: "Slot 1: Default" })).toBeTruthy());
  });
});

// ── Issue #220 — the live armed-hold paint ───────────────────────────────────

describe("armed-hold live paint (issue #220)", () => {
  it("paints only while armed AND the pointer is down, with the slot's derived tint", () => {
    const api = makeApi();
    renderHarness(api);
    const root = document.querySelector('[data-testid="reading-root"]') as HTMLElement;
    // Digit-first: armed before the press — no paint yet (nothing to paint).
    fireEvent.keyDown(window, { key: "3", code: "Digit3" });
    expect(root.className).not.toContain("held-slot-armed");
    // The press starts the sweep: the paint comes on with slot 3's token.
    fireEvent.pointerDown(root.querySelector("p")!);
    expect(root.className).toContain("held-slot-armed");
    expect(root.style.getPropertyValue("--held-slot-tint")).toBe("var(--highlight-green)");
    // A mid-gesture re-arm to another slot re-derives the tint.
    fireEvent.keyDown(window, { key: "2", code: "Digit2" });
    expect(root.style.getPropertyValue("--held-slot-tint")).toBe("var(--highlight-yellow)");
    // Release: paint off (the mark takes over on creation).
    fireEvent(
      root.querySelector("p")!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    expect(root.className).not.toContain("held-slot-armed");
  });

  it("a plain digit tap outside a gesture never sticks (no paint, no later creation)", async () => {
    const api = makeApi();
    renderHarness(api);
    const root = document.querySelector('[data-testid="reading-root"]') as HTMLElement;
    fireEvent.keyDown(window, { key: "4", code: "Digit4" });
    fireEvent.keyUp(window, { key: "4", code: "Digit4" });
    // A later ordinary gesture stays ordinary.
    selectInRoot(6, 19);
    fireEvent(document, new Event("selectionchange"));
    act(() => flushRaf());
    fireEvent.pointerDown(root.querySelector("p")!);
    expect(root.className).not.toContain("held-slot-armed");
    fireEvent(
      root.querySelector("p")!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });
});

// ── Issue #220 — stale-arm hygiene ───────────────────────────────────────────

describe("stale-arm hygiene (issue #220)", () => {
  const SLOTS_HELD: HighlightSlot[] = [
    {
      id: "t-11",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-12", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-13", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-14", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-15", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];

  it("a failed-capture armed release with the digit already up disarms: a later plain drag stays ordinary", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api, { highlightSlots: SLOTS_HELD, defaultHighlightSlotIndex: 0 });
    const root = document.querySelector('[data-testid="reading-root"]') as HTMLElement;
    const paragraph = root.querySelector("p")!;
    // Armed gesture whose capture fails; the digit was released MID-gesture.
    fireEvent.keyDown(window, { key: "3", code: "Digit3" });
    fireEvent.pointerDown(paragraph);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent.keyUp(window, { key: "3", code: "Digit3" }); // plain mid-gesture release
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    // The gesture ended without a creation and the digit is up: the arm is
    // dead — a later PLAIN drag never paints and never creates.
    fireEvent.pointerDown(paragraph);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    expect(root.className).not.toContain("held-slot-armed");
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("a failed-capture armed release with the digit STILL down keeps the arm for the retry", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api, { highlightSlots: SLOTS_HELD, defaultHighlightSlotIndex: 0 });
    const root = document.querySelector('[data-testid="reading-root"]') as HTMLElement;
    const paragraph = root.querySelector("p")!;
    fireEvent.keyDown(window, { key: "3", code: "Digit3" });
    fireEvent.pointerDown(paragraph);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
    // The capture now succeeds (the reader adjusted the passage), and the
    // digit never came up: the immediate retry gesture still creates.
    vi.mocked(api.captureCurrentSelection).mockImplementation(() => ({
      ok: true,
      blockIndex: 0,
      position: { start: 6, end: 19 },
    }));
    fireEvent.pointerDown(paragraph);
    fireEvent(paragraph, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
  });
});

describe("cancelled gestures and pending creation grace", () => {
  it.each([false, true])(
    "pointercancel preserves the arm only while its digit is held (%s)",
    async (held) => {
      const api = makeApi();
      renderHarness(api);
      const root = document.querySelector('[data-testid="reading-root"] p')!;
      fireEvent.keyDown(window, { key: "1", code: "Digit1" });
      fireEvent.pointerDown(root);
      selectInRoot(6, 19);
      if (!held) fireEvent.keyUp(window, { key: "1", code: "Digit1" });
      fireEvent.pointerCancel(root);
      fireEvent.pointerDown(root);
      selectInRoot(6, 19);
      fireEvent(root, Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }));
      await act(async () => {});
      expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(held ? 1 : 0);
    },
  );

  it.each(["keyboard", "pointer"])(
    "a dialog retires pending %s creation grace even if closed before saving finishes",
    async (path) => {
      const api = makeApi();
      let finish!: (result: CreateFromSelectionResult) => void;
      vi.mocked(api.createHighlightFromSelection).mockImplementationOnce(
        (_root, _preset, _undoable, onShown) => {
          onShown?.("hl-pending");
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      );
      renderHarness(api, {
        extraBody: (
          <dialog data-testid="panel">
            <button>Panel</button>
          </dialog>
        ),
      });
      selectInRoot(6, 19);
      if (path === "keyboard") fireEvent.keyDown(window, { key: "h" });
      else {
        fireEvent.keyDown(window, { key: "1", code: "Digit1" });
        fireEvent(
          document.querySelector('[data-testid="reading-root"] p')!,
          Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
        );
      }
      const dialog = document.querySelector<HTMLDialogElement>('[data-testid="panel"]')!;
      dialog.open = true;
      fireEvent.focusIn(dialog.querySelector("button")!);
      dialog.open = false;
      await act(async () => {
        finish({
          ok: true,
          highlightId: "hl-pending",
          position: { start: 6, end: 19 },
          capture: VALID_CAPTURE,
        });
      });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).not.toHaveBeenCalled();

      // Retirement applies to that pending creation, not future creations.
      selectInRoot(6, 19);
      fireEvent.keyDown(window, { key: "h" });
      await act(async () => {});
      fireEvent.keyDown(window, { key: "Escape" });
      expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
    },
  );
});

// ── Field-feedback round: the flash fix, the digit tap, Enter ────────────────

describe("armed release never flashes the toolbar (field-feedback round)", () => {
  const SLOTS: HighlightSlot[] = [
    {
      id: "t-16",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-17", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-18", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-19", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-20", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];

  function paragraphEl(): Element {
    return document.querySelector('[data-testid="reading-root"] p')!;
  }
  function pressPointerButton(): void {
    fireEvent(paragraphEl(), new Event("pointerdown", { bubbles: true }));
  }
  function releasePointerButton(): void {
    fireEvent(
      paragraphEl(),
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
  }
  function pressDigit(key: string): void {
    fireEvent(window, new KeyboardEvent("keydown", { key, bubbles: true }));
  }
  /** A save whose resolution the test controls (the flash window). */
  function deferredCreate(api: FakeApi) {
    let resolve!: (result: CreateFromSelectionResult) => void;
    vi.mocked(api.createHighlightFromSelection).mockImplementationOnce(
      () =>
        new Promise<CreateFromSelectionResult>((done) => {
          resolve = done;
        }),
    );
    return async (id = "hl-armed") => {
      await act(async () => {
        resolve({
          ok: true,
          highlightId: id,
          position: { start: 6, end: 19 },
          capture: VALID_CAPTURE,
        });
      });
    };
  }

  it("an armed release skips the publish: no toolbar on pointerup, mid-save, or on the mark render's selectionchange", async () => {
    const api = makeApi();
    const finish = deferredCreate(api);
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("2");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    // The save is in flight: the toolbar never mounts. This is the reported
    // flash — the release's publish used to mount it for exactly the
    // duration of one save, then the creation's clear unmounted it.
    expect(queryToolbar()).toBeNull();
    expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1);
    // The mark render mid-save fires selectionchange with the selection
    // still live: still suppressed (deferred, not dropped).
    fireSelectionChange();
    flushRaf();
    expect(queryToolbar()).toBeNull();
    await finish();
    // The creation resolved: dismissal is the outcome — never a flash.
    expect(queryToolbar()).toBeNull();
  });

  it("a deferred publish still lands: a newer selection made mid-save gets its toolbar after settlement", async () => {
    const api = makeApi();
    const finish = deferredCreate(api);
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("2");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    expect(queryToolbar()).toBeNull();
    // A genuinely newer selection arrives while the save is in flight —
    // the save supersedes itself; the settlement re-publishes ITS toolbar.
    selectInRoot(1, 3);
    fireSelectionChange();
    flushRaf();
    expect(queryToolbar()).toBeNull(); // deferred, not mounted mid-save
    await finish();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    expect(
      document.querySelector('.selection-toolbar [class*="slot-number"]')?.textContent,
    ).toBeTruthy();
  });

  it("an armed release whose capture refuses still publishes the matching hint", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("4");
    pressPointerButton();
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    releasePointerButton();
    // The bail publishes explicitly: the calm refusal surfaces — no
    // toolbar-less dead end, no creation.
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    expect(queryToolbar()!.textContent).toContain("This overlaps an existing highlight.");
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });
});

describe("digit tap commits (field-feedback round)", () => {
  const SLOTS: HighlightSlot[] = [
    {
      id: "t-21",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-22", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-23", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-24", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-25", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];
  function pressDigit(key: string): void {
    fireEvent(window, new KeyboardEvent("keydown", { key, bubbles: true }));
  }
  function releaseDigit(key: string, init?: KeyboardEventInit): void {
    fireEvent(window, new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  }

  it("a tap over a valid toolbar selection creates with that slot, dismisses, and arms the grace", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    await mountActionableToolbar(api);
    pressDigit("3");
    releaseDigit("3");
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    // Slot 3's payload through the ONE creation path — not the default.
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "blue",
      tags: ["key-idea"],
    });
    await waitFor(() => expect(queryToolbar()).toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.deleteHighlight).toHaveBeenCalledExactlyOnceWith("hl-new");
  });

  it("a tap over a hint toolbar never creates", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    pressDigit("3");
    releaseDigit("3");
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("a modified release never commits (Shift+digit keyup spells another key)", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    await mountActionableToolbar(api);
    pressDigit("3");
    releaseDigit("3", { shiftKey: true });
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("a tap after an Escape-cancelled hold never creates", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    pressDigit("4");
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      new Event("pointerdown", { bubbles: true }),
    );
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    fireEvent.keyDown(window, { key: "Escape" }); // rung 4 — cancel the hold
    fireEvent(
      document.querySelector('[data-testid="reading-root"] p')!,
      Object.assign(new Event("pointerup", { bubbles: true }), { button: 0 }),
    );
    await waitFor(() => expect(queryToolbar()).not.toBeNull()); // publish on cancel
    releaseDigit("4"); // keyup after release: toolbar valid, but cancelled
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });
});

describe("Enter commits the default slot (field-feedback round)", () => {
  const SLOTS: HighlightSlot[] = [
    {
      id: "t-26",
      name: "Reading list",
      color: "default",
      customColorActive: false,
      tags: ["to-read"],
    },
    { id: "t-27", name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { id: "t-28", name: "Key ideas", color: "blue", customColorActive: false, tags: ["key-idea"] },
    { id: "t-29", name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { id: "t-30", name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];

  it("Enter over a valid toolbar selection creates with the EXPLICIT default slot", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 1 });
    await mountActionableToolbar(api);
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(api.createHighlightFromSelection).toHaveBeenCalledTimes(1));
    // Default slot = index 1 ("Yellow") — Enter does not implicitly pick slot 1.
    expect(vi.mocked(api.createHighlightFromSelection).mock.calls[0]?.[1]).toEqual({
      color: "yellow",
      tags: [],
    });
    await waitFor(() => expect(queryToolbar()).toBeNull());
  });

  it("Enter over a hint toolbar does nothing", async () => {
    const api = makeApi({ captureResult: { ok: false, reason: "overlap" } });
    renderHarness(api);
    selectInRoot(6, 19);
    fireSelectionChange();
    flushRaf();
    await waitFor(() => expect(queryToolbar()).not.toBeNull());
    fireEvent.keyDown(window, { key: "Enter" });
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("Enter never hijacks a focused link inside the article", async () => {
    const api = makeApi();
    renderHarness(api, {
      extraBody: (
        <p>
          <a href="https://example.com" data-testid="link">
            a link
          </a>
        </p>
      ),
    });
    await mountActionableToolbar(api);
    (document.querySelector('[data-testid="link"]') as HTMLElement).focus();
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    // The link's native activation wins: no preventDefault, no creation.
    expect(event.defaultPrevented).toBe(false);
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });

  it("Enter with focus inside the toolbar is left to native button activation", async () => {
    const api = makeApi();
    renderHarness(api, { highlightSlots: SLOTS, defaultHighlightSlotIndex: 0 });
    await mountActionableToolbar(api);
    document.querySelector<HTMLElement>(".selection-toolbar button")!.focus();
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    // Not hijacked by the reading-context commit (jsdom does not synthesize
    // the button's click; the engine's native activation owns that).
    expect(event.defaultPrevented).toBe(false);
    expect(api.createHighlightFromSelection).not.toHaveBeenCalled();
  });
});
