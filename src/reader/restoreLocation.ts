// src/reader/restoreLocation.ts
// Grapheme-offset → DOM-block scroll-target resolution (STATE-01 on the D-05
// substrate). 02-RESEARCH.md Pattern 5 + the per-block normalization note:
//
//   "the per-element text-normalization MUST match normalizeText's block rules
//    exactly (collapse ASCII whitespace only; code-block source verbatim;
//    footnote markers as visible text). Reuse the same helpers, not a parallel
//    implementation, so offsets stay consistent with the D-05 contract."
//
// This module imports `normalizeRunText` and `graphemeClusters` directly from
// src/content/normalizeText and applies the SAME per-block text-contribution
// rules (collapse ASCII whitespace via normalizeRunText; code-block source
// verbatim; footnote markers as visible text). It does NOT reimplement
// normalization — the saved offset is into normalizeText(article), and any
// divergence here would shift every restored location.
//
// Pure domain logic — jsdom-safe to test with HTMLElement stubs carrying
// .textContent + a data-kind attribute. The DOM is queried by the caller
// (ArticleView), which passes the rendered block elements in document order.
import type { CanonicalArticle } from "../content/types";
import {
  articleGraphemeIndex,
  BLOCK_SEPARATOR,
  graphemeClusters,
  normalizeRunText,
} from "../content/normalizeText";

/** Scoped bodies retain source coordinates even when preceding blocks are
 * absent. An explicit start also accounts for an intra-block projection.
 * Unindexed element stubs retain the legacy full-body accumulation. */
function sourceStart(article: CanonicalArticle, el: HTMLElement, fallback: number): number {
  if (el.dataset.sourceStart !== undefined) return Number(el.dataset.sourceStart);
  if (el.dataset.blockIndex !== undefined) {
    return (
      articleGraphemeIndex(article).blockStartOffsets[Number(el.dataset.blockIndex)] ?? fallback
    );
  }
  return fallback;
}

/**
 * The rendered top-level article blocks in document order. The
 * [data-block-index] selector matches EXACTLY the top-level blocks — not
 * (a) the article header's <p class="meta"> provenance paragraph (not an
 * article block), and (b) blockquote child <p> elements (a <blockquote> and
 * its child <p> both matched "p, blockquote"). The extra elements shifted
 * the grapheme offsets computed by computeTopVisibleOffset so they no longer
 * matched the article-global offsets from pageStartGlobalOffset (which walks
 * article.blocks via blockNormalizedText). [data-block-index] aligns the
 * scrolling-mode anchor with the paginated-mode page boundaries.
 *
 * Lives here (not in the route) because every offset↔DOM consumer shares it:
 * useScrollSave, the D4-10 anchor capture, the read-aloud follower's scroll
 * target — one selector, one contract.
 */
export function queryBlocks(articleEl: HTMLElement): HTMLElement[] {
  return Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block-index]"));
}

/**
 * Issue #58 — the rendered notes region's top edge (viewport-relative px),
 * or null when the article renders no notes. The hidden measurement
 * projection never counts (it is not the reader's document).
 */
export function notesRegionTop(articleEl: HTMLElement): number | null {
  for (const section of articleEl.querySelectorAll<HTMLElement>(
    'section[aria-label="Footnotes"]',
  )) {
    if (section.closest(".article-body-measurement")) continue;
    return section.getBoundingClientRect().top;
  }
  return null;
}

// ── Per-element grapheme-length cache (260819-tld) ───────────────────────────
// computeTopVisibleOffset runs on EVERY scroll event (useScrollSave listener +
// ArticleView anchor-capture listener) and used to re-segment every element's
// text on each pass. After the first pass per article, scroll events do only
// getBoundingClientRect reads and WeakMap lookups here.
//
// INVALIDATION RATIONALE: element textContent is stable for a mounted article
// body, but React reconciliation can REUSE a DOM node across an article swap
// (same tag at the same position) with different textContent — hence the
// article identity guard rather than element-only keying. Re-rendered or
// replaced elements are new objects → fresh entries; stale entries are
// garbage-collected with their elements. Deliberately minimal: no versioning,
// no explicit eviction.

/** Cached per-element measurement, valid only for the recorded article object. */
interface ElementGraphemeLengthEntry {
  readonly article: CanonicalArticle;
  readonly length: number;
}

const elementGraphemeLengthCache = new WeakMap<HTMLElement, ElementGraphemeLengthEntry>();

