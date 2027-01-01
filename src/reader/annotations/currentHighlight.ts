// src/reader/annotations/currentHighlight.ts
// Issue #261 — the Current highlight (CONTEXT.md): the one highlight the
// reader's attention is on outside the annotation panel. N with nothing
// selected opens its annotation panel with the note ready to write.
//
// It is one of: the highlight just made (any creation path), the highlight
// that highlight stepping landed on, or the highlight on Block stepping's
// current block. It lasts until the reader does something else — a new
// selection, a page turn (in scrolling, the highlight leaving the screen), a
// block or highlight step, another creation, or opening any panel. No timer.
//
// The pure half lives here (unit-tested); useSelectionToolbar owns the
// event wiring and the DOM reads.

/**
 * The last thing that happened to the current highlight, stamped with Block
 * stepping's move count at that moment. A block step (the count moving on)
 * supersedes it, handing the current highlight to the new current block.
 *   - `highlight` — a creation or a highlight step put attention on `id`.
 *   - `ended` — the reader did something else; nothing is current until the
 *     next creation or step (block steps included).
 *   - null — nothing yet: the current block's highlight, if any, is current.
 */
export type CurrentHighlightMark =
  | { readonly kind: "highlight"; readonly id: string; readonly blockMoves: number }
  | { readonly kind: "ended"; readonly blockMoves: number }
  | null;

export interface CurrentHighlightContext {
  /** Block stepping's move count now (0 when there is no Block stepping). */
  blockMoves: number;
  /** The highlight is still there, placed, and on the reader's screen. */
  isLive: (id: string) => boolean;
  /** The highlight on the current block, or null (read only when needed). */
  blockHighlightId: () => string | null;
}

/** The current highlight's id, or null when there is none. A mark whose
 * highlight is gone or has left the screen is no current highlight at all:
 * the current block's highlight does not stand in for it until the next
 * block step. */
export function resolveCurrentHighlight(
  mark: CurrentHighlightMark,
  context: CurrentHighlightContext,
): string | null {
  if (mark !== null && mark.blockMoves === context.blockMoves) {
    return mark.kind === "highlight" && context.isLive(mark.id) ? mark.id : null;
  }
  const onBlock = context.blockHighlightId();
  return onBlock !== null && context.isLive(onBlock) ? onBlock : null;
}

/** A placed highlight's extent (null start/end: not placed in the reading). */
export interface PlacedHighlight {
  id: string;
  start: number | null;
  end: number | null;
}

/** The first highlight in reading order that covers part of `block`
 * ([start, end) grapheme offsets), or null. A block can carry several
 * highlights; the first is the one N reaches (the others stay one
 * highlight step away). */
export function highlightOnBlock(
  highlights: readonly PlacedHighlight[],
  block: { start: number; end: number },
): string | null {
  let best: { id: string; start: number } | null = null;
  for (const h of highlights) {
    if (h.start === null || h.end === null) continue;
    if (h.end <= block.start || h.start >= block.end) continue;
    if (best === null || h.start < best.start) best = { id: h.id, start: h.start };
  }
  return best?.id ?? null;
}

/** The highlight that covers ALL of `block`, or null (highlights never
 * overlap, so there is at most one). */
export function highlightCoveringBlock(
  highlights: readonly PlacedHighlight[],
  block: { start: number; end: number },
): string | null {
  if (block.end <= block.start) return null;
  return (
    highlights.find(
      (h) => h.start !== null && h.end !== null && h.start <= block.start && h.end >= block.end,
    )?.id ?? null
  );
}
