// server/pdfReadingOrder.ts
// Issue #120 / ADR 0016 — PDF reading order rebuilt from page geometry.
//
// A PDF stores text in whatever order its producer wrote it, and a page's
// text sits in columns, boxes, and full-width elements. This module works
// out ONE page's reading order from where its text sits: it returns the
// page's items grouped into regions (a full-width element, a column, a box)
// in the order a reader meets them — down each column, then on to the next
// column or the next full-width element. `pdfToBlocks` assembles each
// region's lines in turn, so text is never woven across columns.
//
// The method is a recursive whitespace cut over line fragments (one visual
// row of one column):
//   1. A two-page spread (a landscape page) is split at the fold and the
//      left printed page is read before the right one.
//   2. A region with a full-height vertical gap in its text (a gutter) is
//      split into columns, read left to right. Columns are found from the
//      gaps between text, so a column that narrows around a photo — even a
//      round one — is still one column.
//   3. Otherwise the region is split top to bottom at its horizontal gaps,
//      and neighbouring slices that share a gutter are rejoined into one
//      column group (a paragraph break that happens to line up across two
//      columns never turns into a cross-column split).
//   4. A region with neither is a leaf, read top to bottom as before.
//
// Pages whose reading order this rebuild is unsure of — text set over other
// text, side-by-side text with no clean gutter between it, a spread headline
// crossing the fold — come back `uncertain`; the article is admitted flagged
// and the limit note names those pages (ADR 0016). Never a refusal.
//
// Pure — no pdfjs; hand-buildable items in tests.
import type { StructuredTextItem } from "unpdf";

/** Every reading-order number lives here, separately from the 11-06
 * `PDF_THRESHOLDS` (whose calibrated snapshot the replay pins): these are
 * calibrated against the column corpus and pinned by their own record
 * (`docs/pdf-calibration.md`). */
export const PDF_READING_ORDER_THRESHOLDS = {
  /** y-tolerance for binning items into rows, × the page's modal line delta
   * (the same value assembly uses — `PDF_THRESHOLDS.bandYToleranceRatio`). */
  bandYToleranceRatio: 0.3,
  /** a row breaks into separate fragments where the x-gap between items
   * exceeds this × the smaller of the two items' font sizes. */
  fragmentGapEm: 1,
  /** a gutter (a full-height vertical gap) is at least this × the page's
   * modal font size wide. */
  minGutterEm: 1,
  /** a horizontal gap splits a region only when it is at least this × the
   * page's modal line delta tall. */
  minSliceGapLines: 0.4,
  /** each side of a gutter must hold at least this share of the region's
   * characters to be a column — unless its rows stand on their own (see
   * rowAlignedRatio). */
  columnTextShare: 0.15,
  /** a minor side whose rows share a baseline with the other side this often
   * is a table-like row structure (a résumé's right-aligned dates, a contents
   * page's page numbers): read row by row, never as a column. */
  rowAlignedRatio: 0.6,
  /** a minor-side row sits ON a major-side row when their baselines are
   * within this many points (a row structure shares baselines exactly). */
  rowBaselineTolerance: 0.5,
  /** a row structure's rows stand at least this × the line delta apart. */
  rowStepLines: 1.5,
  /** a single letter this many times the page's modal font size, beside the
   * first lines of a paragraph, is a drop cap: it joins its paragraph's
   * first line. */
  dropCapRatio: 2.5,
  /** type this many times the page's modal font size is display type (a
   * headline) for the headline-first rule. */
  displayRatio: 1.5,
  /** a page this much wider than tall is a two-page spread. */
  spreadAspectRatio: 1.2,
  /** a fragment of at least this many characters is running text — the
   * only kind whose overlap or side-by-side placement makes a page
   * uncertain (equation scripts, note marks, list labels never do). */
  textFragmentChars: 12,
  /** side-by-side running text breaking at the same x on this many rows,
   * with no clean gutter, is two streams the cut could not separate. */
  interleavedRows: 3,
  /** right-aligned labels (a résumé's dates and places) beside running text
   * are this short: fewer non-space characters than this … */
  labelMaxChars: 24,
  /** … end flush right, their right edges within this × the page's modal
   * font size of each other … */
  labelFlushEm: 0.25,
  /** … and start ragged, their left edges spread at least this × the modal
   * font size (a column's lines share a left edge). */
  labelRaggedEm: 1,
  /** two fragments overlapping by this share of the smaller one's area is
   * text set over text — an uncertain page. */
  overlapShare: 0.3,
} as const;

