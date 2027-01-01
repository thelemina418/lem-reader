// src/annotations/highlightRanges.ts
// Block↔highlight intersection + run-slice computation for the <mark> overlay.
//
// Given a paragraph's InlineRun[] (the renderer's run array), the block's
// article-global start offset, and the set of highlights that may intersect
// this block, produce an ordered list of run-slices: each slice is either a
// plain (un-highlighted) run group or a highlighted run group carrying its
// highlight id + note flag. The renderer (Plan 05-02) wraps each highlighted
// slice in <mark>.
//
// REUSE splitParagraphRuns — NEVER reimplement run slicing (Pitfall 4 /
// 05-RESEARCH.md "Don't Hand-Roll"): splitParagraphRuns already preserves
// inline marks across splits (a link run split mid-text becomes two link runs
// with the same href). This module orchestrates the slicing at highlight
// boundaries; it does not touch run internals.
//
// Cross-fragment intersection math (D5-16) mirrors fragmentRenderer.tsx
// resolveBlockSlice: intersect each highlight range with the block's
// article-global range and emit a slice for each intersection.
//
// Pure domain logic — no DOM, no React, no side effects. jsdom-safe.
import type { InlineRun } from "../content/types";
import type { TextPositionSelector } from "../content/normalizeText";
import type { HighlightColor } from "../content/schema";
import { graphemeClusters } from "../content/normalizeText";
import { inlineStreamGraphemeLength, splitParagraphRuns } from "../pagination/splitBlock";

/** A highlight intersecting a block, expressed for the slicer. */
export interface HighlightSliceEntry {
  id: string;
  position: TextPositionSelector;
  hasNote: boolean;
  /**
   * D5-02 tri-state (Plan 05-04). Drives the inline modifier:
   * confident → filled mark.highlight; ambiguous/orphan → dashed-outline
   * mark.highlight.unresolved (Pitfall 7 — never silent re-attach). Defaults
   * to "confident" so existing call sites that omit the field regress
   * nothing.
   */
  status?: "confident" | "ambiguous" | "orphan";
  /**
   * Issue #118 — the named color choice (visual organization only). Absent
   * on the synthetic spoken-marker entry; defaults to "default" at the
   * render site so existing call sites that omit the field regress nothing
   * (the `status ?? "confident"` discipline).
   */
  color?: HighlightColor;
  /**
   * Issue #196 — the record's custom color snapshot (strict hex, verbatim).
   * Present only on highlights carrying one; wins over `color` at the render
   * site (the `color-custom` modifier + the "Custom" label). Never
   * participates in the intersection math.
   */
  customColor?: string;
  /**
   * Issue #196 — the DERIVED readable tint (readableHighlightTint against
   * the active theme's surface + ink), computed once at the mapping site and
   * threaded verbatim so the pure renderers stay pure. The mark paints it
   * under --highlight-custom. Undefined when the entry carries no custom
   * color (or the mapping site had no theme bases — provider-less tests).
   */
  tint?: string;
  /** Set on a skipped section: which of the highlight's skips it is (skips.ts). */
  skip?: number;
  /** Set on a kept stretch after a skipped section: never the id carrier. */
  continuation?: true;
}

