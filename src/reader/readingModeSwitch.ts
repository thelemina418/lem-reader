// src/reader/readingModeSwitch.ts
// Issue #257 — the Reading mode switch's DOM half (CONTEXT.md, "Reading
// mode switch"): the line the reader is reading keeps its height on the
// screen, and a selection in progress carries across.
//
// Everything here speaks D-05 article-global grapheme offsets, the one
// coordinate system both layouts share. The DOM → offset direction is the
// annotation capture's own endpoint resolution (domPointToGlobalOffset —
// figures, embed cards, paginated slices and notes included, never a
// fork). The offset → DOM direction inverts it by binary search over the
// reading surface's text positions: offsets rise monotonically in document
// order (body blocks, then the notes), so the first position whose offset
// reaches the target is the target.
//
// Layout truth is Playwright's (tests/e2e/pagination/reading-mode-switch
// .spec.ts); the unit suite pins the search itself.
import type { CanonicalArticle } from "../content/types";
import { domPointToGlobalOffset } from "../annotations/capture";

/** The reader's line: its first character's offset and its viewport top. */
export interface ReadingLine {
  readonly offset: number;
  readonly y: number;
}

/** A selection in progress, direction kept: `focus` is the end the reader
 * was last extending. */
export interface CarriedSelection {
  readonly anchor: number;
  readonly focus: number;
}

/** A text position on the live reading surface and the offset it holds. */
export interface SurfacePoint {
  readonly node: Text;
  readonly offset: number;
  readonly globalOffset: number;
}

/** A line counts as "at" a height within this much (sub-pixel rounding,
 * the half-leading of mixed inline sizes). */
const LINE_SLOP_PX = 2;
/** How many rectless characters (collapsed whitespace) to step over inside
 * one text node before moving to the next node. */
const RECTLESS_SCAN = 8;

const READER_TEXT_HOST = "[data-block-index], li[id^='fn-']";

/**
 * The reading surface's text nodes in document order: text inside a body
 * block or a rendered note, never the hidden measurement projection. Chrome
 * inside a block (an embed card's label, a placeholder note) stays in the
 * list; it resolves to no offset and the searches step past it.
 */
function readerTextNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    if (text.data.length === 0) continue;
    const host = text.parentElement;
    if (!host || host.closest(".article-body-measurement")) continue;
    if (!host.closest(READER_TEXT_HOST)) continue;
    nodes.push(text);
  }
  return nodes;
}

/**
 * Flat positions over the text nodes: node i holds positions
 * prefix[i]..prefix[i] + len (its end included, so a selection that ends
 * at a block's end lands there rather than at the next block's start).
 */
class FlatText {
  readonly prefix: number[];
  readonly total: number;
  constructor(readonly nodes: readonly Text[]) {
    this.prefix = [];
    let sum = 0;
    for (const node of nodes) {
      this.prefix.push(sum);
      sum += node.data.length + 1;
    }
    this.total = sum;
  }
  nodeIndexAt(k: number): number {
    let lo = 0;
    let hi = this.nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.prefix[mid]! <= k) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  pointAt(k: number): { index: number; node: Text; offset: number } {
    const index = this.nodeIndexAt(k);
    return { index, node: this.nodes[index]!, offset: k - this.prefix[index]! };
  }
}

function makeResolver(article: CanonicalArticle, root: HTMLElement, flat: FlatText) {
  const cache = new Map<number, number | null>();
  const resolveExact = (k: number): number | null => {
    if (cache.has(k)) return cache.get(k)!;
    const { node, offset } = flat.pointAt(k);
    const g = domPointToGlobalOffset(article, root, node, offset);
    cache.set(k, g);
    return g;
  };
  /** The first position at or after k that carries an offset. A node that
   * resolves to nothing is chrome as a whole, so the scan jumps nodes. */
  const resolveFrom = (k: number): { k: number; g: number } | null => {
    let at = k;
    while (at < flat.total) {
      const g = resolveExact(at);
      if (g !== null) return { k: at, g };
      const index = flat.nodeIndexAt(at);
      at = index + 1 < flat.nodes.length ? flat.prefix[index + 1]! : flat.total;
    }
    return null;
  };
  /** The last position that carries an offset (the clamp past the end). */
  const resolveLast = (): { k: number; g: number } | null => {
    for (let i = flat.nodes.length - 1; i >= 0; i--) {
      const end = flat.prefix[i]! + flat.nodes[i]!.data.length;
      const g = resolveExact(end);
      if (g !== null) return { k: end, g };
    }
    return null;
  };
  return { resolveFrom, resolveLast };
}

/**
 * The live surface's text position holding `offset`: the first position
 * whose offset reaches it. Offsets outside what the surface renders clamp
 * to its first or last position (a page shows only its own text). Null
 * when the surface renders no reader text at all.
 */
export function surfacePointAt(
  article: CanonicalArticle,
  root: HTMLElement,
  offset: number,
): SurfacePoint | null {
  const flat = new FlatText(readerTextNodes(root));
  const found = findSurfacePosition(article, root, flat, offset);
  if (found === null) return null;
  const { node, offset: charOffset } = flat.pointAt(found.k);
  return { node, offset: charOffset, globalOffset: found.g };
}

