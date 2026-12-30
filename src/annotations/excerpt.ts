// src/annotations/excerpt.ts
// Excerpt derivations for highlight quote surfaces (D19-10).
//
// Pure domain logic — no DOM, no React, no side effects (the overlap.ts
// small-pure-module discipline). A cross-block highlight's stored
// quote.exact contains BLOCK_SEPARATOR newlines between block fragments;
// two derivations serve the two surface families:
//
//   - firstFragmentExcerpt — the compact excerpt (review aria-labels,
//     drawer, popover, delete-confirm): the span describes itself as its
//     FIRST FRAGMENT plus a calm ellipsis — never a truncated multi-block
//     blob. Names stay short and scannable.
//   - fullQuoteDisplay — the review row's center-stage quote (the
//     review-row redesign): the ENTIRE stored span, with each verified
//     block boundary rendered as the same calm ellipsis marker. Code
//     line breaks and quotes without a reliable article match stay verbatim.
//     No length cap — the highlight IS this surface's content.
//
// Excerpt honesty rule (19-UI-SPEC §Typography, locked): the ellipsis is
// the SINGLE character U+2026, appended ONLY when the highlight genuinely
// continues past the first fragment OR the excerpt is length-truncated.
// A complete single-fragment highlight NEVER gets an ellipsis — the
// excerpt must not lie about extent.
import {
  BLOCK_SEPARATOR,
  articleGraphemeIndex,
  blockNormalizedText,
  clusterTextIndex,
} from "../content/normalizeText";
import type { TextPositionSelector } from "../content/normalizeText";
import type { Block, CanonicalArticle, HighlightRecord } from "../content/schema";
import { quoteParts, SKIP_MARK } from "./skips";

/** A stored passage: its words, and what is skipped among them. */
type Passage = Pick<HighlightRecord, "quote" | "skips">;

/** Derive each kept stretch on its own, against its own place in the article,
 *  and join them with "…" where words were skipped. */
function acrossSkips(
  passage: Passage,
  position: TextPositionSelector | null | undefined,
  derive: (exact: string, position: TextPositionSelector | null | undefined) => string,
): string {
  if (!passage.skips?.length) return derive(passage.quote.exact, position);
  return quoteParts(passage)
    .map(({ text, span }) =>
      derive(
        text,
        position && { start: position.start + span.start, end: position.start + span.end },
      ),
    )
    .join(SKIP_MARK);
}

/** The calm ellipsis — exactly one U+2026 (never three dots). */
const ELLIPSIS = "\u2026";

/**
 * Derive a surface excerpt from a highlight's stored quote.exact.
 *
 * Composition (truncate-then-conditional-ellipsis — 19-RESEARCH §Code
 * Examples "First-fragment excerpt helper"; the honesty cases are each
 * distinguishable):
 *   1. complete single fragment within the cap → identical text, NO
 *      ellipsis;
 *   2. single fragment over the cap → capped text + ellipsis;
 *   3. genuine continuation (exact has fragments after the first) →
 *      first fragment + ellipsis — and when the fragment ALSO exceeds
 *      the cap, the cap and the continuation collapse to exactly ONE
 *      ellipsis, never two.
 *
 * Per-surface caps are parameterized (the helper does not unify them);
 * export NEVER truncates (the full span exports — ellipsis is a
 * review-surface behavior only).
 */
export function firstFragmentExcerpt(exact: string, maxChars: number): string {
  const separatorIndex = exact.indexOf(BLOCK_SEPARATOR);
  const firstFragment = separatorIndex === -1 ? exact : exact.slice(0, separatorIndex);
  // Case 2: the length cap itself appends the ellipsis when it shortens
  // the fragment.
  const truncated = firstFragment.length > maxChars;
  const capped = truncated ? firstFragment.slice(0, maxChars) + ELLIPSIS : firstFragment;
  // Case 3: a genuine continuation appends the ellipsis AFTER the cap —
  // but only when the cap did not already append one (exactly one
  // U+2026 in the over-cap continuation case).
  const continues = separatorIndex !== -1;
  return continues && !truncated ? capped + ELLIPSIS : capped;
}

/** Internal code newlines are content, not canonical block separators. */
const codeNewlinesCache = new WeakMap<CanonicalArticle, ReadonlySet<number>>();

