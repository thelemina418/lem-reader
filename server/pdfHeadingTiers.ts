// server/pdfHeadingTiers.ts
// Issue #190 — heading levels from font tiers. The heading rules in
// pdfToBlocks decide WHETHER a line is a heading; this decides its level
// when the outline does not. Distinct heading sizes rank into tiers, the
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
  /** More recurring tiers than this are no hierarchy: the headings are set
   * to fit their space (a newspaper's headlines), not ranked, and all stay
   * h2. Set at the 2026-12-20 corpus replay: the newspaper recurs at 7
   * sizes, every book and paper at 4 or fewer. */
  maxRecurringTiers: 5,
} as const;

/** A body heading level. h1 is the article's title, rendered from
 * provenance, so a PDF body starts at h2. */
export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

/** Clamp a computed level into `HeadingLevel`'s range, or tighter. */
export function clampHeadingLevel(level: number, deepest: HeadingLevel = 6): HeadingLevel {
  return Math.max(2, Math.min(deepest, level)) as HeadingLevel;
}

/** One heading as the tiering sees it: its dominant font size, the page it
 * sits on, and the level the outline gave it when a bookmark vouched for it. */
export interface TierHeading {
  fontSize: number;
  pageIndex: number;
  outlineLevel?: HeadingLevel;
}

/** Cluster sizes into tiers, largest first: a size starts a new tier when
 * it falls clearly below the current tier's largest size. Returns each
 * size's tier index (0 = the largest). */
function tiersOf(sizes: readonly number[]): Map<number, number> {
  const tierOf = new Map<number, number>();
  let tier = -1;
  let tierTop = Infinity;
  for (const size of [...new Set(sizes)].sort((a, b) => b - a)) {
    if (size < tierTop * (1 - PDF_HEADING_TIERS.sameTierRatio)) {
      tier += 1;
      tierTop = size;
    }
    tierOf.set(size, tier);
  }
  return tierOf;
}

/** Each tier's level, largest tier first. A tier recurs when its headings
 * sit on two or more pages; each recurring tier takes the next level, and
 * any other tier shares the level of the recurring tier above it (h2 when
 * none is). Null when more tiers recur than a hierarchy has
 * (`maxRecurringTiers`). */
function tierLevels(
  headings: readonly TierHeading[],
  tierOf: Map<number, number>,
): number[] | null {
  const pages: Set<number>[] = [];
  for (const h of headings) {
    const tier = tierOf.get(h.fontSize)!;
    (pages[tier] ??= new Set()).add(h.pageIndex);
  }
  const levels: number[] = [];
  let recurring = 0;
  for (let tier = 0; tier < pages.length; tier += 1) {
    if ((pages[tier]?.size ?? 0) >= 2) recurring += 1;
    levels[tier] = 2 + Math.max(0, recurring - 1);
  }
  return recurring > PDF_HEADING_TIERS.maxRecurringTiers ? null : levels;
}

/** The shift that anchors font-tier levels to the outline: the most common
 * gap between a bookmarked heading's outline level and its tier level,
 * ties to the smaller shift. 0 without bookmarked headings. */
function outlineShift(headings: readonly TierHeading[], levels: readonly number[]): number {
  const gaps = new Map<number, number>();
  headings.forEach((h, i) => {
    if (h.outlineLevel === undefined) return;
    const gap = h.outlineLevel - levels[i]!;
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
  return shift;
}

/**
 * The level of each heading, from its font tier; `headings` come in
 * document order and the result is parallel to them. A heading the outline
 * levelled keeps its outline level — the caller applies only the rest.
 *
 * Only a tier that recurs across pages is a level of the work's structure.
 * A size seen on one page only — a title page, a lone display line — takes
 * the level of the nearest recurring tier larger than it, or h2 when none
 * is: ranking it would push every chapter under it a level down, and the
 * shallowest-level chapter fallback would then find no chapters but it.
 *
 * When the outline levelled some headings, the tiers are anchored to it:
 * every level shifts by the most common gap between a bookmarked heading's
 * outline level and its tier's level, so an unbookmarked section set
 * smaller than the bookmarked chapters sits below them. An outline that
 * levels sections with chapters is taken at its word.
 *
 * No level is skipped: a heading sits at most one level below the nearest
 * earlier heading of a larger tier, so a size used only outside the
 * chapters (front or back matter between the chapter and section sizes)
 * never sets the sections two levels under their chapter. Headings sized to fit their space rather
 * than ranked (`maxRecurringTiers`) all stay h2.
 */
export function levelsFromFontTiers(headings: readonly TierHeading[]): HeadingLevel[] {
  const tierOf = tiersOf(headings.map((h) => h.fontSize));
  const levelOfTier = tierLevels(headings, tierOf);
  if (levelOfTier === null) return headings.map(() => 2);
  const levels = headings.map((h) => levelOfTier[tierOf.get(h.fontSize)!]!);
  const shift = outlineShift(headings, levels);
  // Nest by relative depth: each heading sits one level below the nearest
  // earlier heading of a larger tier (h2 when none is), never deeper than
  // its tier says. Same-tier siblings therefore share a level.
  const open: { rank: number; level: number }[] = [];
  return headings.map((h, i) => {
    const rank = levels[i]! + shift;
    while (open.length > 0 && open[open.length - 1]!.rank >= rank) open.pop();
    const parent = open[open.length - 1]?.level ?? 1; // 1: the article's title
    const level =
      h.outlineLevel ??
      clampHeadingLevel(Math.min(rank, parent + 1), PDF_HEADING_TIERS.deepestLevel);
    open.push({ rank, level });
    return level;
  });
}