const T = PDF_READING_ORDER_THRESHOLDS;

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

// ── Geometry helpers ─────────────────────────────────────────────────────────
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function nonWsChars(s: string): number {
  return s.replace(/\s+/g, "").length;
}

function modalFontSize(items: StructuredTextItem[]): number {
  const counts = new Map<number, number>();
  for (const it of items) {
    const key = round2(it.fontSize);
    counts.set(key, (counts.get(key) ?? 0) + Math.max(1, nonWsChars(it.str)));
  }
  let best = 0;
  let bestWeight = -1;
  for (const [size, weight] of counts) {
    if (weight > bestWeight) {
      best = size;
      bestWeight = weight;
    }
  }
  return best > 0 ? best : 12;
}

/** The modal baseline step between lines that start at the same x — a
 * column's line height. Measured per left edge because neighbouring columns
 * rarely share baselines: a whole-page y scan would read the small offset
 * between two columns' baselines as the line height. */
function modalLineDelta(items: StructuredTextItem[]): number {
  const byEdge = new Map<number, Set<number>>();
  for (const it of items) {
    const edge = Math.round(it.x);
    const ys = byEdge.get(edge) ?? new Set<number>();
    ys.add(round2(it.y));
    byEdge.set(edge, ys);
  }
  const counts = new Map<number, number>();
  for (const set of byEdge.values()) {
    const ys = [...set].sort((a, b) => b - a);
    for (let i = 1; i < ys.length; i++) {
      // Quarter-point bins: one column's steps drift by a hundredth
      // (11.95, 11.96) and must not split their vote.
      const delta = Math.round((ys[i - 1]! - ys[i]!) * 4) / 4;
      if (delta <= 0) continue;
      counts.set(delta, (counts.get(delta) ?? 0) + 1);
    }
  }
  let best = 0;
  let bestCount = 0;
  for (const [delta, count] of counts) {
    if (count > bestCount || (count === bestCount && delta > best)) {
      best = delta;
      bestCount = count;
    }
  }
  return best > 0 ? best : modalFontSize(items);
}

/** One visual row of one column: items on one baseline band, horizontally
 * contiguous. The unit the whitespace cuts move. y is PDF user space (UP). */
interface Fragment {
  items: StructuredTextItem[];
  minX: number;
  maxX: number;
  /** box bottom / top (y-up): baseline minus descent, baseline plus ascent. */
  bottom: number;
  top: number;
  baseline: number;
  chars: number;
}

function toFragments(items: StructuredTextItem[], bandTolerance: number): Fragment[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const bands: StructuredTextItem[][] = [];
  let bandY = Infinity;
  for (const it of sorted) {
    const band = bands[bands.length - 1];
    if (band && bandY - it.y <= bandTolerance) {
      band.push(it);
    } else {
      bands.push([it]);
      bandY = it.y;
    }
  }
  const fragments: Fragment[] = [];
  for (const band of bands) {
    const row = [...band].sort((a, b) => a.x - b.x);
    let current: StructuredTextItem[] = [];
    let maxX = -Infinity;
    const close = (): void => {
      if (current.length > 0) fragments.push(makeFragment(current));
      current = [];
      maxX = -Infinity;
    };
    for (const it of row) {
      const prev = current[current.length - 1];
      if (prev && it.x - maxX > T.fragmentGapEm * Math.min(prev.fontSize, it.fontSize)) close();
      current.push(it);
      maxX = Math.max(maxX, it.x + it.width);
    }
    close();
  }
  return fragments;
}

