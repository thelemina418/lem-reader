// src/reader/blockStepping.ts
// Issue #211 — the Block stepping model (CONTEXT.md "Block stepping",
// "Current block", "Block marker"). Pure pieces plus the small DOM readers
// the reader hook (useBlockStepping) composes:
//
//   - THE stop list: every text block of the READING article (the corrected
//     article — hidden blocks are absent from it, so they are skipped by
//     construction) as a stop with a stable key and its exact article-global
//     D-05 grapheme range. A stop is a paragraph, a heading, a code block, a
//     figure's caption, a quotation's paragraph (each block inside a
//     quotation is its own stop), or a list item. A list item is ONE stop
//     covering the whole item; an item holding a nested list stops at each
//     of its own blocks instead, then at each nested item. Footnote-reference
//     markers, unsupported-content notices, embed cards, uncaptioned figures
//     and empty blocks are not stops (there is no text to step onto). The
//     notes at the end are reference material and are not stops either.
//
//   - Alignment with the rendered page. Stops carry no DOM ids: the
//     rendered top-level block (`[data-block-index]`) is walked with the SAME
//     leaf rule (domLeaves) the model walks the canonical block with
//     (leafSlots), so the n-th rendered leaf IS the n-th slot. In pages a
//     block can be split across pages: the fragment carries
//     `data-block-grapheme-start`, and the first slot the fragment renders is
//     the first one reaching past that offset — a slot that started before
//     it is a CONTINUATION of a stop from an earlier page.
//
//   - The split-block rule (issue #218): a block split across pages is ONE
//     stop shown on both — the same key, no new identity. Stepping forward
//     past a page's last stop turns the page and lands first on the rest of
//     that stop at the top of the new page (the marker sits beside the
//     visible part); the next step moves on to the first stop that starts
//     there. A stop spanning three or more pages gets one landing per page.
//     Stepping backward lands on the last stop of the previous page — which
//     may be the start of the stop just left, so the two directions mirror.
//     While read-aloud is active the rest is passed over (every step moves
//     speech to a stop's START, never back to the start of the block just
//     heard) — unless the page holds nothing else (one very long
//     paragraph), so stepping never strands the reader.
//
// The model is memoized per article object (the reading article identity
// changes whenever a correction applies, so a stale model never survives).
import type { Block, CanonicalArticle } from "../content/types";
import {
  articleGraphemeIndex,
  BLOCK_SEPARATOR,
  blockNormalizedText,
  graphemeClusters,
  inlineText,
} from "../content/normalizeText";

/** One stop: a text block the current block can be on. */
export interface BlockStop {
  /** Stable within one reading article: `${blockIndex}.${leaf}`. */
  readonly key: string;
  /** Index into article.blocks of the top-level block holding the stop. */
  readonly blockIndex: number;
  /** The slot ordinal inside that block (rendered leaf order). */
  readonly leaf: number;
  /** Code is not spoken by read-aloud (src/readaloud/chunks.ts), so a code
   * stop is passed over while a read-aloud session is active. */
  readonly spoken: boolean;
  /** Article-global D-05 grapheme range [start, end) — the whole stop. */
  readonly start: number;
  readonly end: number;
}

/** A leaf slot inside one top-level block: every rendered leaf has one,
 * including empty ones (which are not stops), so DOM order aligns 1:1. */
interface LeafSlot {
  /** Intra-block D-05 grapheme range. */
  readonly localStart: number;
  readonly localEnd: number;
  readonly stop: BlockStop | null;
}

export interface StopModel {
  /** Every stop in reading order. */
  readonly stops: readonly BlockStop[];
  readonly byKey: ReadonlyMap<string, BlockStop>;
  /** blockIndex → that block's leaf slots in rendered order. */
  readonly slotsByBlock: ReadonlyMap<number, readonly LeafSlot[]>;
}

interface RawSlot {
  localStart: number;
  localEnd: number;
  code: boolean;
}

function isList(block: Block): boolean {
  return block.kind === "bulleted-list" || block.kind === "numbered-list";
}

/**
 * Walk one block's leaves (the stop rule above) starting at intra-block
 * offset `base`, pushing slots; returns the block's D-05 grapheme length.
 * The accumulation mirrors normalizeText's join rule exactly: containers
 * join their children with BLOCK_SEPARATOR (one grapheme — a line feed
 * never combines with its neighbours).
 */
