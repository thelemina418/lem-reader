import type { Block } from "./schema";
/** Visit every non-container block in document order. */
export declare function forEachContentBlock(blocks: readonly Block[], fn: (block: Block) => void): void;
/** Map every non-container block through `fn`, rebuilding the containers
 * around the results. */
export declare function mapContentBlocks(blocks: readonly Block[], fn: (block: Block) => Block): Block[];