function makeFragment(items: StructuredTextItem[]): Fragment {
  let minX = Infinity;
  let maxX = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  let baseline = -Infinity;
  let chars = 0;
  for (const it of items) {
    minX = Math.min(minX, it.x);
    maxX = Math.max(maxX, it.x + it.width);
    bottom = Math.min(bottom, it.y - 0.2 * it.fontSize);
    top = Math.max(top, it.y + 0.8 * it.fontSize);
    baseline = Math.max(baseline, it.y);
    chars += nonWsChars(it.str);
  }
  return { items, minX, maxX, bottom, top, baseline, chars };
}

/** Empty intervals of a 1-D projection, at least `minWidth` wide, strictly
 * inside the covered extent (gaps that separate something from something). */
function projectionGaps(
  spans: Array<[number, number]>,
  minWidth: number,
): Array<{ from: number; to: number }> {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const gaps: Array<{ from: number; to: number }> = [];
  let reach = -Infinity;
  for (const [start, end] of sorted) {
    if (reach !== -Infinity && start - reach >= minWidth) gaps.push({ from: reach, to: start });
    reach = Math.max(reach, end);
  }
  return gaps;
}

// ── The whitespace cut ───────────────────────────────────────────────────────
interface CutContext {
  fontSize: number;
  lineDelta: number;
  bandTolerance: number;
  reasons: Set<string>;
}

/** The fragments either side of a vertical gap at x = `at`; `minor` is the
 * side with less text. */
function sidesOf(fragments: Fragment[], at: number) {
  const left = fragments.filter((f) => f.maxX <= at);
  const right = fragments.filter((f) => f.minX >= at);
  const leftChars = left.reduce((n, f) => n + f.chars, 0);
  const rightChars = right.reduce((n, f) => n + f.chars, 0);
  const [minor, major] = leftChars <= rightChars ? [left, right] : [right, left];
  return { left, right, minor, major, minorChars: Math.min(leftChars, rightChars) };
}

/** A row structure — labels beside multi-line descriptions, dates beside
 * job titles — sets each minor-side row exactly on a major-side baseline,
 * and its rows stand apart (each cell runs several lines on the other
 * side). It is read row by row, as it always was. Two columns of prose,
 * even on a shared baseline grid, step down line by line on both sides. */
function isRowStructure(fragments: Fragment[], at: number, ctx: CutContext): boolean {
  const { minor, major } = sidesOf(fragments, at);
  if (minor.length === 0 || major.length === 0) return false;
  const sitsOnMajorRow = (m: Fragment) =>
    major.some((f) => Math.abs(f.baseline - m.baseline) <= T.rowBaselineTolerance);
  const baselines = [...new Set(minor.map((f) => round2(f.baseline)))].sort((x, y) => y - x);
  const steps = baselines.slice(1).map((y, i) => baselines[i]! - y);
  const medianStep = steps.sort((x, y) => x - y)[Math.floor(steps.length / 2)] ?? 0;
  return minor.every(sitsOnMajorRow) && medianStep >= T.rowStepLines * ctx.lineDelta;
}

/** Is the vertical gap at x = `at` a real column boundary? Columns are more
 * than one line each and stand side by side; a row structure is not a
 * column pair; two text-heavy sides are; a small side (a margin caption, a
 * narrow box) is a column only when its rows stand on their own rather than
 * mostly sharing the other side's rows. */
