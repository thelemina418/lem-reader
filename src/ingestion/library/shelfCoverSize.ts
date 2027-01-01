// src/ingestion/library/shelfCoverSize.ts
// Issue #244 (CONTEXT.md "Shelf") — the size of the shelf's covers on this
// device, chosen from five steps with the slider in the Books section
// header. The one place an absent setting is interpreted: no stored step
// reads as the middle one, the size the shelf shipped with.
//
// Each step is a cover width: the shelf's widest cover, set on the shelf as
// its --shelf-cover custom property (app.css derives the grid from it).
// 2.5rem apart; the smallest still puts three covers in a row on a 375px
// phone, and its typeset cover keeps the 12px floor of BookCover's type;
// the largest stays a book-sized cover at 1280px and fits a 320px screen.
import { SHELF_COVER_SIZES, type ShelfCoverSize } from "../../content/schema";

export const DEFAULT_SHELF_COVER_SIZE: ShelfCoverSize = 3;
export const SHELF_COVER_SIZE_MIN = SHELF_COVER_SIZES[0];
export const SHELF_COVER_SIZE_MAX = SHELF_COVER_SIZES[SHELF_COVER_SIZES.length - 1];

const STEPS: Record<ShelfCoverSize, { widthRem: number; label: string }> = {
  1: { widthRem: 5.5, label: "Smallest" },
  2: { widthRem: 8, label: "Small" },
  3: { widthRem: 10.5, label: "Medium" },
  4: { widthRem: 13, label: "Large" },
  5: { widthRem: 16, label: "Largest" },
};

/** The stored step, or the default when none is stored. */
export function shelfCoverSize(stored: ShelfCoverSize | undefined): ShelfCoverSize {
  return stored ?? DEFAULT_SHELF_COVER_SIZE;
}

/** The step's cover width, as the shelf's --shelf-cover value. */
export function shelfCoverWidth(size: ShelfCoverSize): string {
  return `${STEPS[size].widthRem}rem`;
}

/** The step's name, for the slider's aria-valuetext. */
export function shelfCoverSizeLabel(size: ShelfCoverSize): string {
  return STEPS[size].label;
}

/** A slider value as a step, or null when it is not one. */
export function toShelfCoverSize(value: number): ShelfCoverSize | null {
  return SHELF_COVER_SIZES.find((size) => size === value) ?? null;
}
