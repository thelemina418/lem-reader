import type { InlineRun } from "../src/content/types";
import { type EmbedCard } from "../src/content/embedCard";
/** The controlled placeholder href for card `n` (1-based). */
export declare function embedHref(n: number): string;
/** Parse a controlled placeholder href back to its card number, or null. */
export declare function embedNumberFromHref(href: string): number | null;
/** What a source provider makes of an embed's source URL. */
export interface SourceMatch {
    provider: EmbedCard["provider"];
    embedKind: EmbedCard["embedKind"];
    /** The original's canonical http(s) address. */
    url: string;
}
/** One provider's source-URL recognizer: claim the URL (returning its
 * canonical form) or decline with null. */
export type SourceProvider = (src: URL) => SourceMatch | null;
/** The ordered source-provider table. First claim wins. The X, Bluesky,
 * Instagram and Mastodon (any instance) iframe forms live in
 * server/postEmbeds.ts (#84). */
export declare const SOURCE_PROVIDERS: readonly SourceProvider[];
export interface RecognizeContext {
    /** Resolve a source attribute to an http(s) URL against the document base
     * (a protocol-relative `//host/…` reads as https when there is no base);
     * null when it does not resolve to http(s). */
    resolveUrl(raw: string | null | undefined): URL | null;
    /** A post's text markup → its paragraphs of inline runs, through the
     * shared sanitizer and inline parser (#84). Supplied by the caller (the
     * block walk owns the parser); without one, no post text is kept. */
    postText(html: string): InlineRun[][];
}
/** Options the caller supplies to detection. */
export interface DetectEmbedOptions {
    postText?: (html: string) => InlineRun[][];
}
export interface EmbedRecognizer {
    /** Diagnostic name. */
    id: string;
    /** Candidate elements on the original DOM. */
    selector: string;
    /** The card this element is, or null to decline. */
    recognize(el: Element, ctx: RecognizeContext): EmbedCard | null;
}
/** The ordered element-recognizer table (the extension point). The
 * blockquote fallbacks (server/postEmbeds.ts, #84) come first. */
export declare const EMBED_RECOGNIZERS: readonly EmbedRecognizer[];
/**
 * detectEmbedCards — recognize every embed in `document` (see the module
 * comment), rewrite each into the controlled placeholder in place, and
 * return the cards in placeholder order: index i is `#embed-(i+1)`.
 */
export declare function detectEmbedCards(document: Document, recognizers?: readonly EmbedRecognizer[], options?: DetectEmbedOptions): EmbedCard[];
