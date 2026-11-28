// src/content/blockTree.ts
// The one walk over a block tree's content blocks: every block that is not
// a container, in document order, descending into quotations (children)
// and list items (content). Figures and embed cards nest exactly this way,
// so every walker that looks for them (asset collection and rewrite,
// referenced assets, the embed stage, Reprocessing's card list) shares it
// instead of keeping its own recursion.
import type { Block } from "./schema";

/** Visit every non-container block in document order. */
export function forEachContentBlock(blocks: readonly Block[], fn: (block: Block) => void): void {
  for (const block of blocks) {
    if (block.kind === "blockquote") forEachContentBlock(block.children, fn);
    else if (block.kind === "bulleted-list" || block.kind === "numbered-list") {
      for (const item of block.items) forEachContentBlock(item.content, fn);
    } else fn(block);
  }
}

/** Map every non-container block through `fn`, rebuilding the containers
 * around the results. */
export function mapContentBlocks(blocks: readonly Block[], fn: (block: Block) => Block): Block[] {
  return blocks.map((block): Block => {
    if (block.kind === "blockquote") {
      return { ...block, children: mapContentBlocks(block.children, fn) };
    }
    if (block.kind === "bulleted-list" || block.kind === "numbered-list") {
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          content: mapContentBlocks(item.content, fn),
        })),
      };
    }
    return fn(block);
  });
}