/**
 * Grapheme length of one rendered element's normalized text, cached per
 * (element, article) pair. Composes normalizeElText + graphemeClusters —
 * the SAME substrate helpers (imported, never reimplemented) — so the cached
 * value is byte-identical to the uncached computation.
 */
function elementGraphemeLength(article: CanonicalArticle, el: HTMLElement): number {
  const cached = elementGraphemeLengthCache.get(el);
  if (cached && cached.article === article) return cached.length;
  const length = graphemeClusters(normalizeElText(el), article.lang).length;
  elementGraphemeLengthCache.set(el, { article, length });
  return length;
}

/**
 * Issue #210 — the grapheme count of the text currently in view: each
 * rendered block's (cached) grapheme length, weighted by the share of its
 * box inside the viewport. One pass of rect reads over the rendered blocks
 * — the same work computeTopVisibleOffset does per scroll — and called
 * only when a quiet stretch outlives the Time-read floor, never per scroll.
 * Works for both modes: in pages, only the visible page's fragments
 * intersect the viewport; in scrolling, the blocks the window shows. The
 * hidden measurement projection is not the reader's document and never
 * counts.
 *
 * @param article  The canonical article (lang drives segmentation).
 * @param blocks   The rendered blocks (queryBlocks).
 * @param viewport The viewport size in CSS px (defaults to the window).
 */
export function visibleGraphemeCount(
  article: CanonicalArticle,
  blocks: HTMLElement[],
  viewport: { width: number; height: number } = {
    width: window.innerWidth,
    height: window.innerHeight,
  },
): number {
  let total = 0;
  for (const el of blocks) {
    const r = el.getBoundingClientRect();
    const w = r.right - r.left;
    const h = r.bottom - r.top;
    if (w <= 0 || h <= 0) continue; // not rendered (display:none, hidden page)
    const visW = Math.min(r.right, viewport.width) - Math.max(r.left, 0);
    const visH = Math.min(r.bottom, viewport.height) - Math.max(r.top, 0);
    if (visW <= 0 || visH <= 0) continue;
    if (el.closest(".article-body-measurement")) continue;
    total += elementGraphemeLength(article, el) * ((visW * visH) / (w * h));
  }
  return Math.round(total);
}

/**
 * Normalize a single rendered DOM element's text contribution, mirroring
 * normalizeText's per-block rules EXACTLY (D-05 contract):
 *
 *   - heading / paragraph: collapse ASCII whitespace on .textContent, trim
 *   - code-block (<pre>): .textContent VERBATIM (whitespace is readable code)
 *   - footnote-reference (<sup><a>): the visible marker (e.g. "[1]")
 *   - figure caption / blockquote / list-item: collapse ASCII whitespace on
 *     the direct .textContent (these compound blocks contribute a single
 *     normalized run each under the simplified DOM-element model)
 *
 * The DOM renderer (BlockRenderer.tsx) maps each block kind to a distinct
 * semantic element. We key off the tagName + a `data-kind` hint when present
 * so code-block verbatim behavior is preserved (the load-bearing divergence
 * from normalizeText's whitespace-collapse rule).
 *
 * NOTE: this helper is intentionally a simplified projection — the rendered
 * DOM may carry nested elements (e.g. inline marks inside a paragraph). We
 * rely on HTMLElement.textContent to flatten those into the visible reading
 * text, which is the same thing a screen-reader announces. The block-level
 * granularity is sufficient for location restore (Pattern 5: best-effort
 * block-level target, not exact-character re-anchoring).
 */
export function normalizeElText(el: HTMLElement): string {
  const kind = el.dataset.kind;
  const tag = el.tagName.toLowerCase();
  // Code blocks: .textContent VERBATIM (whitespace is part of the code).
  // The renderer wraps code-block source in <pre><code>; .textContent on the
  // <pre> returns the raw source including internal whitespace and newlines.
  if (tag === "pre" || kind === "code-block") {
    return el.textContent ?? "";
  }
  // Everything else: collapse ASCII whitespace runs and trim, matching
  // normalizeText's normalizeRunText rule for inline-run blocks.
  return normalizeRunText(el.textContent ?? "");
}

