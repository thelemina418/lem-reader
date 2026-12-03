// src/reader/annotations/marginNoteLayout.ts
// Issue #127 — the decision math for margin notes (CONTEXT.md "Margin
// note"): a highlight's note shown read-only in the inline-end margin beside
// its passage. Pure — all geometry is passed in, so the rules are unit-
// testable without a layout engine; MarginNotes.tsx reads the DOM and feeds
// these.
//
//   - Where: the inline-end band beside the visible reading column, the
//     SAME band the note editor's gutter placement uses (so the editor opens
//     in the note's place). Narrower than NOTE_EDITOR_MIN_GUTTER_WIDTH →
//     nothing at all (no fallback above, below or into a sheet).
//   - Stacking: notes line up with the top of their highlight and stack
//     downward in reading order, never overlapping. With a page bottom
//     (paginated mode) a note that would spill off the page shrinks to a
//     one-line preview, and is left out when even that does not fit — it is
//     never carried onto another page.
import {
  NOTE_EDITOR_EDGE_GUTTER,
  NOTE_EDITOR_MIN_GUTTER_WIDTH,
  NOTE_EDITOR_PREFERRED_WIDTH,
  type ViewportRect,
} from "./notePlacement";

/** Space between stacked notes. */
export const MARGIN_NOTE_GAP = 8;

export interface MarginNoteGutter {
  left: number;
  width: number;
}

/** The inline-end margin band, or null when there is no room for notes. */
export function marginNoteGutter(
  columnRect: DOMRect | null,
  viewportRect: ViewportRect,
): MarginNoteGutter | null {
  if (columnRect === null) return null;
  const edge = NOTE_EDITOR_EDGE_GUTTER;
  const left = columnRect.right + edge;
  const band = viewportRect.left + viewportRect.width - edge - left;
  if (band < NOTE_EDITOR_MIN_GUTTER_WIDTH) return null;
  return { left, width: Math.min(NOTE_EDITOR_PREFERRED_WIDTH, band) };
}

export interface MarginNoteMeasure {
  id: string;
  /** Top of the highlight's first visible line. */
  anchorTop: number;
  /** The note's height at its full (up to ~4 lines) length. */
  fullHeight: number;
  /** The note's height as a one-line preview. */
  compactHeight: number;
}

export interface MarginNoteSlot {
  id: string;
  top: number;
  anchorTop: number;
  compact: boolean;
  hidden: boolean;
}

/** Vertical bounds notes may occupy; `bottom` is null in scrolling mode. */
export interface MarginNoteBounds {
  top: number;
  bottom: number | null;
}

/** Stack notes (given in reading order) so none overlaps. */
export function stackMarginNotes(
  notes: readonly MarginNoteMeasure[],
  bounds: MarginNoteBounds,
  gap: number = MARGIN_NOTE_GAP,
): MarginNoteSlot[] {
  let cursor = bounds.top;
  return notes.map((note) => {
    const top = Math.max(note.anchorTop, cursor);
    let height = note.fullHeight;
    let compact = false;
    if (bounds.bottom !== null && top + height > bounds.bottom) {
      height = note.compactHeight;
      compact = true;
      if (top + height > bounds.bottom) {
        return { id: note.id, top, anchorTop: note.anchorTop, compact, hidden: true };
      }
    }
    cursor = top + height + gap;
    return { id: note.id, top, anchorTop: note.anchorTop, compact, hidden: false };
  });
}
