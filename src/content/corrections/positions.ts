// src/content/corrections/positions.ts
// Spec #68 / issue #71 — carrying a reading position from one substrate to
// another (original ↔ corrected, or one set of corrections to the next),
// by the text that follows it. The same rule Reprocessing uses for a new
// revision (reprocessStore.carryPosition): finished stays finished (carried
// to the target's main-text end), the very start stays the start, anything
// else re-matches a 48-grapheme forward quote and only a confident match
// moves it. Pure.

import {
  deriveQuoteSelector,
  graphemeLength,
  mainTextLength,
  resolveQuoteSelector,
  type TextQuoteSelector,
} from "../normalizeText";
import { fromLegacyEndPin, inNotesOffset, isFinishedOffset } from "../../reader/readingPosition";
import type { CanonicalArticle } from "../types";
import { applyCorrections } from "./engine";
import { isSameOriginal, isSameText } from "../sameText";
import type { Correction } from "../schema";

const QUOTE_LENGTH = 48;

/** Is `offset` a finished position in `from` (its main text read to the
 * end, the legacy notes-end pin included)? */
export function isFinishedPosition(from: CanonicalArticle, offset: number): boolean {
  const mainEnd = mainTextLength(from);
  const saveOffset = fromLegacyEndPin(offset, mainEnd, graphemeLength(from));
  return !inNotesOffset(saveOffset, mainEnd) && isFinishedOffset(saveOffset, mainEnd);
}

/** The text that follows `offset` in `from`, as the quote that finds it
 * again elsewhere; null at the very end. */
export function forwardQuote(from: CanonicalArticle, offset: number): TextQuoteSelector | null {
  const total = graphemeLength(from);
  const start = Math.min(offset, total);
  const end = Math.min(total, start + QUOTE_LENGTH);
  return end > start ? deriveQuoteSelector(from, { start, end }) : null;
}

/** Carry `offset` (in `from`'s coordinates) into `to`; null when its text
 * can't be found confidently. */
export function carryOffset(
  from: CanonicalArticle,
  to: CanonicalArticle,
  offset: number,
): number | null {
  if (from === to) return offset;
  if (isFinishedPosition(from, offset)) return mainTextLength(to);
  if (offset === 0) return 0;
  const quote = forwardQuote(from, offset);
  if (quote === null) return Math.min(offset, graphemeLength(to));
  const total = graphemeLength(from);
  const start = Math.min(offset, total);
  const end = Math.min(total, start + QUOTE_LENGTH);
  const resolved = resolveQuoteSelector(to, quote, { start, end });
  return typeof resolved === "string" ? null : resolved.start;
}

/**
 * A stored reading offset, expressed in the article being shown. Trusted
 * directly when it was saved against the same text; carried by quote when
 * it was saved against the uncorrected original (e.g. a position written by
 * Reprocessing or an import before corrections were applied); the top of
 * the article when it was saved against a different original altogether
 * (#144 — another device's ingest of the same address: its offsets name
 * other words, and a position carries no quote to re-match); otherwise the
 * best we can do is the stored offset clamped into the shown article.
 */
export function storedOffsetInShown(
  stored: {
    readonly graphemeOffset: number;
    readonly revision: number;
    readonly fingerprint?: string;
    readonly textId?: string;
  },
  original: CanonicalArticle,
  corrections: readonly Correction[],
): number {
  if (!isSameOriginal(stored, original)) return 0;
  const shown =
    corrections.length === 0 ? original : applyCorrections(original, corrections).article;
  if (isSameText(stored, shown)) return stored.graphemeOffset;
  if (isSameText(stored, original)) {
    const carried = carryOffset(original, shown, stored.graphemeOffset);
    if (carried !== null) return carried;
  }
  return Math.min(stored.graphemeOffset, graphemeLength(shown));
}
