import type { EmbedRecognizer, SourceProvider } from "./embedCards";
/** Blockquote fallbacks, ahead of the media fallback in EMBED_RECOGNIZERS
 * (a fallback's own script/iframe siblings are not part of the post). */
export declare const POST_RECOGNIZERS: readonly EmbedRecognizer[];
/** The post providers' iframe forms, for SOURCE_PROVIDERS. */
export declare const POST_SOURCE_PROVIDERS: readonly SourceProvider[];