function walkLeaves(block: Block, base: number, lang: string, out: RawSlot[]): number {
  const length = (text: string) => graphemeClusters(text, lang).length;
  switch (block.kind) {
    case "paragraph":
    case "heading": {
      const len = length(blockNormalizedText(block));
      out.push({ localStart: base, localEnd: base + len, code: false });
      return len;
    }
    case "code-block": {
      const len = length(block.source);
      out.push({ localStart: base, localEnd: base + len, code: true });
      return len;
    }
    case "figure": {
      const total = length(blockNormalizedText(block));
      // The figure renders a <figcaption> exactly when it has caption runs
      // (BlockRenderer); the caption text follows the alt and a separator.
      if (block.caption.length > 0) {
        const captionLen = length(inlineText(block.caption));
        out.push({ localStart: base + total - captionLen, localEnd: base + total, code: false });
      }
      return total;
    }
    case "blockquote":
      return walkChildren(block.children, base, lang, out);
    case "bulleted-list":
    case "numbered-list": {
      let pos = 0;
      block.items.forEach((item, i) => {
        if (i > 0) pos += BLOCK_SEPARATOR.length;
        if (item.content.some(isList)) {
          pos += walkChildren(item.content, base + pos, lang, out);
        } else {
          const itemLen = length(item.content.map(blockNormalizedText).join(BLOCK_SEPARATOR));
          out.push({ localStart: base + pos, localEnd: base + pos + itemLen, code: false });
          pos += itemLen;
        }
      });
      return pos;
    }
    case "footnote-reference":
    case "unsupported":
    case "embed-card":
      // Not stops (no readable text block of their own to step onto); they
      // still spend their graphemes so later offsets stay exact.
      return length(blockNormalizedText(block));
  }
}

function walkChildren(children: readonly Block[], base: number, lang: string, out: RawSlot[]) {
  let pos = 0;
  children.forEach((child, i) => {
    if (i > 0) pos += BLOCK_SEPARATOR.length;
    pos += walkLeaves(child, base + pos, lang, out);
  });
  return pos;
}

const modelCache = new WeakMap<CanonicalArticle, StopModel>();

/** THE stop list for a reading article (memoized per article object). */
export function stopModel(article: CanonicalArticle): StopModel {
  const hit = modelCache.get(article);
  if (hit) return hit;
  const index = articleGraphemeIndex(article);
  const stops: BlockStop[] = [];
  const byKey = new Map<string, BlockStop>();
  const slotsByBlock = new Map<number, LeafSlot[]>();
  article.blocks.forEach((block, blockIndex) => {
    const raw: RawSlot[] = [];
    walkLeaves(block, 0, article.lang, raw);
    if (raw.length === 0) return;
    const blockStart = index.blockStartOffsets[blockIndex]!;
    const slots = raw.map((slot, leaf): LeafSlot => {
      // Empty leaves keep their slot (alignment) but are no stop: there is
      // nothing to read, focus or highlight there.
      if (slot.localEnd <= slot.localStart) {
        return { localStart: slot.localStart, localEnd: slot.localEnd, stop: null };
      }
      const stop: BlockStop = {
        key: `${blockIndex}.${leaf}`,
        blockIndex,
        leaf,
        spoken: !slot.code,
        start: blockStart + slot.localStart,
        end: blockStart + slot.localEnd,
      };
      stops.push(stop);
      byKey.set(stop.key, stop);
      return { localStart: slot.localStart, localEnd: slot.localEnd, stop };
    });
    slotsByBlock.set(blockIndex, slots);
  });
  const model = { stops, byKey, slotsByBlock };
  modelCache.set(article, model);
  return model;
}

/** The stop holding article-global `offset` (the read-aloud spoken
 * position), else the first stop after it; null past the last stop. */
export function stopAtOffset(model: StopModel, offset: number): BlockStop | null {
  let lo = 0;
  let hi = model.stops.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (model.stops[mid]!.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return model.stops[lo] ?? null;
}

// ── The rendered surface ────────────────────────────────────────────────────

/** One stop as rendered on the current surface. */
export interface RenderedStop {
  readonly stop: BlockStop;
  readonly el: HTMLElement;
  /** In pages: the stop started on an earlier page (see the split rule). */
  readonly continuation: boolean;
}

/**
 * The leaf rule over a rendered block element — the DOM twin of walkLeaves
 * (BlockRenderer renders each canonical child as its own element, so the
 * two walks visit the same leaves in the same order).
 */
export function domLeaves(el: Element): HTMLElement[] {
  switch (el.tagName) {
    case "P":
    case "H1":
    case "H2":
    case "H3":
    case "H4":
    case "H5":
    case "H6":
    case "PRE":
      return [el as HTMLElement];
    case "FIGURE": {
      const caption = el.querySelector(":scope > figcaption");
      return caption instanceof HTMLElement ? [caption] : [];
    }
    case "BLOCKQUOTE":
      return Array.from(el.children).flatMap(domLeaves);
    case "UL":
    case "OL":
      return Array.from(el.children).flatMap((li) =>
        li.querySelector(":scope > ul, :scope > ol") !== null
          ? Array.from(li.children).flatMap(domLeaves)
          : li instanceof HTMLElement
            ? [li]
            : [],
      );
    default:
      return [];
  }
}

/** The rendered top-level blocks of the visible reading surface: never the
 * hidden measurement body (its duplicates carry data-block-index too). */
export function surfaceBlocks(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-block-index]")).filter(
    (el) => el.closest(".article-body-measurement") === null,
  );
}

