// src/content/embedCard.ts
// Spec #81 / ADR 0015 — the embed card's reading text and its words.
//
// The text stream holds a card's title, then its post text paragraphs, and
// NOTHING else: provider label, author line, notices and link text are card
// chrome. Every per-kind switch that walks reading text (text stream,
// highlight slicer, footnote offsets, read-aloud, capture) reads the card's
// text through `embedCardParagraphs`, so they can never disagree about order.
import type { Block, InlineRun } from "./schema";

export type EmbedCard = Extract<Block, { kind: "embed-card" }>;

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

/** Issue #86 — the stored thumbnail's alt. Decorative ("") when the card's
 * title already says what the video is; otherwise it names the card ("Thumbnail
 * for a YouTube video by A Channel"). */
export function embedThumbnailAlt(card: EmbedCard): string {
  if (card.title !== undefined) return "";
  const by = card.author !== undefined ? ` by ${card.author.name}` : "";
  return `Thumbnail for a ${embedCardLabel(card)}${by}`;
}
