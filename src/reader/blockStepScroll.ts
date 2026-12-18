// src/reader/blockStepScroll.ts
// Where Block stepping (CONTEXT.md "Block stepping") puts the current block
// when a step in scrolling has to scroll the reading:
//   - "screenful" (the default): nothing moves while the block is fully in
//     view; a step off the bottom brings the new block in near the TOP of
//     the screen (a step off the top, near the BOTTOM), so the reader reads
//     on through a fresh screenful instead of nudging line by line.
//   - "center": every step scrolls the current block to the middle of the
//     screen, so the eye stays in one place.
// The one place an absent setting is interpreted; blockStepScrollDelta is
// the pure geometry useBlockStepping applies.
import type { BlockStepScroll } from "../content/schema";

export const DEFAULT_BLOCK_STEP_SCROLL: BlockStepScroll = "screenful";

export const BLOCK_STEP_SCROLL_OPTIONS: ReadonlyArray<{ id: BlockStepScroll; label: string }> = [
  { id: "screenful", label: "Scroll a screenful at a time" },
  { id: "center", label: "Keep the marked block in the middle" },
];

/** The stored choice, or the default when none is stored. */
export function blockStepScroll(stored: BlockStepScroll | undefined): BlockStepScroll {
  return stored ?? DEFAULT_BLOCK_STEP_SCROLL;
}

/** The gap kept between a block brought in by a screenful step and the
 * band's edge: a little of the passage just read stays in view. */
export function screenfulGapPx(bandHeight: number): number {
  return Math.max(0, Math.min(48, bandHeight * 0.08));
}

/**
 * How far to scroll (positive = down) so the block `rect` sits where
 * `placement` puts it in the visible band. A block taller than the band
 * always lands with its top on the band's top, so its start is read first.
 */
export function blockStepScrollDelta(
  rect: { top: number; bottom: number },
  band: { top: number; bottom: number },
  placement: BlockStepScroll,
): number {
  const bandHeight = band.bottom - band.top;
  const height = rect.bottom - rect.top;
  if (height >= bandHeight) return rect.top - band.top;
  if (placement === "center") {
    return Math.round((rect.top + rect.bottom) / 2 - (band.top + band.bottom) / 2);
  }
  // Fully in view: stay put.
  if (rect.top >= band.top && rect.bottom <= band.bottom) return 0;
  const gap = screenfulGapPx(bandHeight);
  // Too tall to keep the gap: its top on the band's top.
  if (height + gap >= bandHeight) return rect.top - band.top;
  // Off (or partly off) the bottom: bring it in near the top.
  if (rect.bottom > band.bottom) return Math.round(rect.top - (band.top + gap));
  // Off (or partly off) the top: bring it in near the bottom.
  if (rect.top < band.top) return Math.round(rect.bottom - (band.bottom - gap));
  return 0;
}