/** The stops one rendered top-level block element shows. */
export function renderedStopsOf(blockEl: HTMLElement, model: StopModel): RenderedStop[] {
  const blockIndex = Number(blockEl.getAttribute("data-block-index"));
  const slots = model.slotsByBlock.get(blockIndex);
  if (!slots) return [];
  const sliceStart = Number(blockEl.getAttribute("data-block-grapheme-start") ?? 0) || 0;
  // The first slot this fragment renders: the first reaching past the
  // fragment's start (a zero-length slot belongs to the fragment starting
  // at its anchor — the pagination slicer's ownership rule).
  let first = 0;
  while (
    first < slots.length &&
    !(
      slots[first]!.localEnd > sliceStart ||
      (slots[first]!.localEnd === slots[first]!.localStart &&
        slots[first]!.localStart >= sliceStart)
    )
  ) {
    first += 1;
  }
  const out: RenderedStop[] = [];
  domLeaves(blockEl).forEach((el, i) => {
    const slot = slots[first + i];
    // A leaf past the model's slots means the DOM and the model disagree
    // (never expected); it is dropped rather than mis-keyed — stepping
    // passes over it instead of landing on the wrong text.
    if (!slot?.stop) return;
    out.push({ stop: slot.stop, el, continuation: i === 0 && slot.localStart < sliceStart });
  });
  return out;
}

/** Every stop the visible surface renders, in reading order. */
export function renderedStops(root: HTMLElement, model: StopModel): RenderedStop[] {
  return surfaceBlocks(root).flatMap((el) => renderedStopsOf(el, model));
}

/** The rendered stop holding `node` (a click target), or null. */
export function renderedStopContaining(
  root: HTMLElement,
  model: StopModel,
  node: Node,
): RenderedStop | null {
  const start = node instanceof Element ? node : node.parentElement;
  const blockEl = start?.closest<HTMLElement>("[data-block-index]");
  if (!blockEl || !root.contains(blockEl) || blockEl.closest(".article-body-measurement")) {
    return null;
  }
  return renderedStopsOf(blockEl, model).find((r) => r.el.contains(node)) ?? null;
}

// ── Stepping ────────────────────────────────────────────────────────────────

export type StepDirection = 1 | -1;

/**
 * The stops a step may land on. In pages, the continuation of a stop from
 * an earlier page is one of them (the split-block rule) — except while
 * read-aloud is active, when it is passed over unless the page holds
 * nothing else: stepping moves where speech is, and a landing on the rest
 * of a block must never seek speech back to its start. While read-aloud is
 * active, stops speech never reaches (code) are passed over too.
 */
export function steppableStops(
  rendered: readonly RenderedStop[],
  options: { paginated: boolean; spokenOnly: boolean },
): RenderedStop[] {
  const spoken = options.spokenOnly ? rendered.filter((r) => r.stop.spoken) : [...rendered];
  if (!options.paginated || !options.spokenOnly) return spoken;
  const starting = spoken.filter((r) => !r.continuation);
  return starting.length > 0 ? starting : spoken;
}

export type StepOutcome =
  | { readonly kind: "move"; readonly index: number }
  /** Paginated only: past the page's edge — turn the page, then land with
   * landingIndex on the new page's steppable stops. */
  | { readonly kind: "turn"; readonly direction: StepDirection }
  /** At the reading's edge (scrolling), or the current block is not among
   * the stops — stay put. */
  | { readonly kind: "stay" };

/**
 * One step from `currentKey` over the page's (or scroll surface's)
 * steppable stops. The caller handles "the current block is not here" (it
 * picks up at the first block fully in view) before calling this. Matching
 * by key is exact: one surface shows a stop at most once (one page is
 * mounted, and a page holds either a stop's start or its continuation,
 * never both; scrolling has no continuations).
 */
export function stepOutcome(
  stops: readonly RenderedStop[],
  currentKey: string,
  direction: StepDirection,
  paginated: boolean,
): StepOutcome {
  const index = stops.findIndex((r) => r.stop.key === currentKey);
  if (index === -1) return { kind: "stay" };
  const next = index + direction;
  if (next >= 0 && next < stops.length) return { kind: "move", index: next };
  return paginated ? { kind: "turn", direction } : { kind: "stay" };
}

/** Where a step that turned the page lands on the new page's steppable
 * stops: forward → the first (the rest of the stop just left, when the page
 * opens with it), backward → the last; null on an empty page. */
export function landingIndex(stops: readonly RenderedStop[], direction: StepDirection) {
  if (stops.length === 0) return null;
  return direction === 1 ? 0 : stops.length - 1;
}

/**
 * What the selection lifecycle (useSelectionToolbar) reads when a highlight
 * key arrives with NOTHING selected: the current block, while Block
 * stepping is on and the block shows on the surface. Populated by
 * useBlockStepping each render; read at event time.
 */
export interface BlockStepTarget {
  /** The current block, or null (stepping off, none yet, or off screen). */
  current: () => BlockStop | null;
  /** Select the current block's visible text — Enter's "select the block
   * under the selection toolbar". False when there is nothing to select. */
  selectText: () => boolean;
  /** Issue #261 — how many times the current block has moved (a step, a
   * click, turning stepping on, speech moving on). A move hands the current
   * highlight to the new current block. */
  moves: () => number;
}
