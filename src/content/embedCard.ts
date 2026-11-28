// src/content/embedCard.ts
// Spec #81 / ADR 0015 — the embed card's reading text and its words.
//
// The text stream holds a card's title, then its post text paragraphs, and
// NOTHING else: provider label, author line, notices and link text are card
// chrome. Every per-kind switch that walks reading text (text stream,
// highlight slicer, footnote offsets, read-aloud, capture) reads the card's
// text through `embedCardParagraphs`, so they can never disagree about order.
import type { Block, InlineRun } from "./schema";
import { forEachContentBlock, mapContentBlocks } from "./blockTree";

export type EmbedCard = Extract<Block, { kind: "embed-card" }>;

/** Visit every embed card in document order (top level, quotations, list
 * items). */
export function forEachEmbedCard(blocks: readonly Block[], fn: (card: EmbedCard) => void): void {
  forEachContentBlock(blocks, (block) => {
    if (block.kind === "embed-card") fn(block);
  });
}

/** Map every embed card through `fn`; every other content block keeps its
 * identity. */
export function mapEmbedCards(blocks: readonly Block[], fn: (card: EmbedCard) => Block): Block[] {
  return mapContentBlocks(blocks, (block) => (block.kind === "embed-card" ? fn(block) : block));
}

/** What a card is, whatever it captured: its provider and original address
 * (a card whose capture improved, or whose text changed, is the same card). */
export function embedCardKey(card: EmbedCard): string {
  return `${card.provider.id} ${card.url}`;
}

/** The card's reading paragraphs in stream order: title (if any), then each
 * post text paragraph. Empty for a card that captured no text. */
export function embedCardParagraphs(card: EmbedCard): InlineRun[][] {
  const paragraphs: InlineRun[][] = [];
  if (card.title !== undefined) paragraphs.push(card.title);
  if (card.text !== undefined) paragraphs.push(...card.text);
  return paragraphs;
}

/** What the card is, in words — the group's accessible name ("YouTube video",
 * "Bluesky post", "Embedded content from media.example.org"). */
export function embedCardLabel(card: EmbedCard): string {
  const name = card.provider.name;
  switch (card.embedKind) {
    case "video":
      return `${name} video`;
    case "post":
      return `${name} post`;
    case "other":
      return `Embedded content from ${name}`;
  }
}

/** The open-original link's visible text ("Watch on YouTube"). The rendered
 * link adds that it opens a new tab. */
export function embedCardLinkText(card: EmbedCard): string {
  return card.embedKind === "video"
    ? `Watch on ${card.provider.name}`
    : `Open on ${card.provider.name}`;
}

/** The on-card notice a not-captured card shows ("YouTube video — not
 * captured. Open the original."); undefined for a card that has content. */
export function embedCardNotice(card: EmbedCard): string | undefined {
  if (card.capture !== "not-captured") return undefined;
  return `${embedCardLabel(card)} — not captured. Open the original.`;
}

/** "a" or "an" before `word`, by how it is said: a vowel ("an Instagram
 * post"), or a letter name that starts with one ("an X post", "an SVT
 * video"). */
function indefiniteArticle(word: string): "a" | "an" {
  const initialism = /^[A-Z]+(?![a-z])/.exec(word)?.[0];
  if (initialism !== undefined && initialism.length <= 4) {
    return /^[AEFHILMNORSX]/.test(initialism) ? "an" : "a";
  }
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

/** Issue #86 — the stored thumbnail's alt. Decorative ("") when the card's
 * title already says what the video is; otherwise it names the card ("Thumbnail
 * for a YouTube video by A Channel", "Thumbnail for an Instagram post",
 * "Thumbnail for embedded content from media.example.org"). */
export function embedThumbnailAlt(card: EmbedCard): string {
  if (card.title !== undefined) return "";
  const by = card.author !== undefined ? ` by ${card.author.name}` : "";
  const what =
    card.embedKind === "other"
      ? `embedded content from ${card.provider.name}`
      : `${indefiniteArticle(card.provider.name)} ${embedCardLabel(card)}`;
  return `Thumbnail for ${what}${by}`;
}

/** The card's group name: what it is, and by whom when that is known
 * ("Bluesky post by Rowan Vale"). */
export function embedCardGroupName(card: EmbedCard): string {
  const label = embedCardLabel(card);
  return card.author !== undefined ? `${label} by ${card.author.name}` : label;
}

// ── Split cards (spec #81 / issue #84) ───────────────────────────────────
// A post taller than a page splits between its reading paragraphs, as a
// quotation does. A slice is still an embed-card block (the projection
// keeps the kind, so every per-kind switch handles it), holding only the
// paragraphs on its page; which card chrome it carries — the header (label
// and author line) stays with the first part, the media note and open
// link with the last — rides this side table, never the canonical schema.

export interface EmbedCardSliceParts {
  /** The slice opens the card: it carries the label and author line. */
  head: boolean;
  /** The slice closes the card: it carries the media note and open link. */
  tail: boolean;
}

const sliceParts = new WeakMap<EmbedCard, EmbedCardSliceParts>();

/** A slice of `card` holding reading paragraphs [first, end) (indices into
 * embedCardParagraphs). */
export function embedCardSlice(card: EmbedCard, first: number, end: number): EmbedCard {
  const paragraphs = embedCardParagraphs(card);
  const hasTitle = card.title !== undefined;
  const titleIncluded = hasTitle && first === 0 && end > 0;
  const textStart = Math.max(0, first - (hasTitle ? 1 : 0));
  const textEnd = Math.max(0, end - (hasTitle ? 1 : 0));
  const text = (card.text ?? []).slice(textStart, textEnd);
  const slice: EmbedCard = { ...card };
  if (!titleIncluded) delete slice.title;
  if (text.length > 0) slice.text = text;
  else delete slice.text;
  sliceParts.set(slice, { head: first === 0, tail: end >= paragraphs.length });
  return slice;
}

/** Which chrome a rendered card carries: a whole card carries all of it. */
export function embedCardSliceParts(card: EmbedCard): EmbedCardSliceParts {
  return sliceParts.get(card) ?? { head: true, tail: true };
}