function isColumnGutter(fragments: Fragment[], at: number, ctx: CutContext): boolean {
  const { left, right, minor, major, minorChars } = sidesOf(fragments, at);
  // Text above other text (a date over a title) is read top to bottom.
  if (left.length < 2 || right.length < 2) return false;
  const extent = (side: Fragment[]) => ({
    top: Math.max(...side.map((f) => f.top)),
    bottom: Math.min(...side.map((f) => f.bottom)),
  });
  const l = extent(left);
  const r = extent(right);
  if (Math.min(l.top, r.top) - Math.max(l.bottom, r.bottom) < ctx.lineDelta) return false;
  if (isRowStructure(fragments, at, ctx)) return false;
  const total = fragments.reduce((n, f) => n + f.chars, 0);
  if (minorChars >= T.columnTextShare * total) return true;
  // A small side of running text (a caption beside a column) is its own
  // stream even when its leading happens to match the column's for a few
  // lines: read row by row, the two texts would weave line into line.
  const prose = minor.filter((m) => m.chars >= T.textFragmentChars).length;
  if (prose >= T.rowAlignedRatio * minor.length) return true;
  const aligned = minor.filter((m) =>
    major.some((f) => Math.abs(f.baseline - m.baseline) <= ctx.bandTolerance),
  ).length;
  return aligned < T.rowAlignedRatio * minor.length;
}

function columnGutters(fragments: Fragment[], ctx: CutContext): number[] {
  const gaps = projectionGaps(
    fragments.map((f) => [f.minX, f.maxX] as [number, number]),
    T.minGutterEm * ctx.fontSize,
  );
  return gaps.map((g) => (g.from + g.to) / 2).filter((at) => isColumnGutter(fragments, at, ctx));
}

function splitAtGutters(fragments: Fragment[], gutters: number[]): Fragment[][] {
  const columns: Fragment[][] = gutters.map(() => []);
  columns.push([]);
  for (const f of fragments) {
    let index = gutters.findIndex((g) => f.maxX <= g);
    if (index === -1) index = gutters.length;
    columns[index]!.push(f);
  }
  return columns.filter((c) => c.length > 0);
}

/** A headline set over a photo at the top of a later column — with the
 * columns to its left starting lower down, under the photo — opens the
 * page: a reader meets the display type before the columns. Moves the part
 * of each later column that stands above every column to its left (the
 * headline and its standfirst) out of the columns, when that part holds
 * display-size type, and returns it to be read first. */
function headlinesFirst(columns: Fragment[][], ctx: CutContext): Fragment[] {
  const lead: Fragment[] = [];
  for (let i = 1; i < columns.length; i++) {
    const leftTop = Math.max(
      ...columns
        .slice(0, i)
        .flat()
        .map((f) => f.top),
    );
    const above = columns[i]!.filter((f) => f.bottom >= leftTop);
    const display = above.some((f) =>
      f.items.some((it) => it.fontSize >= T.displayRatio * ctx.fontSize),
    );
    if (!display) continue;
    lead.push(...above);
    columns[i] = columns[i]!.filter((f) => !above.includes(f));
  }
  return lead;
}

function horizontalSlices(fragments: Fragment[], ctx: CutContext): Fragment[][] {
  // y-up: project the negated box so the scan runs top → bottom.
  const gaps = projectionGaps(
    fragments.map((f) => [-f.top, -f.bottom] as [number, number]),
    T.minSliceGapLines * ctx.lineDelta,
  );
  const cuts = gaps.map((g) => -(g.from + g.to) / 2); // y values, descending
  const slices: Fragment[][] = cuts.map(() => []);
  slices.push([]);
  for (const f of fragments) {
    let index = cuts.findIndex((y) => f.bottom >= y);
    if (index === -1) index = cuts.length;
    slices[index]!.push(f);
  }
  return slices.filter((s) => s.length > 0);
}

