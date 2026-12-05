import type { StructuredTextItem } from "unpdf";
/** Every reading-order number lives here, separately from the 11-06
 * `PDF_THRESHOLDS` (whose calibrated snapshot the replay pins): these are
 * calibrated against the column corpus and pinned by their own record
 * (`docs/pdf-calibration.md`). */
export declare const PDF_READING_ORDER_THRESHOLDS: {
    /** y-tolerance for binning items into rows, × the page's modal line delta
     * (the same value assembly uses — `PDF_THRESHOLDS.bandYToleranceRatio`). */
    readonly bandYToleranceRatio: 0.3;
    /** a row breaks into separate fragments where the x-gap between items
     * exceeds this × the smaller of the two items' font sizes. */
    readonly fragmentGapEm: 1;
    /** a gutter (a full-height vertical gap) is at least this × the page's
     * modal font size wide. */
    readonly minGutterEm: 1;
    /** a horizontal gap splits a region only when it is at least this × the
     * page's modal line delta tall. */
    readonly minSliceGapLines: 0.4;
    /** each side of a gutter must hold at least this share of the region's
     * characters to be a column — unless its rows stand on their own (see
     * rowAlignedRatio). */
    readonly columnTextShare: 0.15;
    /** a minor side whose rows share a baseline with the other side this often
     * is a table-like row structure (a résumé's right-aligned dates, a contents
     * page's page numbers): read row by row, never as a column. */
    readonly rowAlignedRatio: 0.6;
    /** a minor-side row sits ON a major-side row when their baselines are
     * within this many points (a row structure shares baselines exactly). */
    readonly rowBaselineTolerance: 0.5;
    /** a row structure's rows stand at least this × the line delta apart. */
    readonly rowStepLines: 1.5;
    /** a single letter this many times the page's modal font size, beside the
     * first lines of a paragraph, is a drop cap: it joins its paragraph's
     * first line. */
    readonly dropCapRatio: 2.5;
    /** type this many times the page's modal font size is display type (a
     * headline) for the headline-first rule. */
    readonly displayRatio: 1.5;
    /** a page this much wider than tall is a two-page spread. */
    readonly spreadAspectRatio: 1.2;
    /** a fragment of at least this many characters is running text — the
     * only kind whose overlap or side-by-side placement makes a page
     * uncertain (equation scripts, note marks, list labels never do). */
    readonly textFragmentChars: 12;
    /** side-by-side running text breaking at the same x on this many rows,
     * with no clean gutter, is two streams the cut could not separate. */
    readonly interleavedRows: 3;
    /** two fragments overlapping by this share of the smaller one's area is
     * text set over text — an uncertain page. */
    readonly overlapShare: 0.3;
};
export interface PageGeometry {
    width: number;
    height: number;
}
export interface PageReadingOrder {
    /** The page's items grouped into regions, in reading order. A single
     * region means plain top-to-bottom order (the pre-ADR-0016 behavior). */
    regions: StructuredTextItem[][];
    /** The rebuild is unsure of this page's order (flagged, never refused). */
    uncertain: boolean;
    /** Why the page is uncertain (diagnostics for calibration; never shown). */
    reasons: string[];
}
/**
 * orderPage — one page's reading order. `items` are the page's real
 * (non-whitespace) items after furniture stripping; `geometry` is the page
 * size (needed to find a spread's fold). A page with no column structure
 * comes back as ONE region holding every item — exactly the pre-ADR-0016
 * top-to-bottom reading.
 */
export declare function orderPage(items: StructuredTextItem[], geometry?: PageGeometry): PageReadingOrder;
