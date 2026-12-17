// server/pdfHeadingTiers.ts
// Issue #190 — heading levels from display font tiers. The heading rules in
// pdfToBlocks decide WHETHER a line is a heading; this decides its level
// when the outline does not. Distinct display sizes rank into tiers, the
// largest tier → h2, the next → h3, and so on, bounded.
//
// These numbers are deliberately NOT in PDF_THRESHOLDS: they never change
// which blocks are headings, so they never move the calibration metric
// (kind + prefix agreement — docs/pdf-calibration.md). They change only
// the level a heading carries.

export const PDF_HEADING_TIERS = {
  /** Sizes within this fraction of a tier's largest size are one tier —
   * a producer's 14.3 pt and 14.28 pt are the same type style; distinct
   * heading styles differ by far more (14.3 / 11.96 ≈ 1.2). */
  sameTierRatio: 0.05,
  /** The deepest level a font tier assigns. Tiers beyond share it. */
  deepestLevel: 4,
} as const;

export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

/** One heading as the tiering sees it: its dominant font size, and the
 * level the outline gave it when a bookmark vouched for it. */
export interface TierHeading {
  fontSize: number;
  outlineLevel?: HeadingLevel;
}

/**
 * The level of each heading, from its font size; the result is parallel to
 * `headings`. A heading the outline levelled keeps its outline level — the
 * caller applies only the rest.
 *
 * Only a tier that recurs (two or more headings) is a level of the work's
 * structure. A one-off size — a title page, a lone display line — takes the
 * level of the nearest recurring tier larger than it, or h2 when none is:
 * ranking it would push every chapter under it a level down.
 *
 * When the outline levelled some headings, the tiers are anchored to it:
 * every level shifts by the most common gap between a bookmarked heading's
 * outline level and its tier's level, so an unbookmarked section set
 * smaller than the bookmarked chapters sits below them.
 */
export function levelsFromFontTiers(headings: readonly TierHeading[]): HeadingLevel[] {
  const sizes = headings.map((h) => h.fontSize);
  const distinct = [...new Set(sizes)].sort((a, b) => b - a);
  // Cluster descending sizes into tiers: a size starts a new tier when it
  // falls clearly below the current tier's largest size.
  const tierOf = new Map<number, number>();
  let tier = -1;
  let tierTop = Infinity;
  for (const size of distinct) {
    if (size < tierTop * (1 - PDF_HEADING_TIERS.sameTierRatio)) {
      tier += 1;
      tierTop = size;
    }
    tierOf.set(size, tier);
  }
  const count = new Array<number>(tier + 1).fill(0);
  for (const size of sizes) count[tierOf.get(size)!]! += 1;

  // Walk the tiers largest first: each recurring tier takes the next level;
  // a one-off tier shares the level of the recurring tier above it.
  const levelOfTier: number[] = [];
  let recurring = 0;
  for (const [t, n] of count.entries()) {
    if (n >= 2) recurring += 1;
    levelOfTier[t] = 2 + Math.max(0, recurring - 1);
  }
  const tierLevels = sizes.map((size) =>
    Math.min(PDF_HEADING_TIERS.deepestLevel, levelOfTier[tierOf.get(size)!]!),
  );

  // Anchor to the outline: the modal gap, ties to the smaller shift.
  const gaps = new Map<number, number>();
  headings.forEach((h, i) => {
    if (h.outlineLevel === undefined) return;
    const gap = h.outlineLevel - tierLevels[i]!;
    gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
  });
  let shift = 0;
  let best = 0;
  for (const [gap, n] of gaps) {
    if (n > best || (n === best && Math.abs(gap) < Math.abs(shift))) {
      shift = gap;
      best = n;
    }
  }
  return tierLevels.map((level) => Math.max(2, Math.min(6, level + shift)) as HeadingLevel);
}
