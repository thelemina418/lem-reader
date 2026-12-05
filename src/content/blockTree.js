/** Visit every non-container block in document order. */
export function forEachContentBlock(blocks, fn) {
    for (const block of blocks) {
        if (block.kind === "blockquote")
            forEachContentBlock(block.children, fn);
        else if (block.kind === "bulleted-list" || block.kind === "numbered-list") {
            for (const item of block.items)
                forEachContentBlock(item.content, fn);
        }
        else
            fn(block);
    }
}
/** Map every non-container block through `fn`, rebuilding the containers
 * around the results. */
export function mapContentBlocks(blocks, fn) {
    return blocks.map((block) => {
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