/**
 * Resolve a saved grapheme offset to the DOM block whose normalized-text
 * range contains it. Walks `blocks` in document order, accumulating each
 * block's grapheme contribution plus one BLOCK_SEPARATOR between blocks
 * (matching normalizeText's `blocks.join(BLOCK_SEPARATOR)` rule).
 *
 * Returns:
 *   - the block whose [consumed, consumed + blockLen] range contains `offset`
 *   - the LAST block if `offset` overshoots the article (clamp — corpus
 *     changed since save; calm nearest-block fallback, never null)
 *   - null if `blocks` is empty (nothing to scroll to)
 *
 * The caller calls `element.scrollIntoView({ block: "start" })` on the
 * result. Under prefers-reduced-motion the global CSS gate sets
 * scroll-behavior: auto, so the restore is instant; otherwise a single calm
 * scroll lands the block at the viewport top.
 */
export function findScrollTarget(
  article: CanonicalArticle,
  blocks: HTMLElement[],
  offset: number,
): HTMLElement | null {
  if (blocks.length === 0) return null;
  let consumed = 0;
  let last: HTMLElement | null = null;
  for (const el of blocks) {
    last = el;
    consumed = sourceStart(article, el, consumed);
    const len = elementGraphemeLength(article, el);
    // Offset falls in [consumed, consumed + len] → this block contains it.
    // (offset <= consumed + len handles the boundary case offset == consumed.)
    if (offset <= consumed + len) {
      return el;
    }
    consumed += len + BLOCK_SEPARATOR.length; // +1 for the "\n" separator
  }
  // Offset overshoots the article's total length — clamp to the last block.
  // This is the "corpus changed since save" fallback (D-06 revision mismatch
  // is normally caught by the [articleId+revision] key, but defensive clamp
  // keeps restore calm under any drift).
  return last;
}

/** The sticky header's height — the reading line where no stylesheet
 * gives one (a detached element, a DOM emulator, the paginated surface). */
const STICKY_HEADER_PX = 48;

/**
 * Issue #215 — the reading line in viewport px: where the sticky chrome
 * ends, read from the element's resolved scroll-margin-top (app.css gives
 * the scrolling surface's blocks `scroll-margin-top: var(--reading-line)`).
 * A Contents jump lands its heading on this line, so the scroll save and
 * the section spy measure against the same line and agree the landed
 * heading is the reader's current place. Falls back to the 48px header
 * where no margin resolves.
 */
export function readingLinePx(el: Element | undefined): number {
  if (!el) return STICKY_HEADER_PX;
  const px = Number.parseFloat(getComputedStyle(el).scrollMarginTop);
  return px > 0 ? px : STICKY_HEADER_PX;
}

/**
 * Compute the article-global grapheme offset of the topmost visible block,
 * mirroring findScrollTarget's accumulation in the forward direction. Reuses
 * normalizeElText + graphemeClusters so the offset round-trips exactly with
 * the restored target on reopen.
 *
 * Phase 4 Plan 04-04 (D4-10 anchor): ArticleView calls this to capture the
 * reader's current scrolling position before switching to paginated mode, so
 * the paginated surface can render the page containing the same passage.
 * useScrollSave (scroll-position persistence) also calls this — both consumers
 * share ONE implementation (no fork — Pattern 5).
 *
 * @param article   The canonical article (lang drives grapheme segmentation).
 * @param blocks    The rendered block elements in document order (from
 *                  ArticleView.queryBlocks — same selector useScrollSave uses).
 * @param headerPx  The reading line in CSS px. A block whose top has
 *                  scrolled to (or past) this line marks the reader's current
 *                  section. Defaults to readingLinePx (issue #215 — the line
 *                  a Contents jump lands its heading on).
 */
export function computeTopVisibleOffset(
  article: CanonicalArticle,
  blocks: HTMLElement[],
  headerPx = readingLinePx(blocks[0]),
): number {
  if (blocks.length === 0) return 0;
  let consumed = 0;
  let offset = sourceStart(article, blocks[0]!, 0);
  for (const el of blocks) {
    consumed = sourceStart(article, el, consumed);
    const len = elementGraphemeLength(article, el);
    // A block whose top has scrolled to (or past) the reading line marks the
    // reader's current section. Capture its STARTING offset (not mid-block)
    // so the anchor lands at the block top — calm and predictable (Pattern 5:
    // best-effort block-level target).
    if (el.getBoundingClientRect().top <= headerPx + 8) {
      offset = consumed;
    }
    consumed += len + BLOCK_SEPARATOR.length;
  }
  return offset;
}
