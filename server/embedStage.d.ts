import type { Block } from "../src/content/types";
import { type EmbedCard } from "../src/content/embedCard";
/** What a lookup's response made of a card. */
export interface LookupCapture {
    /** The captured card (capture: "captured"). */
    card: EmbedCard;
    /** The response's `thumbnail_url`, http(s) only — for the asset stage
     * (#86); never fetched here and never stored as a remote src. */
    thumbnailUrl?: string;
}
/** One provider's lookup. */
export interface EmbedLookup {
    providerId: EmbedCard["provider"]["id"];
    /** The oEmbed request URL for `card`, or null to decline. */
    endpoint(card: EmbedCard): string | null;
    /** The captured card from the parsed (untrusted) response, or null when
     * the response carries nothing usable (the card then stays as it was). */
    capture(card: EmbedCard, response: unknown): LookupCapture | null;
}
/** A response field as plain text: a string, control characters dropped,
 * whitespace collapsed, trimmed, capped; undefined when absent or empty.
 * Never parsed as markup — "<b>x</b>" stays those literal characters. */
export declare function plainTextField(response: unknown, field: string): string | undefined;
/** A response field as an http(s) URL, or undefined. */
export declare function httpUrlField(response: unknown, field: string): string | undefined;
/** The provider lookup table. */
export declare const EMBED_LOOKUPS: readonly EmbedLookup[];
export interface EmbedStageOptions {
    /** The article's shared media abort signal (also given to the asset
     * stage). Lookups in flight abort; remaining cards stay as they are. */
    signal?: AbortSignal;
    /** Epoch ms by which the stage is done — the orchestrator passes its
     * share of the shared article deadline, so the asset stage keeps the
     * rest. Lookups in flight at this moment are aborted. Absent = no
     * deadline beyond each lookup's own timeout. */
    deadlineAt?: number;
    /** Lookups per article; defaults to MAX_EMBED_LOOKUPS_PER_ARTICLE. */
    maxLookups?: number;
    /** The provider table; defaults to EMBED_LOOKUPS. */
    lookups?: readonly EmbedLookup[];
}
export interface EmbedStageResult {
    blocks: Block[];
    /** #86 — each captured card's provider thumbnail URL, keyed by the card
     * object in `blocks`. Not fetched by this stage. */
    thumbnailUrls: Map<EmbedCard, string>;
    /** Requests actually sent (≤ maxLookups). */
    lookupCount: number;
}
/**
 * runEmbedStage — look up every card a provider in `lookups` serves, in
 * document order, at most `maxLookups` distinct requests (a URL embedded
 * twice is asked once), EMBED_LOOKUP_CONCURRENCY at a time, under the
 * stage signal/deadline. Captured cards replace their originals; every
 * other card is returned unchanged.
 */
export declare function runEmbedStage(blocks: Block[], options?: EmbedStageOptions): Promise<EmbedStageResult>;
