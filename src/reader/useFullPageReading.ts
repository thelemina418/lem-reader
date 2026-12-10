// src/reader/useFullPageReading.ts
// Issue #195 — Full-page reading (CONTEXT.md "Full-page reading"): one
// temporary state that hides the app header and, where the Fullscreen API
// exists, puts the document in browser fullscreen. Not a reading mode and
// not a stored setting: it lives in the mounted reader only, so leaving the
// article (or reloading) ends it — browsers require a fresh gesture for
// fullscreen anyway.
//
// The ONE state seam:
//   - enter: request fullscreen inside the reader's gesture; the header
//     hides when fullscreen lands (fullscreenchange, or the promise), or at
//     once when the API is missing (iPhone Safari) — and when the request
//     is refused (headless, permissions policy) the mode still starts and
//     only hides the header.
//   - leave: exit fullscreen if the mode holds it; the header returns on
//     the fullscreenchange. Leaving browser fullscreen by ANY route (Esc,
//     the browser's own UI) arrives as that same event and ends the mode.
//   - The state flip lands with flushSync inside the fullscreen event, so
//     the header's 48px and the fullscreen viewport change reach layout in
//     the same frame and the page repaginates once, not twice.
//
// Keys: F (plain, never from form fields or dialogs — the isFormField
// contract the M/C/D shortcuts share) enters and leaves. Escape follows the
// Escape ladder (CONTEXT.md): this is its LAST rung, taken only when nothing
// else wants the key — no dialog or popover open, and no listener (the
// selection toolbar's grace/selection/hold rungs, the correction type menu)
// called preventDefault. Browser fullscreen eats the first Escape itself;
// that exit arrives as fullscreenchange.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isFormField } from "./PageTurnControls";

/** The root attribute the CSS keys on (header hidden, --header-h: 0px). */
export const FULL_PAGE_ATTRIBUTE = "data-full-page";

export interface FullPageReading {
  active: boolean;
  /** Enter when out, leave when in — the header button and F share it. */
  toggle: () => void;
  /** Leave (the ✕ and Escape). No-op when not active. */
  leave: () => void;
}

interface Options {
  /** False while no article is mounted: F does nothing, the mode ends. */
  enabled: boolean;
  /**
   * Called synchronously before the header changes (enter or leave), while
   * the old geometry still stands, so the caller can capture the passage.
   */
  onBeforeChange: (entering: boolean) => void;
}

function fullscreenAvailable(): boolean {
  return (
    document.fullscreenEnabled === true &&
    typeof document.documentElement.requestFullscreen === "function"
  );
}

/** Is a layer above the page open — a dialog or a shown popover? */
function upperLayerOpen(): boolean {
  if (document.querySelector("dialog[open]")) return true;
  try {
    return document.querySelector(":popover-open") !== null;
  } catch {
    // An engine without :popover-open has no popovers to close either.
    return false;
  }
}

export function useFullPageReading({ enabled, onBeforeChange }: Options): FullPageReading {
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  // An enter waits for the fullscreen request to settle.
  const pendingEnterRef = useRef(false);
  // The mode entered browser fullscreen (so it exits it, and its exit ends
  // the mode). Fullscreen the reader entered some other way is not ours.
  const ownsFullscreenRef = useRef(false);
  // leave() already captured the passage before asking for the exit.
  const leavingRef = useRef(false);
  const onBeforeChangeRef = useRef(onBeforeChange);
  onBeforeChangeRef.current = onBeforeChange;

  const commit = useCallback((next: boolean) => {
    if (activeRef.current === next) return;
    activeRef.current = next;
    flushSync(() => setActive(next));
  }, []);

  const finishEnter = useCallback(() => {
    if (!pendingEnterRef.current) return;
    pendingEnterRef.current = false;
    commit(true);
  }, [commit]);

  const enter = useCallback(() => {
    if (activeRef.current || pendingEnterRef.current) return;
    onBeforeChangeRef.current(true);
    pendingEnterRef.current = true;
    if (!fullscreenAvailable()) {
      finishEnter();
      return;
    }
    let request: Promise<void>;
    try {
      request = document.documentElement.requestFullscreen({ navigationUI: "hide" });
    } catch {
      finishEnter();
      return;
    }
    request.then(
      () => {
        if (document.fullscreenElement) ownsFullscreenRef.current = true;
        finishEnter();
      },
      // Refused: the mode starts anyway and only hides the header.
      () => finishEnter(),
    );
  }, [finishEnter]);

  const leave = useCallback(() => {
    if (!activeRef.current) return;
    onBeforeChangeRef.current(false);
    if (ownsFullscreenRef.current && document.fullscreenElement) {
      // The header returns on the fullscreenchange that follows; a refused
      // exit ends the mode here instead.
      leavingRef.current = true;
      document.exitFullscreen().catch(() => {
        leavingRef.current = false;
        ownsFullscreenRef.current = false;
        commit(false);
      });
      return;
    }
    ownsFullscreenRef.current = false;
    commit(false);
  }, [commit]);

  const toggle = useCallback(() => {
    if (activeRef.current) leave();
    else enter();
  }, [enter, leave]);

  // Browser fullscreen changes: ours landing, or any route out of it.
  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) {
        if (pendingEnterRef.current) {
          ownsFullscreenRef.current = true;
          finishEnter();
        }
        return;
      }
      if (!ownsFullscreenRef.current) return;
      ownsFullscreenRef.current = false;
      const captured = leavingRef.current;
      leavingRef.current = false;
      if (!activeRef.current) return;
      // Left by the browser (Esc, its own UI): capture, then restore.
      if (!captured) onBeforeChangeRef.current(false);
      commit(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [commit, finishEnter]);

  // The root attribute: a layout effect, so the header leaves in the same
  // commit as the state (no painted frame with both geometries).
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (active) root.setAttribute(FULL_PAGE_ATTRIBUTE, "");
    else root.removeAttribute(FULL_PAGE_ATTRIBUTE);
  }, [active]);

  // The article going away ends the mode (it is never remembered).
  useEffect(() => {
    if (enabled) return;
    pendingEnterRef.current = false;
    if (!activeRef.current) return;
    activeRef.current = false;
    setActive(false);
    if (ownsFullscreenRef.current && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    ownsFullscreenRef.current = false;
  }, [enabled]);
  useEffect(
    () => () => {
      document.documentElement.removeAttribute(FULL_PAGE_ATTRIBUTE);
      pendingEnterRef.current = false;
      if (ownsFullscreenRef.current && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      ownsFullscreenRef.current = false;
    },
    [],
  );

  // F enters and leaves; Escape leaves as the ladder's last rung.
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isFormField(event.target)) return;
      if (event.key === "f" || event.key === "F") {
        // A held key toggles once, never flickers in and out.
        if (!event.repeat) toggleRef.current();
        return;
      }
      if (event.key !== "Escape" || !activeRef.current) return;
      if (event.defaultPrevented || upperLayerOpen()) return;
      // Other rungs may handle this same keydown in listeners registered
      // after this one (a mode switch remounts them). Decide once the
      // dispatch is over: a rung that acted called preventDefault.
      window.setTimeout(() => {
        if (event.defaultPrevented || !activeRef.current) return;
        leaveRef.current();
      }, 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);

  return { active, toggle, leave };
}