/** A run slice produced by sliceRunsForHighlights. */
export interface HighlightSlice {
  /** The InlineRun[] to render for this slice. */
  runs: InlineRun[];
  /** The owning highlight id, or null for an un-highlighted gap slice. */
  highlightId: string | null;
  /** Whether the owning highlight has an attached note (false for gaps). */
  hasNote: boolean;
  /**
   * The owning highlight's D5-02 status. Drives the inline modifier:
   * confident → filled mark.highlight; ambiguous/orphan → dashed-outline
   * mark.highlight.unresolved. "confident" for gap slices (no modifier).
   */
  status: "confident" | "ambiguous" | "orphan";
  /**
   * Issue #118 — the owning highlight's named color, threaded to the render
   * site for the `color-<name>` modifier class. Absent on gap slices and
   * when the owning entry omitted the field (render reads
   * `color ?? "default"`; "default" itself renders bare — no modifier).
   */
  color?: HighlightColor;
  /**
   * Issue #196 — the owning highlight's custom color snapshot + its derived
   * readable tint (both verbatim from the HighlightSliceEntry). The render
   * site keys the `color-custom` modifier + inline --highlight-custom style
   * off these; absent on gap slices and named-color highlights.
   */
  customColor?: string;
  tint?: string;
  /**
   * Phase 19 Plan 19-03 (Pitfall 2 — first-slice-only DOM id): true only on
   * the highlight's FIRST slice in document order — the one slice allowed to
   * carry `id="hl-<highlightId>"` (InlineRenderer stamps the id exactly when
   * this is true; `data-highlight-id` stays on EVERY slice). Set by the
   * slicer as `h.position.start >= blockGlobalStart`: a highlight's global
   * start lies within this block exactly when this block is the first it
   * touches (blocks are contiguous under the D-05 prefix-sum join, so a
   * start before this block implies an earlier block also intersects).
   *
   * PAGINATED entry-local callers must OVERRIDE this flag via a per-page
   * first-occurrence pass (Plan 19-04): entry-local coordinates start at 0,
   * so the slicer's comparison would mark EVERY fully-covered entry. Until
   * 19-04 lands, the paginated path keeps ids on every mounted-page slice —
   * behavior identical to the pre-19-03 renderer (only one PageFragmentView
   * is mounted at a time; the residual duplicate case is a multi-block span
   * within one page, spec-green and documented in 19-03-SUMMARY).
   */
  isFirst?: boolean;
  /** Set when these runs are a skipped section of the highlight, not part of
   *  it: drawn with no fill, and never the highlight's mark. */
  skip?: number;
}

/** Whether a piece holds the highlight's first drawn words in its block. */
function startsHighlight(h: HighlightSliceEntry, blockGlobalStart: number): boolean {
  return h.skip === undefined && !h.continuation && h.position.start >= blockGlobalStart;
}

/**
 * Decoration-corrected norm origin of `runs` (issue #42): the stream offset
 * the piece's NORM stream actually starts at. See the walk comment in
 * sliceRunsForHighlights for the invariant; this helper is its one formula.
 */
function decorationOrigin(
  cursor: number,
  blockLen: number,
  runs: readonly InlineRun[],
  lang: string,
): number {
  return cursor + (blockLen - cursor) - inlineStreamGraphemeLength(runs, lang);
}

/**
 * Slice a paragraph's InlineRun[] at every highlight boundary intersecting
 * this block's article-global range.
 *
 * The block's range is `[blockGlobalStart, blockGlobalStart + blockLen)`
 * where `blockLen` is the D-05 stream length of the run array (Spike 0007 F2
 * reconciliation — inlineStreamGraphemeLength: the same coordinate highlight
 * positions are stored in, so the clamp is exact for multi-run/whitespace-y
 * content, not just clean single-run prose). Each highlight's article-global
 * [start, end) is intersected with the block range; the intra-block
 * intersection is then used as the slice boundary.
 *
 * Returns an ordered array of slices covering the full run array with no gaps
 * and no overlaps. Consecutive same-owner slices are NOT merged (the renderer
 * wraps each highlighted slice independently — D5-16 cross-fragment rendering
 * relies on per-slice <mark> elements).
 *
 * @param runs             The paragraph's InlineRun[] (the renderer's run array).
 * @param blockGlobalStart The block's article-global D-05 grapheme start offset.
 * @param highlights       Highlights that may intersect this block.
 * @param lang             BCP-47 locale for Intl.Segmenter grapheme walking.
 */
