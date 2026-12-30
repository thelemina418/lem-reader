// src/reader/useBlockStepping.ts
// Issue #211 — Block stepping in the reader (CONTEXT.md "Block stepping",
// "Current block", "Block marker"). The model (stops, the split-block rule,
// page-edge crossing) lives in blockStepping.ts; this hook owns the reader
// half:
//
//   - B turns it on and off (a device setting — the caller persists it).
//     Turning on starts at the first block fully in view (or, while
//     read-aloud plays, at the block being spoken); turning off leaves the
//     place where it is.
//   - ArrowUp/ArrowDown and K/J move the current block. In pages a step
//     past the page's edge turns the page (through PageTurnControls, so the
//     turn is announced like any other) and lands per the split-block rule
//     (forward: on the rest of a split block first, when the new page opens
//     with it — a page-local move of focus and the marker; the key stays);
//     in scrolling the view scrolls per the reader's placement
//     (blockStepScroll.ts): a screenful at a time — the block comes in near
//     the top stepping down, near the bottom stepping up — or always to the
//     middle. The visible band is below the sticky chrome (the #215 reading
//     line) and above the read-aloud transport. Scrolling is instant — the
//     app's jump policy — so reduced motion has nothing to stop.
//   - A step moves REAL keyboard focus: the block gets tabIndex=-1 (never in
//     the Tab order) and focus, so a screen reader reads it as it arrives;
//     the block marker (data-block-current, painted in app.css) is its
//     visible focus indicator.
//   - A plain click on a block moves the current block there.
//   - When the current block is no longer on screen (the reader turned or
//     scrolled away), the next step picks up at the first block fully in
//     view instead of jumping back.
//   - Read-aloud: Play starts from the current block; while a session runs
//     the marker follows the block being spoken; stepping (or a click) moves
//     the voice to the new block (code is passed over while speaking —
//     speech never reaches it).
//   - The Correction view unmounts the reading <article> (articleEl null),
//     so every listener here goes inert and the current block is kept; on
//     return the marker reappears on it.
//
// Not an Escape layer: Escape keeps its ladder (ADR 0009) — the marker is
// position, not a mode to dismiss.
import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { CanonicalArticle } from "../content/types";
import type { GraphemeRange } from "../annotations/unifiedHighlightSlicer";
import type { PageTurnResult } from "./PaginatedSurface";
import { keyIsTaken } from "./readerKeys";
import { readingLinePx } from "./restoreLocation";
import { blockStepScrollDelta } from "./blockStepScroll";
import type { BlockStepScroll } from "../content/schema";
import {
  landingIndex,
  renderedStopContaining,
  renderedStops,
  renderedStopsOf,
  steppableStops,
  stepOutcome,
  stopAtOffset,
  stopModel,
  surfaceBlocks,
} from "./blockStepping";
import type { BlockStepTarget, BlockStop, RenderedStop, StepDirection } from "./blockStepping";

/** The attribute the block marker paints from (app.css). */
export const CURRENT_BLOCK_ATTR = "data-block-current";

export interface UseBlockSteppingOptions {
  article: CanonicalArticle | null;
  /** The reading <article>; null while loading and in the Correction view. */
  articleEl: HTMLElement | null;
  /** The device setting. */
  enabled: boolean;
  /** Where a step in scrolling puts the current block (resolved — never
   * absent). */
  scrollPlacement: BlockStepScroll;
  /** Persist the device setting (B). */
  setEnabled: (on: boolean) => void;
  /** PageTurnControls' announced turn (null outside pages). */
  turnRef: MutableRefObject<
    ((direction: "next" | "previous") => Promise<PageTurnResult | null>) | null
  >;
  /** Read-aloud: a session exists (playing or paused). */
  readAloudActive: boolean;
  /** The canonical range speech is in (the follower's raw channel). */
  spokenRange: GraphemeRange | null;
  /** Move the voice (the transport's seek — playing or paused). */
  seekReadAloud: (offset: number) => void;
  /** Re-acquire the read-aloud follower after a deliberate move. */
  reacquireFollow: () => void;
  /** The polite status region (on/off confirmation). */
  announce: (message: string) => void;
}