function cut(fragments: Fragment[], ctx: CutContext, depth: number): Fragment[][] {
  if (fragments.length <= 1 || depth > 24) return leafOf(fragments, ctx);

  const gutters = columnGutters(fragments, ctx);
  if (gutters.length > 0) {
    const columns = splitAtGutters(fragments, gutters);
    const lead = headlinesFirst(columns, ctx);
    return [
      ...(lead.length > 0 ? cut(lead, ctx, depth + 1) : []),
      ...columns.filter((c) => c.length > 0).flatMap((column) => cut(column, ctx, depth + 1)),
    ];
  }

  const slices = horizontalSlices(fragments, ctx);
  if (slices.length <= 1) {
    leafChecks(fragments, ctx);
    return [fragments];
  }
  // Rejoin neighbouring slices that share a gutter — one column group.
  const groups: Fragment[][] = [];
  for (const slice of slices) {
    const last = groups[groups.length - 1];
    if (last && columnGutters([...last, ...slice], ctx).length > 0) {
      last.push(...slice);
    } else {
      groups.push([...slice]);
    }
  }
  return groups.flatMap((group) =>
    group.length === fragments.length ? leafOf(group, ctx) : cut(group, ctx, depth + 1),
  );
}

function leafOf(fragments: Fragment[], ctx: CutContext): Fragment[][] {
  leafChecks(fragments, ctx);
  return [fragments];
}

/** A leaf is read top to bottom. That is only safe when its rows do not
 * hold independent side-by-side text: side-by-side fragments with no gutter
 * between them (no clean gap — interlocking text, a wrap the cut could not
 * separate), or text set over other text, make the page uncertain. Row
 * structures that DO have a gutter (dates beside titles) are read row by
 * row on purpose and stay confident. */
function leafChecks(all: Fragment[], ctx: CutContext): void {
  // Only running text counts: math scripts, footnote marks, list labels and
  // other short pieces sit beside and over their lines by design.
  const fragments = all.filter((f) => f.chars >= T.textFragmentChars);
  // Text set over other text — compared item by item, since two lines
  // printed over each other can share a row band.
  const items = all
    .flatMap((f) => f.items)
    .filter((it) => nonWsChars(it.str) >= T.textFragmentChars)
    .map((it) => ({
      it,
      x0: it.x,
      x1: it.x + it.width,
      y0: it.y - 0.2 * it.fontSize,
      y1: it.y + 0.8 * it.fontSize,
    }));
  for (let i = 0; i < items.length; i++) {
    const a = items[i]!;
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!;
      const xOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (xOverlap <= 0 || yOverlap <= 0) continue;
      const area = (box: typeof a) => Math.max(1, (box.x1 - box.x0) * (box.y1 - box.y0));
      if (xOverlap * yOverlap >= T.overlapShare * Math.min(area(a), area(b))) {
        ctx.reasons.add("overlapping-text");
      }
    }
  }
  // Side-by-side text with no clean gutter: rows whose running-text pieces
  // break at a shared x — two streams the cut could not separate (a column
  // pair whose gutter something crosses). A loosely spaced justified line
  // breaks at its own x, never in step with its neighbours.
  const rows = new Map<number, Fragment[]>();
  for (const f of fragments) {
    const key = [...rows.keys()].find((y) => Math.abs(y - f.baseline) <= ctx.bandTolerance);
    if (key === undefined) rows.set(f.baseline, [f]);
    else rows.get(key)!.push(f);
  }
  const gaps: Array<{ from: number; to: number; baseline: number }> = [];
  for (const [baseline, row] of rows) {
    const sorted = [...row].sort((a, b) => a.minX - b.minX);
    for (let i = 1; i < sorted.length; i++) {
      gaps.push({ from: sorted[i - 1]!.maxX, to: sorted[i]!.minX, baseline });
    }
  }
  let widest: { at: number; rows: number[] } = { at: 0, rows: [] };
  for (const g of gaps) {
    const at = (g.from + g.to) / 2;
    const inStep = gaps.filter((o) => o.from <= at && at <= o.to).map((o) => o.baseline);
    if (inStep.length > widest.rows.length) widest = { at, rows: inStep };
  }
  if (widest.rows.length < T.interleavedRows) return;
  // Two streams run side by side for several rows with nothing crossing
  // between them. So the stepping rows are taken in runs that nothing
  // crosses (#251), and the longest run is judged.
  const at = widest.at;
  const runs = uncrossedRuns(widest.rows, all, at);
  const longest = runs.reduce((a, b) => (b.length > a.length ? b : a));
  if (longest.length < T.interleavedRows) {
    // Every run is short: rows step only a pair at a time, with lines
    // crossing the break between the pairs. A résumé does this with its
    // employer beside its dates and its title beside its place, entry after
    // entry, and is read row by row. A column pair whose gutter is crossed
    // every few rows looks the same, except that its right side is running
    // text, not right-aligned labels.
    if (areRightAlignedLabels(widest.rows, fragments, at, ctx)) return;
    ctx.reasons.add("no-clean-gutter");
    return;
  }
  // A row structure (a table's labels beside their descriptions) breaks in
  // step on purpose and is read row by row — not uncertain. Judged on the
  // stretch of the leaf the run spans. Nothing crosses between its rows; a
  // line in the band of its first or last row still may.
  const top = Math.max(...longest) + ctx.bandTolerance;
  const bottom = Math.min(...longest) - ctx.bandTolerance;
  const stretch = all.filter((f) => f.baseline <= top && f.baseline >= bottom);
  const crossed = stretch.some((f) => crossesAt(f, at));
  if (!crossed && isRowStructure(stretch, at, ctx)) return;
  ctx.reasons.add("no-clean-gutter");
}

