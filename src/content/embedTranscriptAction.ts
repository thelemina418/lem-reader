// src/content/embedTranscriptAction.ts
// Issue #88 (spec #81) — "Add transcript to library" on a YouTube embed
// card. The card's canonical watch URL rides the existing transcript-as-
// article path (#39): addToLibrary's url arm, which routes a YouTube id to
// the transcript ingest and dedupes by the server-derived `yt-` id.
//
// The outcome union is the whole policy surface the reader renders copy
// from; it never throws. Nothing here touches the current article.
import { addToLibrary } from "../ingestion/addToLibrary";
import { STORAGE_SAVE_FAILED_COPY, mapReasonToCopy } from "../ingestion/ingestCopy";
import type { IngestionFailureReason } from "../ingestion/types";
import { extractYouTubeVideoId } from "../ingestion/youtube";
import type { EmbedCard } from "./embedCard";
import type { CanonicalArticle } from "./schema";

export type CardTranscriptOutcome =
  | { outcome: "added"; articleId: string }
  | {
      outcome: "already-in-library";
      /** The existing article, when known (the Open target). */
      articleId?: string;
    }
  | { outcome: "failed"; message: string };

export const CARD_TRANSCRIPT_REQUEST_FAILED =
  "Couldn't add the transcript. Nothing was changed — try again later.";

/** The action's own calm voice for the catalog reasons whose shipped
 * phrases assume an article page (the mapFeedReasonToCopy precedent): the
 * reader asked for a video's transcript, not a page. Everything else is
 * already video-shaped or neutral. */
export function mapCardTranscriptReasonToCopy(reason: IngestionFailureReason): string {
  switch (reason) {
    case "fetch-failed":
      return "Couldn't reach YouTube for this video's transcript. Nothing was changed — try again later.";
    case "response-too-large":
      return "This video's transcript is too large to add.";
    case "unsupported-content-type":
    case "extraction-unsupported":
    case "round-trip-anchor-failed":
      return "Couldn't reliably read this video's transcript.";
    default:
      return mapReasonToCopy(reason);
  }
}

/** The video id of a card that offers the action — a YouTube card whose
 * URL names a valid video — or null for every other card. */
export function transcriptVideoIdForCard(card: EmbedCard): string | null {
  if (card.provider.id !== "youtube") return null;
  return extractYouTubeVideoId(card.url);
}

/** The id of the library article that is this video, matched by video id
 * across every address form (source URL or a remembered alias). Pure; reads
 * the library snapshot the reader already holds. */
export function libraryArticleIdForVideo(
  articles: readonly CanonicalArticle[],
  videoId: string,
): string | undefined {
  for (const article of articles) {
    const { sourceUrl, sourceAliases } = article.provenance;
    const addresses = [...(sourceUrl !== undefined ? [sourceUrl] : []), ...(sourceAliases ?? [])];
    if (addresses.some((address) => extractYouTubeVideoId(address) === videoId)) return article.id;
  }
  return undefined;
}

/** Add the card's video to the library as a transcript article. */
export async function addCardTranscript(card: EmbedCard): Promise<CardTranscriptOutcome> {
  try {
    const outcome = await addToLibrary({ kind: "url", url: card.url });
    if (outcome.outcome === "saved-article") {
      return { outcome: "added", articleId: outcome.articleId };
    }
    if (outcome.outcome === "refused") {
      if (outcome.reason === "already-in-library") {
        return outcome.existingArticleId !== undefined
          ? { outcome: "already-in-library", articleId: outcome.existingArticleId }
          : { outcome: "already-in-library" };
      }
      return { outcome: "failed", message: mapCardTranscriptReasonToCopy(outcome.reason) };
    }
    if (outcome.outcome === "failed") {
      return { outcome: "failed", message: STORAGE_SAVE_FAILED_COPY };
    }
    // The url arm never yields a book.
    return { outcome: "failed", message: CARD_TRANSCRIPT_REQUEST_FAILED };
  } catch {
    return { outcome: "failed", message: CARD_TRANSCRIPT_REQUEST_FAILED };
  }
}