export interface UseBlockStepping {
  /** For useSelectionToolbar's nothing-selected highlight keys. */
  targetRef: MutableRefObject<BlockStepTarget | null>;
  /** Play's start: the current block's start offset (picking up at the
   * first block in view when it is off screen), or null when stepping is
   * off — the caller falls back to the reading position. */
  playStartOffset: () => number | null;
  /** After a page-turn key: the new page's first block becomes the current
   * block, whichever way the page turned. False when stepping is off or the
   * page has no block to land on. */
  landOnPageTop: () => boolean;
  /** The block a bookmark goes on, whether or not stepping is on: the current
   * block while it shows, else the first in view (in pages, the first that
   * starts on the page). Null when the surface shows no text. */
  stopInView: () => BlockStop | null;
}

/** Elements a step key must not be taken from (they own arrows). */
const OWNS_ARROWS = "button, [role='button'], summary, select, [role='slider'], [role='menu']";

export function useBlockStepping(options: UseBlockSteppingOptions): UseBlockStepping {
  const { article, articleEl, enabled } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // The current block, by stop key — kept across page turns, mode switches
  // and the Correction view (the element is re-found on each surface).
  const currentKeyRef = useRef<string | null>(null);
  // Issue #261 — counts every move of the current block (BlockStepTarget's
  // `moves`): the current highlight follows a block step.
  const movesRef = useRef(0);
  const markedElRef = useRef<HTMLElement | null>(null);
  const addedTabIndexRef = useRef(false);
  // Focus last landed by a step/click is still ours (focusin elsewhere
  // clears it): a re-render that replaces the block element restores focus
  // onto its replacement only then — never stealing it from anything else.
  const ownFocusRef = useRef(false);
  const turningRef = useRef(false);

  const isPaginated = useCallback(
    () => optionsRef.current.articleEl?.querySelector(".page-fragment") != null,
    [],
  );

  /** Move the marker (attribute + programmatic focusability) to `el`. */
  const applyMarker = useCallback((el: HTMLElement | null) => {
    const prev = markedElRef.current;
    if (prev === el) {
      // Still focusable: a content-originated page turn's focus handoff
      // (focusNewPageTop) strips programmatic tabindex from the new page's
      // top-level blocks.
      if (el && !el.hasAttribute("tabindex")) {
        el.tabIndex = -1;
        addedTabIndexRef.current = true;
      }
      return;
    }
    if (prev) {
      prev.removeAttribute(CURRENT_BLOCK_ATTR);
      if (addedTabIndexRef.current) prev.removeAttribute("tabindex");
    }
    addedTabIndexRef.current = false;
    markedElRef.current = el;
    if (!el) return;
    el.setAttribute(CURRENT_BLOCK_ATTR, "");
    if (!el.hasAttribute("tabindex")) {
      el.tabIndex = -1;
      addedTabIndexRef.current = true;
    }
  }, []);

  /** The visible band in scrolling: below the sticky chrome's reading line,
   * above the read-aloud transport. */
  const band = useCallback((root: HTMLElement) => {
    const top = readingLinePx(surfaceBlocks(root)[0]);
    // The playing transport only: the read-aloud availability notice (shown
    // where speech is unsupported, e.g. Firefox) also wears .readaloud-bar
    // but sits at the TOP of the reading, and would collapse the band.
    const bar = document.querySelector(".readaloud-bar--expanded");
    const barTop = bar ? bar.getBoundingClientRect().top : window.innerHeight;
    return { top, bottom: Math.min(window.innerHeight, barTop > 0 ? barTop : window.innerHeight) };
  }, []);

  const onScreen = useCallback(
    (el: HTMLElement, root: HTMLElement) => {
      if (!el.isConnected) return false;
      if (isPaginated()) return true; // the mounted page is the page on screen
      const rect = el.getBoundingClientRect();
      const { top, bottom } = band(root);
      return rect.bottom > top && rect.top < bottom;
    },
    [band, isPaginated],
  );

  /** "The first block fully in view" (pages: the page's first stop — the
   * rest of a split block when the page opens with it, as a forward turn
   * lands). `nearMiddle` (a step picking up with the "center" placement):
   * the block nearest the band's middle instead, so centering it never
   * jumps the reading backward. */
  const pickUp = useCallback(
    (list: readonly RenderedStop[], root: HTMLElement, nearMiddle = false): RenderedStop | null => {
      if (list.length === 0) return null;
      if (isPaginated()) return list[0]!;
      const { top, bottom } = band(root);
      if (nearMiddle) {
        const middle = (top + bottom) / 2;
        let best: RenderedStop | null = null;
        let bestDistance = Infinity;
        for (const r of list) {
          const rect = r.el.getBoundingClientRect();
          if (rect.bottom <= top || rect.top >= bottom) continue;
          const distance = Math.abs((rect.top + rect.bottom) / 2 - middle);
          if (distance < bestDistance) {
            best = r;
            bestDistance = distance;
          }
        }
        return best;
      }
      let partial: RenderedStop | null = null;
      for (const r of list) {
        const rect = r.el.getBoundingClientRect();
        if (rect.top >= top - 1 && rect.bottom <= bottom + 1) return r;
        if (partial === null && rect.bottom > top && rect.top < bottom) partial = r;
      }
      return partial;
    },
    [band, isPaginated],
  );

  const steppable = useCallback(
    (root: HTMLElement): RenderedStop[] => {
      const o = optionsRef.current;
      if (!o.article) return [];
      return steppableStops(renderedStops(root, stopModel(o.article)), {
        paginated: isPaginated(),
        spokenOnly: o.readAloudActive,
      });
    },
    [isPaginated],
  );

  /** The current block as rendered on this surface, or null. One page is
   * mounted, so a stop shows at most once — its start or its rest (the
   * split-block rule); the start-first pick is only a defensive fallback. */
  const locateCurrent = useCallback((): RenderedStop | null => {
    const o = optionsRef.current;
    const key = currentKeyRef.current;
    if (!o.article || !o.articleEl || key === null) return null;
    const model = stopModel(o.article);
    const stop = model.byKey.get(key);
    if (!stop) return null;
    const found = Array.from(
      o.articleEl.querySelectorAll<HTMLElement>(`[data-block-index="${stop.blockIndex}"]`),
    )
      .filter((el) => el.closest(".article-body-measurement") === null)
      .flatMap((el) => renderedStopsOf(el, model))
      .filter((r) => r.stop.key === key);
    return found.find((r) => !r.continuation) ?? found[0] ?? null;
  }, []);

  /** Scroll so `el` sits where the reader's placement puts it in the
   * visible band (its top wins when it is taller than the band). Instant —
   * the jump policy. */
  const keepInView = useCallback(
    (el: HTMLElement, root: HTMLElement) => {
      const dy = blockStepScrollDelta(
        el.getBoundingClientRect(),
        band(root),
        optionsRef.current.scrollPlacement,
      );
      if (dy !== 0) window.scrollBy({ top: dy, behavior: "auto" });
    },
    [band],
  );

  const land = useCallback(
    (r: RenderedStop, how: { focus: boolean; scroll: boolean; moveSpeech: boolean }) => {
      const o = optionsRef.current;
      currentKeyRef.current = r.stop.key;
      movesRef.current += 1;
      applyMarker(r.el);
      if (how.scroll && o.articleEl && !isPaginated()) keepInView(r.el, o.articleEl);
      if (how.focus) {
        r.el.focus({ preventScroll: true });
        ownFocusRef.current = document.activeElement === r.el;
      }
      if (how.moveSpeech && o.readAloudActive) {
        o.seekReadAloud(r.stop.start);
        // After this key's own listeners (the follower suspends on arrow
        // keys and on scrolls): the move was deliberate.
        requestAnimationFrame(() => optionsRef.current.reacquireFollow());
      }
    },
    [applyMarker, isPaginated, keepInView],
  );

  const turnOn = useCallback(
    (focus: boolean) => {
      const o = optionsRef.current;
      const root = o.articleEl;
      if (!o.article || !root) return;
      const list = steppable(root);
      // While read-aloud plays, start where the voice is.
      const spoken =
        o.readAloudActive && o.spokenRange && o.spokenRange.end > o.spokenRange.start
          ? stopAtOffset(stopModel(o.article), o.spokenRange.start)
          : null;
      const fromSpeech = spoken ? list.find((r) => r.stop.key === spoken.key) : undefined;
      const start = fromSpeech ?? pickUp(list, root);
      if (start) land(start, { focus, scroll: false, moveSpeech: false });
    },
    [steppable, pickUp, land],
  );

  const turnOff = useCallback(() => {
    const marked = markedElRef.current;
    // The place stays where it is: no scroll; focus drops back to the
    // reading context rather than resting on an unmarked block.
    if (marked && document.activeElement === marked) marked.blur();
    applyMarker(null);
    currentKeyRef.current = null;
    ownFocusRef.current = false;
  }, [applyMarker]);

  const step = useCallback(
    (direction: StepDirection) => {
      const o = optionsRef.current;
      const root = o.articleEl;
      if (!o.article || !root || turningRef.current) return;
      const paginated = isPaginated();
      const list = steppable(root);
      const key = currentKeyRef.current;
      const here = list.find((r) => r.stop.key === key);
      if (key === null || !here || !onScreen(here.el, root)) {
        // The current block is not on screen: pick up where the reader is.
        const start = pickUp(list, root, o.scrollPlacement === "center");
        if (start) land(start, { focus: true, scroll: true, moveSpeech: true });
        return;
      }
      const outcome = stepOutcome(list, key, direction, paginated);
      if (outcome.kind === "move") {
        land(list[outcome.index]!, { focus: true, scroll: true, moveSpeech: true });
        return;
      }
      if (outcome.kind === "stay") {
        // The reading's edge: re-apply the reader's placement.
        if (!paginated) keepInView(here.el, root);
        return;
      }
      const turn = o.turnRef.current;
      if (!turn) return;
      turningRef.current = true;
      void turn(outcome.direction === 1 ? "next" : "previous").then((committed) => {
        // Land once the new page is in the DOM (one frame after commit, the
        // PageTurnControls focus-handoff timing); a refused turn (the
        // reading's first or last page) leaves the current block alone.
        const settle = (attempt: number) => {
          const nowRoot = optionsRef.current.articleEl;
          if (!committed || !nowRoot) {
            turningRef.current = false;
            return;
          }
          const next = steppable(nowRoot);
          const index = landingIndex(next, outcome.direction);
          if (index === null && attempt < 2) {
            requestAnimationFrame(() => settle(attempt + 1));
            return;
          }
          turningRef.current = false;
          if (index !== null) {
            land(next[index]!, { focus: true, scroll: false, moveSpeech: true });
          }
        };
        requestAnimationFrame(() => settle(0));
      });
    },
    [isPaginated, steppable, onScreen, pickUp, land, keepInView],
  );

  // Keys: B (always, outside fields/dialogs), and while on the step keys
  // from the reading context.
  useEffect(() => {
    if (!article || !articleEl) return;
    const onKey = (event: KeyboardEvent) => {
      if (keyIsTaken(event)) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const key = event.key;
      if (key === "b" || key === "B") {
        if (event.repeat) return;
        const o = optionsRef.current;
        if (o.enabled) {
          turnOff();
          o.setEnabled(false);
          o.announce("Block stepping off.");
        } else {
          o.setEnabled(true);
          o.announce("Block stepping on.");
          turnOn(true);
        }
        return;
      }
      if (!optionsRef.current.enabled) return;
      const direction: StepDirection | null =
        key === "ArrowDown" || key === "j" || key === "J"
          ? 1
          : key === "ArrowUp" || key === "k" || key === "K"
            ? -1
            : null;
      if (direction === null) return;
      const target = event.target;
      const fromReading =
        target === document.body ||
        target === document.documentElement ||
        (target instanceof Element &&
          articleEl.contains(target) &&
          target.closest(OWNS_ARROWS) === null);
      if (!fromReading) return;
      event.preventDefault(); // the arrows no longer scroll natively
      step(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article, articleEl, step, turnOn, turnOff]);

  // The Settings toggle (or another tab's write) turning it on or off
  // without B: on shows the marker without taking focus from the dialog;
  // off clears it. The first render only records the state — a reading
  // opened with stepping on picks up on the first step.
  const prevEnabledRef = useRef(enabled);
  useEffect(() => {
    const prev = prevEnabledRef.current;
    prevEnabledRef.current = enabled;
    if (prev === enabled) return;
    if (!enabled) turnOff();
    else if (currentKeyRef.current === null) turnOn(false);
  }, [enabled, turnOn, turnOff]);

  // A plain click on a block moves the current block there.
  useEffect(() => {
    if (!article || !articleEl) return;
    const onClick = (event: MouseEvent) => {
      if (!optionsRef.current.enabled) return;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return; // a selection drag, not a click
      const target = event.target;
      if (!(target instanceof Element)) return;
      // Controls and marks keep their own click (links, the notice's Hide,
      // a highlight opening its panel).
      if (target.closest("a, button, input, textarea, select, summary, mark, [contenteditable]")) {
        return;
      }
      const r = renderedStopContaining(articleEl, stopModel(article), target);
      if (r) land(r, { focus: true, scroll: false, moveSpeech: true });
    };
    articleEl.addEventListener("click", onClick);
    return () => articleEl.removeEventListener("click", onClick);
  }, [article, articleEl, land]);

  // Focus ownership: any focus landing elsewhere means the reader moved on.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      ownFocusRef.current = event.target === markedElRef.current;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // Keep the marker on the current block as the surface re-renders: page
  // turns, mode switches, highlight marks, the return from the Correction
  // view. Coalesced to one pass per frame.
  useEffect(() => {
    if (!article || !articleEl) {
      // The reading surface is gone (loading, Correction view): drop the
      // element, keep the key — stepping resumes on return.
      applyMarker(null);
      return;
    }
    let raf: number | null = null;
    const reapply = () => {
      raf = null;
      if (!optionsRef.current.enabled || currentKeyRef.current === null) {
        applyMarker(null);
        return;
      }
      const wasOurs = ownFocusRef.current;
      const r = locateCurrent();
      applyMarker(r?.el ?? null);
      // The block element was replaced while it held focus (focus fell to
      // body): give focus back to its replacement.
      if (r && wasOurs && document.activeElement === document.body && r.el.isConnected) {
        r.el.focus({ preventScroll: true });
        ownFocusRef.current = document.activeElement === r.el;
      }
    };
    const schedule = () => {
      if (raf === null) raf = requestAnimationFrame(reapply);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(articleEl, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [article, articleEl, applyMarker, locateCurrent]);

  // Read-aloud: the marker follows the block being spoken. Focus follows
  // only when it was already on the current block (or resting on body) —
  // never pulled off the transport or any other control.
  const { spokenRange, readAloudActive } = options;
  useEffect(() => {
    if (!enabled || !readAloudActive || !article || !articleEl) return;
    if (!spokenRange || spokenRange.end <= spokenRange.start) return; // chunk sentinel
    const stop = stopAtOffset(stopModel(article), spokenRange.start);
    if (!stop || stop.key === currentKeyRef.current) return;
    const active = document.activeElement;
    const focusFollows =
      active === document.body || (active !== null && active === markedElRef.current);
    currentKeyRef.current = stop.key;
    movesRef.current += 1;
    const r = locateCurrent();
    applyMarker(r?.el ?? null);
    if (r && focusFollows) {
      r.el.focus({ preventScroll: true });
      ownFocusRef.current = document.activeElement === r.el;
    }
  }, [enabled, readAloudActive, spokenRange, article, articleEl, applyMarker, locateCurrent]);

  // Reset on an article swap: a key belongs to its reading article.
  useEffect(() => {
    currentKeyRef.current = null;
    ownFocusRef.current = false;
  }, [article?.id]);

  const targetRef = useRef<BlockStepTarget | null>(null);
  targetRef.current = {
    current: () => {
      const o = optionsRef.current;
      if (!o.enabled || !o.articleEl) return null;
      const r = locateCurrent();
      return r && onScreen(r.el, o.articleEl) ? r.stop : null;
    },
    selectText: () => {
      const o = optionsRef.current;
      if (!o.enabled || !o.articleEl) return false;
      const r = locateCurrent();
      if (!r || !onScreen(r.el, o.articleEl)) return false;
      return selectElementText(r.el);
    },
    moves: () => movesRef.current,
  };

  // Play from the rest of a split block starts at the block's START (on
  // the previous page): the current block is the whole block, as for the
  // highlight keys. Only a step or click DURING a session must never seek
  // speech back — and steps pass over the rest while speech is on.
  const playStartOffset = useCallback((): number | null => {
    const o = optionsRef.current;
    const root = o.articleEl;
    if (!o.enabled || !root || !o.article) return null;
    let r = locateCurrent();
    if (!r || !onScreen(r.el, root)) {
      // Off screen: pick up where the reader is (and mark it).
      r = pickUp(
        steppableStops(renderedStops(root, stopModel(o.article)), {
          paginated: isPaginated(),
          spokenOnly: true,
        }),
        root,
      );
      if (r) land(r, { focus: false, scroll: false, moveSpeech: false });
    }
    return r ? r.stop.start : null;
  }, [locateCurrent, onScreen, pickUp, isPaginated, land]);

  // While read-aloud is on, the marker belongs to the block being spoken: a
  // page turned to look ahead must not move speech.
  const landOnPageTop = useCallback((): boolean => {
    const o = optionsRef.current;
    if (!o.enabled || o.readAloudActive || !o.articleEl) return false;
    const first = steppable(o.articleEl)[0];
    if (!first) return false;
    land(first, { focus: true, scroll: false, moveSpeech: false });
    return true;
  }, [steppable, land]);

  const stopInView = useCallback((): BlockStop | null => {
    const o = optionsRef.current;
    if (!o.article || !o.articleEl) return null;
    const current = targetRef.current?.current();
    if (current) return current;
    const list = renderedStops(o.articleEl, stopModel(o.article));
    const starting = isPaginated() ? list.filter((r) => !r.continuation) : [];
    return pickUp(starting.length > 0 ? starting : list, o.articleEl)?.stop ?? null;
  }, [isPaginated, pickUp]);

  return { targetRef, playStartOffset, landOnPageTop, stopInView };
}

/** Select an element's visible text, first text node to last (endpoints in
 * text nodes — the capture's raw-offset walk resolves text positions). */
function selectElementText(el: HTMLElement): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let first: Text | null = null;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (text.data.trim().length === 0) continue;
    first ??= text;
    last = text;
  }
  const selection = window.getSelection();
  if (!first || !last || !selection) return false;
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.data.length);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}