export function sliceRunsForHighlights(
  runs: readonly InlineRun[],
  blockGlobalStart: number,
  highlights: readonly HighlightSliceEntry[],
  lang: string,
): HighlightSlice[] {
  const blockLen = inlineStreamGraphemeLength(runs, lang);

  // Compute intra-block intersections (D5-16 intersection math). isFirst
  // flags the slice that carries the DOM id (Pitfall 2 — the block containing the highlight's global
  // start is the block it first touches in document order).
  const intersections: {
    start: number;
    end: number;
    id: string;
    hasNote: boolean;
    status: "confident" | "ambiguous" | "orphan";
    color?: HighlightColor;
    customColor?: string;
    tint?: string;
    skip?: number;
    isFirst: boolean;
  }[] = [];
  for (const h of highlights) {
    const interStart = Math.max(0, h.position.start - blockGlobalStart);
    const interEnd = Math.min(blockLen, h.position.end - blockGlobalStart);
    if (interStart < interEnd) {
      intersections.push({
        start: interStart,
        end: interEnd,
        id: h.id,
        hasNote: h.hasNote,
        status: h.status ?? "confident",
        color: h.color,
        customColor: h.customColor,
        tint: h.tint,
        skip: h.skip,
        isFirst: startsHighlight(h, blockGlobalStart),
      });
    }
  }

  // No intersections → a single un-highlighted slice over the full run array.
  if (intersections.length === 0) {
    return [{ runs: [...runs], highlightId: null, hasNote: false, status: "confident" }];
  }

  // Sort by start offset so the walk is monotonic. (Stable enough for
  // disjoint highlights — D5-13 forbids overlapping highlights, so no two
  // intersections share a start within a single block.)
  intersections.sort((a, b) => a.start - b.start);

  // Issue #42 — the decoration measure (stated once here; the walk applies
  // it via the decorationOrigin helper below). Each splitParagraphRuns cut
  // leaves the AFTER piece carrying raw leading whitespace that
  // normalizeRunText TRIMS away ("Spoken| word here." → after =
  // " word here.", norm = "word here."). The piece's norm stream therefore
  // sits `d` graphemes AHEAD of the block stream cursor — walking
  // subsequent intersections with raw stream offsets drifts every boundary
  // by the accumulated decoration (the next highlight's mark rendered
  // "ord " instead of "word" whenever another highlight preceded it in the
  // same block). The fix measures the decoration before every cut:
  //   d      = remaining stream − currentRuns' norm length
  //   origin = cursor + d  (currentRuns' norm == stream[origin..])
  // and expresses each gap/marked length in the PIECE's norm coordinates,
  // which splitParagraphRuns honors exactly (before covers norm
  // [0, splitAtGrapheme)). Raw text still partitions exactly — the pieces
  // concatenate to the input's raw text — so reading order and marks
  // survive unchanged; only the slice BOUNDARIES become exact.
  const slices: HighlightSlice[] = [];
  let cursor = 0; // stream offset of currentRuns' NORM origin (decoration-corrected)
  let currentRuns: InlineRun[] = [...runs];

  for (const inter of intersections) {
    // Gap before this intersection: [gapOrigin, inter.start) in stream
    // coords, cut in the piece's own norm coordinates. One measure per
    // phase — the gap cut changes currentRuns, so the intersection cut
    // re-measures against the post-gap piece.
    const gapOrigin = decorationOrigin(cursor, blockLen, currentRuns, lang);
    if (inter.start > gapOrigin) {
      const split = splitParagraphRuns(currentRuns, inter.start - gapOrigin, lang);
      if (split.before.length > 0) {
        slices.push({
          runs: split.before,
          highlightId: null,
          hasNote: false,
          status: "confident",
        });
      }
      currentRuns = split.after;
      cursor = inter.start;
    }
    // The intersection itself: [inter.start, inter.end) → highlighted
    // slice, cut in the (post-gap) piece's norm coordinates.
    const interLen = inter.end - decorationOrigin(cursor, blockLen, currentRuns, lang);
    const split = splitParagraphRuns(currentRuns, interLen, lang);
    if (split.before.length > 0) {
      slices.push({
        runs: split.before,
        highlightId: inter.id,
        hasNote: inter.hasNote,
        status: inter.status,
        color: inter.color,
        customColor: inter.customColor,
        tint: inter.tint,
        isFirst: inter.isFirst,
        ...(inter.skip !== undefined ? { skip: inter.skip } : {}),
      });
    }
    currentRuns = split.after;
    cursor = inter.end;
  }

  // Trailing un-highlighted slice for the remainder of the run array.
  if (currentRuns.length > 0) {
    slices.push({
      runs: currentRuns,
      highlightId: null,
      hasNote: false,
      status: "confident",
    });
  }

  return slices;
}