/** The flat position surfacePointAt resolves `offset` to (see there). */
function findSurfacePosition(
  article: CanonicalArticle,
  root: HTMLElement,
  flat: FlatText,
  offset: number,
): { k: number; g: number } | null {
  if (flat.total === 0) return null;
  const { resolveFrom, resolveLast } = makeResolver(article, root, flat);
  let lo = 0;
  let hi = flat.total; // hi = "none reaches it" sentinel
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const hit = resolveFrom(mid);
    if (hit !== null && hit.g >= offset) hi = mid;
    else lo = mid + 1;
  }
  const found = lo < flat.total ? resolveFrom(lo) : null;
  return found ?? resolveLast();
}

/** Viewport top of the character at (node, offset), or null when it has no
 * box (collapsed whitespace, a node's end). */
function charTop(node: Text, offset: number): number | null {
  if (offset >= node.data.length) return null;
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  for (const rect of range.getClientRects()) {
    if (rect.width > 0 || rect.height > 0) return rect.top;
  }
  return null;
}

/** The first position at or after k whose character has a box. */
function boxedFrom(flat: FlatText, k: number): { k: number; top: number } | null {
  let at = k;
  while (at < flat.total) {
    const { index, node, offset } = flat.pointAt(at);
    for (let step = 0; step < RECTLESS_SCAN && offset + step < node.data.length; step++) {
      const top = charTop(node, offset + step);
      if (top !== null) return { k: at + step, top };
    }
    at = index + 1 < flat.nodes.length ? flat.prefix[index + 1]! : flat.total;
  }
  return null;
}

/**
 * The reader's line on the live surface: the first line whose top sits at
 * or below `lineY` (the reading line under the sticky chrome in scrolling,
 * the page's top in pages). Null when no reader text sits below it.
 */
export function readingLineAt(
  article: CanonicalArticle,
  root: HTMLElement,
  lineY: number,
): ReadingLine | null {
  const flat = new FlatText(readerTextNodes(root));
  if (flat.total === 0) return null;
  const threshold = lineY - LINE_SLOP_PX;
  let lo = 0;
  let hi = flat.total;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const boxed = boxedFrom(flat, mid);
    if (boxed === null || boxed.top >= threshold) hi = mid;
    else lo = mid + 1;
  }
  const boxed = boxedFrom(flat, lo);
  if (boxed === null) return null;
  const { resolveFrom } = makeResolver(article, root, flat);
  const resolved = resolveFrom(boxed.k);
  if (resolved === null) return null;
  // A chrome node can sit on the line ahead of the text: measure the text.
  const top = resolved.k === boxed.k ? boxed.top : (boxedFrom(flat, resolved.k)?.top ?? boxed.top);
  return { offset: resolved.g, y: top };
}

/** Viewport top of the line holding `offset` on the live surface, or null
 * when the surface does not render it.
 *
 * The search can land on a text node's END: where two text runs meet with
 * no separator in the substrate (list items, a paragraph's inline runs), the
 * end of one holds the same offset as the start of the next. An end has no
 * character box, and the line holding the offset is the next run's — so a
 * landing at an end moves on to the following characters, never falling
 * back to the earlier run's line (a split list once landed an item early). */
export function lineTopAt(
  article: CanonicalArticle,
  root: HTMLElement,
  offset: number,
): number | null {
  const flat = new FlatText(readerTextNodes(root));
  const found = findSurfacePosition(article, root, flat, offset);
  if (found === null) return null;
  const { index, node, offset: charOffset } = flat.pointAt(found.k);
  if (charOffset >= node.data.length && index + 1 < flat.nodes.length) {
    const next = boxedFrom(flat, flat.prefix[index + 1]!);
    if (next !== null) return next.top;
  }
  return boxedFrom(flat, found.k)?.top ?? node.parentElement?.getBoundingClientRect().top ?? null;
}

/**
 * The selection in progress on the reading surface, or null: collapsed,
 * outside the surface, or an end with no substrate coordinates.
 */
export function captureCarriedSelection(
  article: CanonicalArticle,
  root: HTMLElement,
): CarriedSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode || !root.contains(anchorNode) || !root.contains(focusNode)) {
    return null;
  }
  const anchor = domPointToGlobalOffset(article, root, anchorNode, selection.anchorOffset);
  const focus = domPointToGlobalOffset(article, root, focusNode, selection.focusOffset);
  if (anchor === null || focus === null || anchor === focus) return null;
  return { anchor, focus };
}

/**
 * Select the carried passage again on the live surface, direction kept.
 * A page shows only its own text, so an end beyond it clamps to the page's
 * edge (the reader sees the part on the page selected). Returns the offsets
 * actually selected, or null when nothing could be selected.
 */
export function restoreCarriedSelection(
  article: CanonicalArticle,
  root: HTMLElement,
  carried: CarriedSelection,
): CarriedSelection | null {
  const anchor = surfacePointAt(article, root, carried.anchor);
  const focus = surfacePointAt(article, root, carried.focus);
  if (anchor === null || focus === null || anchor.globalOffset === focus.globalOffset) return null;
  const selection = window.getSelection();
  if (!selection) return null;
  selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  return { anchor: anchor.globalOffset, focus: focus.globalOffset };
}