function codeNewlines(article: CanonicalArticle): ReadonlySet<number> {
  const cached = codeNewlinesCache.get(article);
  if (cached) return cached;
  const offsets = new Set<number>();
  function walk(blocks: readonly Block[], start: number): number {
    let offset = start;
    for (const block of blocks) {
      if (block.kind === "code-block") {
        for (let i = 0; i < block.source.length; i++) {
          if (block.source[i] === BLOCK_SEPARATOR) offsets.add(offset + i);
        }
      } else if (block.kind === "blockquote") {
        walk(block.children, offset);
      } else if (block.kind === "bulleted-list" || block.kind === "numbered-list") {
        let itemOffset = offset;
        for (const item of block.items) {
          itemOffset = walk(item.content, itemOffset);
        }
      }
      offset += blockNormalizedText(block).length + BLOCK_SEPARATOR.length;
    }
    return offset;
  }
  walk(article.blocks, 0);
  codeNewlinesCache.set(article, offsets);
  return offsets;
}

/**
 * The ONE verification gate shared by every structural-separator derivation
 * (fullQuoteDisplay, passagePlainText): confirm the stored quote reproduces
 * from the article at `position` (the D-05 grapheme substrate), and return
 * the quote's NORMALIZED-STRING start offset — or null when there is no
 * article+position to verify against or the text drifted (ambiguous/orphan
 * anchors, changed passages). Null callers pass the stored text through
 * unchanged (verbatim honesty — never a guessed rewrite).
 */
function verifiedQuoteStart(
  exact: string,
  article: CanonicalArticle | undefined,
  position: TextPositionSelector | null | undefined,
): number | null {
  if (!article || !position) return null;
  const { clusters } = articleGraphemeIndex(article);
  // Issue #102 — O(1) offsets from the cached cluster text index (the old
  // prefix slice+join was O(article) per row, per render). Positions are
  // schema non-negative ints; clamp exactly as Array.prototype.slice did.
  const { text, starts } = clusterTextIndex(clusters);
  const s = Math.min(position.start, clusters.length);
  const e = Math.min(position.end, clusters.length);
  const quote = e > s ? text.slice(starts[s]!, starts[e]!) : "";
  if (quote !== exact) return null;
  return starts[s]!;
}

/**
 * Show every stored character, replacing only verified structural separators.
 * A missing/uncertain anchor or a recovery range whose text has changed cannot
 * establish the stored quote's boundaries, so its text passes through unchanged.
 */
export function fullQuoteDisplay(
  passage: Passage,
  article?: CanonicalArticle,
  position?: TextPositionSelector,
): string {
  return acrossSkips(passage, position, (exact, at) => displayOf(exact, article, at));
}

function displayOf(
  exact: string,
  article: CanonicalArticle | undefined,
  position: TextPositionSelector | null | undefined,
): string {
  const start = verifiedQuoteStart(exact, article, position);
  if (start === null) return exact;
  const internalNewlines = codeNewlines(article!);
  return exact.replace(/\n/g, (newline, offset: number) =>
    internalNewlines.has(start + offset) ? newline : ` ${ELLIPSIS} `,
  );
}

/**
 * Issue #194 — the plain-text clipboard content for a highlighted passage:
 * the stored span with each verified structural block separator rendered as
 * a paragraph break (a blank line, "\n\n") and code-block line breaks kept
 * verbatim (they are content, not block boundaries — the codeNewlines
 * register above). Notes, tags, title, URL, and markup are structurally
 * absent: the ONLY input is the stored quote.
 *
 * Same verification gate as fullQuoteDisplay (the shared verifiedQuoteStart
 * helper): without an article+position that reproduces the stored quote
 * exactly (ambiguous/orphan anchors, or a passage whose text drifted), the
 * stored text passes through unchanged — verbatim honesty, never a guessed
 * rewrite.
 */
export function passagePlainText(
  passage: Passage,
  article?: CanonicalArticle,
  position?: TextPositionSelector | null,
): string {
  return acrossSkips(passage, position, (exact, at) => plainTextOf(exact, article, at));
}

function plainTextOf(
  exact: string,
  article: CanonicalArticle | undefined,
  position: TextPositionSelector | null | undefined,
): string {
  const start = verifiedQuoteStart(exact, article, position);
  if (start === null) return exact;
  const internalNewlines = codeNewlines(article!);
  return exact.replace(/\n/g, (newline, offset: number) =>
    internalNewlines.has(start + offset) ? newline : "\n\n",
  );
}
