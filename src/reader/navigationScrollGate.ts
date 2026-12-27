// src/reader/navigationScrollGate.ts
// Issue #246 / issue #296 — tells a navigation scroll (End/Home, a jump, a
// restore, a reflow) from reading. While the gate is armed, scrolling proves
// nothing was read. It opens after QUIET_MS without a navigation scroll.
//
// The quiet is counted in frames the page really drew, not on the clock: a
// busy page can stall mid-glide for longer than QUIET_MS, and on the clock
// that stall looked like the end of the glide — the rest of it then counted
// as reading and finished a chapter the reader only passed. One frame adds at
// most MAX_FRAME_MS, so a stall adds one frame's worth.
export const QUIET_MS = 250;
export const MAX_FRAME_MS = 50;

export interface NavigationScrollGate {
  /** A navigation scroll starts or continues: (re)start the quiet count. */
  arm: () => void;
  /** Fresh reading input: open at once. Also the unmount cleanup. */
  release: () => void;
  isArmed: () => boolean;
}

export function createNavigationScrollGate(): NavigationScrollGate {
  let frame: number | null = null;
  let quiet = 0;
  let last = 0;
  const tick = (now: number) => {
    quiet += Math.min(Math.max(now - last, 0), MAX_FRAME_MS);
    last = now;
    frame = quiet >= QUIET_MS ? null : requestAnimationFrame(tick);
  };
  return {
    arm: () => {
      quiet = 0;
      if (frame !== null) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    },
    release: () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    },
    isArmed: () => frame !== null,
  };
}
