import type { Block, InlineRun } from "./schema";
export type EmbedCard = Extract<Block, {
    kind: "embed-card";
}>;
/** Visit every embed card in document order (top level, quotations, list
 * items). */
export declare function forEachEmbedCard(blocks: readonly Block[], fn: (card: EmbedCard) => void): void;
/** Map every embed card through `fn`; every other content block keeps its
 * identity. */
export declare function mapEmbedCards(blocks: readonly Block[], fn: (card: EmbedCard) => Block): Block[];
/** What a card is, whatever it captured: its provider and original address
 * (a card whose capture improved, or whose text changed, is the same card). */
export declare function embedCardKey(card: EmbedCard): string;
/** The card's reading paragraphs in stream order: title (if any), then each
 * post text paragraph. Empty for a card that captured no text. */
export declare function embedCardParagraphs(card: EmbedCard): InlineRun[][];
/** What the card is, in words — the group's accessible name ("YouTube video",
 * "Bluesky post", "Embedded content from media.example.org"). */
export declare function embedCardLabel(card: EmbedCard): string;
/** The open-original link's visible text ("Watch on YouTube"). The rendered
 * link adds that it opens a new tab. */
export declare function embedCardLinkText(card: EmbedCard): string;
/** The on-card notice a not-captured card shows ("YouTube video — not
 * captured. Open the original."); undefined for a card that has content. */
export declare function embedCardNotice(card: EmbedCard): string | undefined;
/** Issue #86 — the stored thumbnail's alt. Decorative ("") when the card's
 * title already says what the video is; otherwise it names the card ("Thumbnail
 * for a YouTube video by A Channel", "Thumbnail for an Instagram post",
 * "Thumbnail for embedded content from media.example.org"). */
export declare function embedThumbnailAlt(card: EmbedCard): string;
/** The card's group name: what it is, and by whom when that is known
 * ("Bluesky post by Rowan Vale"). */
export declare function embedCardGroupName(card: EmbedCard): string;
export interface EmbedCardSliceParts {
    /** The slice opens the card: it carries the label and author line. */
    head: boolean;
    /** The slice closes the card: it carries the media note and open link. */
    tail: boolean;
}
/** A slice of `card` holding reading paragraphs [first, end) (indices into
 * embedCardParagraphs). */
export declare function embedCardSlice(card: EmbedCard, first: number, end: number): EmbedCard;
/** Which chrome a rendered card carries: a whole card carries all of it. */
export declare function embedCardSliceParts(card: EmbedCard): EmbedCardSliceParts;
