import type { Block } from "../types";
import { forEachContentBlock } from "../blockTree";

/** The scheme of a stored asset reference (`asset:img-<12hex>`). */
export const ASSET_SCHEME = "asset:";

/**
 * referencedAssetIds — THE one answer to "which stored assets does this
 * article reference?" (issue #82, spec #81 prefactor). Returns the
 * scheme-stripped `img-<12hex>` asset ids in document order, recursing
 * through containers (blockquote children + list item content — figures
 * nest per the assetStage rewrite recursion), each id listed once
 * (byte-identical twins share one content-hash asset — D7-07).
 *
 * Embed card thumbnails (issue #86) are stored assets like figures.
 *
 * Refused figures (no src) and legacy remote-src figures reference no
 * stored asset and are skipped.
 *
 * Every consumer routes through here — rendering asset resolution
 * (AssetProvider), import's missing-asset gate (portability/conflicts) and
 * the book-arm chapter attribution (addToLibrary) — so a new block kind
 * that carries a stored asset (embed-card thumbnails, spec #81) is added in
 * this one walk and can never be missed by a figure-only twin.
 */
export function referencedAssetIds(blocks: readonly Block[]): string[] {
  const ids: string[] = [];
  const add = (src: string | undefined) => {
    if (src !== undefined && src.startsWith(ASSET_SCHEME)) {
      const id = src.slice(ASSET_SCHEME.length);
      if (!ids.includes(id)) ids.push(id);
    }
  };
  forEachContentBlock(blocks, (block) => {
    if (block.kind === "figure") add(block.src);
    else if (block.kind === "embed-card") add(block.thumbnail?.src); // issue #86
  });
  return ids;
}