function crossesAt(f: Fragment, x: number): boolean {
  return f.minX < x && f.maxX > x;
}

/** The stepping rows' baselines, top to bottom, split into runs wherever a
 * fragment between two of them crosses the break at x = `at`. */
function uncrossedRuns(rowBaselines: number[], all: Fragment[], at: number): number[][] {
  const crossings = all.filter((f) => crossesAt(f, at)).map((f) => f.baseline);
  const runs: number[][] = [];
  for (const y of [...rowBaselines].sort((a, b) => b - a)) {
    const run = runs[runs.length - 1];
    const above = run?.[run.length - 1];
    if (run && above !== undefined && !crossings.some((c) => c < above && c > y)) run.push(y);
    else runs.push([y]);
  }
  return runs;
}

/** The running-text fragments right of the break on the stepping rows are
 * right-aligned labels: short, flush right, ragged left. */
function areRightAlignedLabels(
  rowBaselines: number[],
  fragments: Fragment[],
  at: number,
  ctx: CutContext,
): boolean {
  const labels = fragments.filter(
    (f) => f.minX >= at && rowBaselines.some((y) => Math.abs(y - f.baseline) <= ctx.bandTolerance),
  );
  if (labels.length === 0) return false;
  const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
  return (
    labels.every((f) => f.chars < T.labelMaxChars) &&
    spread(labels.map((f) => f.maxX)) <= T.labelFlushEm * ctx.fontSize &&
    spread(labels.map((f) => f.minX)) >= T.labelRaggedEm * ctx.fontSize
  );
}

// ── Drop caps ────────────────────────────────────────────────────────────────
/** A drop cap is one display-size letter beside its paragraph's first lines.
 * It joins the first line (the topmost line just right of it whose baseline
 * sits within the cap's height), so "L" + "ike a bad hangover" reads "Like". */
