// src/pagination/widowRules.ts
// Pure widow/orphan helpers (D4-03 + D4-04). Pure arithmetic over the
// LineBox[] produced by src/pagination/lineBoxes.ts — NO React, NO DOM
// reads, NO side effects. Mirrors src/settings/applyTheme.ts module
// discipline: header comment citing locked decisions, named exported
// constants, single-purpose pure functions.
//
// D4-03 (heading widow): a heading at the bottom of a page must keep at
// least the first HEADING_WIDOW_LINES (=2) lines of the following block
// on the same page; otherwise the heading moves to the next page (so a
// heading never sits orphaned at the page bottom with its first paragraph
// starting on the next page — the booklike calm D4-01 promises). The
// orchestrator applies it with its own split geometry (issue #214), so only
// the constant lives here.
//
// D4-04 (line widow/orphan): when a splitting-kind block (paragraph +
// container kinds + code blocks per D4-02) breaks across a page boundary, both sides
// keep at least SPLIT_WIDOW_LINES (=2) lines when the block has enough
// lines to support the rule. This prevents a single widow line at the
// bottom of one page or a single orphan line at the top of the next.
//
// These helpers are consultative: they return adjusted split indices /
// move-vs-keep decisions. The orchestrator (src/pagination/fragment.ts)
// decides whether to honor them given the global page budget.

import type { LineBox } from "./types";

/**
 * D4-03 heading widow: a heading keeps this many lines of the block that
 * follows it on the same page, else the heading moves to the next page.
 */
export const HEADING_WIDOW_LINES = 2;

/**
 * D4-04 line widow/orphan: minimum number of lines retained on each side
 * of an intra-block page break, when the block has at least 2x this many
 * lines to split.
 */
export const SPLIT_WIDOW_LINES = 2;

/**
 * D4-04 — adjust a candidate line-split index to keep at least
 * SPLIT_WIDOW_LINES lines on each side of the boundary.
 *
 * `candidateSplitIdx` is the line index where the split would naturally
 * fall (lines [0, candidateSplitIdx) stay on the current page; lines
 * [candidateSplitIdx, length) move to the next page).
 *
 * Returns an adjusted index in the range
 *   [SPLIT_WIDOW_LINES, length - SPLIT_WIDOW_LINES]
 * when the block has at least `2 * SPLIT_WIDOW_LINES` lines.
 *
 * If the block is too short to support the rule (fewer than
 * `2 * SPLIT_WIDOW_LINES` lines), the candidate is returned UNCHANGED so
 * the caller can detect the unsplittable case (e.g. by comparing the
 * returned index against the block length / 0 and falling back to a
 * whole-block move). This keeps the helper total + deterministic.
 */
export function applyLineWidowOrphan(
  blockLineBoxes: readonly LineBox[],
  candidateSplitIdx: number,
): number {
  const total = blockLineBoxes.length;
  // Block too short to split under the 2/2 rule — return candidate as-is;
  // caller treats the block as atomic for this pass.
  if (total < 2 * SPLIT_WIDOW_LINES) return candidateSplitIdx;
  // Orphan guard: keep at least SPLIT_WIDOW_LINES lines BEFORE the split.
  let adjusted = Math.max(candidateSplitIdx, SPLIT_WIDOW_LINES);
  // Widow guard: keep at least SPLIT_WIDOW_LINES lines AFTER the split.
  adjusted = Math.min(adjusted, total - SPLIT_WIDOW_LINES);
  return adjusted;
}