// ── Code-block interiors (Plan 19-03 — D19-01 render coverage) ───────────────

/** A verbatim-source segment produced by sliceCodeForHighlights. */
export interface CodeSegment {
  /** The verbatim source text of this segment (grapheme-cluster-sliced). */
  text: string;
  /** The owning highlight entry, or null for an un-highlighted gap segment. */
  entry: HighlightSliceEntry | null;
  /**
   * Pitfall 2 (first-slice-only DOM id): true only on the segment that is
   * the highlight's first in document order — the DOM id carrier, exactly
   * the HighlightSlice.isFirst rule (`h.position.start >= blockGlobalStart`).
   * Absent on gap segments.
   */
  isFirst?: boolean;
}

/**
 * Segment a code-block's VERBATIM source at every highlight boundary
 * intersecting the block's article-global range (Plan 19-03 — the code
 * companion to sliceRunsForHighlights).
 *
 * Coordinate note (D-05 substrate): code text is verbatim in blockText
 * (whitespace NOT collapsed — it IS readable text), so the raw source string
 * equals its normalized contribution: raw == norm and NO whitespace-collapse
 * alignment is needed. Offsets are grapheme-cluster ordinals over the
 * source, intersected per highlight against
 * `[blockGlobalStart, blockGlobalStart + graphemes(source).length)`.
 *
 * Pure segmentation: an ordered array of `{ text, entry }` segments whose
 * texts concatenate to EXACTLY the source (whitespace/newlines preserved —
 * the caller renders them as React text children). Gap segments carry
 * `entry: null`; highlighted segments carry the owning HighlightSliceEntry
 * plus the Pitfall 2 isFirst flag on the highlight's first segment.
 *
 * Pure domain logic — no DOM, no React, no side effects. jsdom-safe.
 */
export function sliceCodeForHighlights(
  source: string,
  blockGlobalStart: number,
  highlights: readonly HighlightSliceEntry[],
  lang: string,
): CodeSegment[] {
  // Fast path: no highlights at all → one whole-source segment (byte-
  // identical text — zero clustering work).
  if (highlights.length === 0) {
    return [{ text: source, entry: null }];
  }
  const clusters = graphemeClusters(source, lang);
  const total = clusters.length;

  const intersections: {
    start: number;
    end: number;
    entry: HighlightSliceEntry;
  }[] = [];
  for (const h of highlights) {
    const interStart = Math.max(0, h.position.start - blockGlobalStart);
    const interEnd = Math.min(total, h.position.end - blockGlobalStart);
    if (interStart < interEnd) {
      intersections.push({ start: interStart, end: interEnd, entry: h });
    }
  }
  if (intersections.length === 0) {
    return [{ text: source, entry: null }];
  }
  intersections.sort((a, b) => a.start - b.start);

  const segments: CodeSegment[] = [];
  let cursor = 0;
  for (const inter of intersections) {
    if (inter.start > cursor) {
      segments.push({ text: clusters.slice(cursor, inter.start).join(""), entry: null });
      cursor = inter.start;
    }
    segments.push({
      text: clusters.slice(inter.start, inter.end).join(""),
      entry: inter.entry,
      isFirst: startsHighlight(inter.entry, blockGlobalStart),
    });
    cursor = inter.end;
  }
  if (cursor < total) {
    segments.push({ text: clusters.slice(cursor, total).join(""), entry: null });
  }
  return segments;
}