function joinDropCaps(items: StructuredTextItem[], fontSize: number): StructuredTextItem[] {
  const caps = items.filter(
    (it) => /^\s*\p{Lu}\s*$/u.test(it.str) && it.fontSize >= T.dropCapRatio * fontSize,
  );
  if (caps.length === 0) return items;
  const out = items.filter((it) => !caps.includes(it));
  for (const cap of caps) {
    const capTop = cap.y + 0.8 * cap.fontSize;
    const candidates = out.filter(
      (it) =>
        it.x >= cap.x + cap.width - fontSize &&
        it.x <= cap.x + cap.width + 2 * fontSize &&
        it.y >= cap.y - fontSize &&
        it.y <= capTop,
    );
    if (candidates.length === 0) {
      out.push(cap);
      continue;
    }
    const first = candidates.reduce((a, b) => (b.y > a.y || (b.y === a.y && b.x < a.x) ? b : a));
    const index = out.indexOf(first);
    out[index] = {
      ...first,
      str: cap.str.trim() + first.str,
      x: cap.x,
      width: first.x + first.width - cap.x,
    };
  }
  return out;
}

// ── Public entry ─────────────────────────────────────────────────────────────
/**
 * orderPage — one page's reading order. `items` are the page's real
 * (non-whitespace) items after furniture stripping; `geometry` is the page
 * size (needed to find a spread's fold). A page with no column structure
 * comes back as ONE region holding every item — exactly the pre-ADR-0016
 * top-to-bottom reading.
 */
export function orderPage(items: StructuredTextItem[], geometry?: PageGeometry): PageReadingOrder {
  if (items.length === 0) return { regions: [], uncertain: false, reasons: [] };
  const fontSize = modalFontSize(items);
  const prepared = joinDropCaps(items, fontSize);
  const lineDelta = modalLineDelta(prepared);
  const ctx: CutContext = {
    fontSize,
    lineDelta,
    bandTolerance: T.bandYToleranceRatio * lineDelta,
    reasons: new Set(),
  };

  // Two-page spread: read the left printed page before the right one. A
  // wide page is a spread only when it has a fold — a lone headline may
  // run across it (flagged), but a page whose lines mostly run across the
  // middle is one landscape page, read as it always was.
  let halves: StructuredTextItem[][] = [prepared];
  if (geometry && geometry.width >= T.spreadAspectRatio * geometry.height) {
    const fold = geometry.width / 2;
    const left = prepared.filter((it) => it.x + it.width / 2 < fold);
    const right = prepared.filter((it) => it.x + it.width / 2 >= fold);
    const fragments = toFragments(prepared, ctx.bandTolerance);
    const crossing = fragments.filter((f) => f.minX < fold - fontSize && f.maxX > fold + fontSize);
    const total = fragments.reduce((n, f) => n + f.chars, 0);
    const crossingChars = crossing.reduce((n, f) => n + f.chars, 0);
    const hasFold = crossingChars < T.columnTextShare * total;
    if (hasFold && left.length > 0 && right.length > 0) {
      halves = [left, right];
      if (crossing.length > 0) ctx.reasons.add("text-across-fold");
    }
  }

  // Each half is cut on its own; consecutive groups that read straight down
  // (each wholly below the one before) are one region, so assembly measures
  // paragraph gaps inside it as it always has. A new region starts only
  // where the reading moves back up — the top of the next column — or at
  // the fold of a spread.
  const merged: Fragment[][] = [];
  for (const half of halves) {
    const local: Fragment[][] = [];
    for (const group of cut(toFragments(half, ctx.bandTolerance), ctx, 0)) {
      const last = local[local.length - 1];
      if (last && isBelow(group, last)) last.push(...group);
      else local.push([...group]);
    }
    merged.push(...local);
  }
  const regions = merged.map((group) => group.flatMap((f) => f.items)).filter((r) => r.length > 0);

  return {
    regions: regions.length > 1 ? regions : [prepared],
    uncertain: ctx.reasons.size > 0,
    reasons: [...ctx.reasons].sort(),
  };
}

/** `group` sits wholly below `above`, so reading on into it is reading the
 * page top to bottom. */
function isBelow(group: Fragment[], above: Fragment[]): boolean {
  const aboveBottom = Math.min(...above.map((f) => f.bottom));
  const top = Math.max(...group.map((f) => f.top));
  return top <= aboveBottom + 0.01;
}
