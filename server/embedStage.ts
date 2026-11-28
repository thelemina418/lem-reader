// server/embedStage.ts
// Spec #81 / ADR 0015 / issue #85 — the embed stage: provider lookups at
// ingest that turn a detected embed card (server/embedCards.ts) into a
// CAPTURED card. Runs on URL, paste and HTML-upload ingest, right before the
// asset stage and under the same article media deadline and abort signal
// (server/ingest.ts). EPUB, Markdown, PDF and transcript ingest never run it.
//
// Every lookup goes through safeJsonFetch — the guarded fetch core's JSON
// profile (private/internal/metadata refusal on every redirect hop, IP pin,
// JSON content-type gate, byte cap on Content-Length and while reading, no
// cookies, no referrer). A lookup that fails, is refused, times out, or
// falls past the lookup cap or the deadline leaves its card exactly as the
// page's markup made it (from-markup or not-captured). The stage never
// throws for a lookup and never fails the ingest.
//
// Provider responses are untrusted data: only named string fields are read;
// titles and author names are plain text (never parsed as markup); the
// oEmbed `html` is never stored or rendered.
//
// ── Extension points ─────────────────────────────────────────────────────
// - `EMBED_LOOKUPS`: one entry per provider. `endpoint` names the request
//   for a card (null declines); `capture` turns the parsed response into the
//   captured card, or null when unusable. Posts (#87): X and Bluesky read
//   the oEmbed `html`'s blockquote fallback with the page-markup
//   recognizers (server/postEmbeds.ts), so post text goes through the
//   article sanitizer + inline-run parsing; Mastodon asks the embed's own
//   instance for the status (its oEmbed html carries no post text). A post's
//   published time comes from X's snowflake id, Bluesky's TID record key or
//   Mastodon's `created_at`.
// - `thumbnailUrls` in the result (#86): the provider's `thumbnail_url` for
//   each captured card, keyed by the card object in the returned blocks.
//   The stage never fetches it — #86 hands these to the asset stage so
//   thumbnails count toward the image caps and become `asset:img-…` refs.
import type { Block, InlineRun } from "../src/content/types";
import { EmbedCardBlock } from "../src/content/schema";
import { JSDOM } from "jsdom";
import { safeJsonFetch } from "./safeFetch";
import { detectEmbedCards } from "./embedCards";
import { POST_RECOGNIZERS } from "./postEmbeds";
import { postTextParagraphs } from "./htmlToBlocks";
import { EMBED_LOOKUP_CONCURRENCY, MAX_EMBED_LOOKUPS_PER_ARTICLE } from "./limits";

export type EmbedCard = Extract<Block, { kind: "embed-card" }>;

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

// ── Untrusted-field readers ──────────────────────────────────────────────

const MAX_PLAIN_TEXT_CHARS = 500;

/** A response field as plain text: a string, control characters dropped,
 * whitespace collapsed, trimmed, capped; undefined when absent or empty.
 * Never parsed as markup — "<b>x</b>" stays those literal characters. */
export function plainTextField(response: unknown, field: string): string | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const raw = (response as Record<string, unknown>)[field];
  if (typeof raw !== "string") return undefined;
  const text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return undefined;
  return text.length > MAX_PLAIN_TEXT_CHARS
    ? `${text.slice(0, MAX_PLAIN_TEXT_CHARS - 1).trimEnd()}…`
    : text;
}

/** A response field as an http(s) URL, or undefined. */
export function httpUrlField(response: unknown, field: string): string | undefined {
  const raw = plainTextField(response, field);
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function plainRuns(text: string): InlineRun[] {
  return [{ text, marks: [] }];
}

/** The shared oEmbed video capture: title (inline runs, plain text) and
 * author (plain-text name, optional profile URL). Null when the response
 * has neither, or the result would not be a valid card. */
function captureVideo(card: EmbedCard, response: unknown): LookupCapture | null {
  const title = plainTextField(response, "title");
  const authorName = plainTextField(response, "author_name");
  if (title === undefined && authorName === undefined) return null;
  const authorUrl = httpUrlField(response, "author_url");
  const captured: EmbedCard = {
    ...card,
    ...(title !== undefined ? { title: plainRuns(title) } : {}),
    ...(authorName !== undefined
      ? { author: { name: authorName, ...(authorUrl !== undefined ? { url: authorUrl } : {}) } }
      : {}),
    capture: "captured",
  };
  const parsed = EmbedCardBlock.safeParse(captured);
  if (!parsed.success) return null;
  const thumbnailUrl = httpUrlField(response, "thumbnail_url");
  return { card: captured, ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}) };
}

// ── Providers ────────────────────────────────────────────────────────────

/** YouTube's public oEmbed, asked about the card's canonical watch URL. */
const youtubeLookup: EmbedLookup = {
  providerId: "youtube",
  endpoint(card) {
    const endpoint = new URL("https://www.youtube.com/oembed");
    endpoint.searchParams.set("url", card.url);
    endpoint.searchParams.set("format", "json");
    return endpoint.href;
  },
  capture: captureVideo,
};

/** Vimeo's public oEmbed, asked about the video page (an unlisted video's
 * hash path kept; a start-time fragment dropped). */
const vimeoLookup: EmbedLookup = {
  providerId: "vimeo",
  endpoint(card) {
    const page = new URL(card.url);
    page.hash = "";
    const endpoint = new URL("https://vimeo.com/api/oembed.json");
    endpoint.searchParams.set("url", page.href);
    return endpoint.href;
  },
  capture: captureVideo,
};

// ── Posts (#87) ──────────────────────────────────────────────────────────

/** What a post lookup adds beyond the post's text and author line. */
interface PostExtras {
  publishedAt?: string;
  mediaNotShown?: boolean;
}

/** An ISO datetime for epoch `ms`, or undefined when it is not a plausible
 * post time (before `notBefore`, or more than a day in the future). */
function plausibleTime(ms: number, notBefore: number): string | undefined {
  if (!Number.isFinite(ms) || ms < notBefore || ms > Date.now() + 86_400_000) return undefined;
  return new Date(ms).toISOString();
}

/** The captured post card: `post` supplies text and author; the response's
 * author_url (http(s) only) becomes the author's profile link. Null when
 * the result would not be a valid card. */
function capturedPost(
  card: EmbedCard,
  post: Pick<EmbedCard, "author" | "text">,
  response: unknown,
  extras: PostExtras,
): LookupCapture | null {
  if (post.text === undefined || post.text.length === 0) return null;
  const authorUrl = httpUrlField(response, "author_url");
  const authorName = plainTextField(response, "author_name");
  const author =
    post.author !== undefined
      ? { ...post.author, ...(authorUrl !== undefined ? { url: authorUrl } : {}) }
      : authorName !== undefined
        ? { name: authorName, ...(authorUrl !== undefined ? { url: authorUrl } : {}) }
        : undefined;
  const captured: EmbedCard = {
    kind: card.kind,
    embedKind: card.embedKind,
    provider: card.provider,
    url: card.url,
    ...(author !== undefined ? { author } : {}),
    text: post.text,
    ...(extras.publishedAt !== undefined ? { publishedAt: extras.publishedAt } : {}),
    ...(extras.mediaNotShown === true ? { mediaNotShown: true as const } : {}),
    capture: "captured",
  };
  return EmbedCardBlock.safeParse(captured).success ? { card: captured } : null;
}

/** The oEmbed `html` as a throwaway document (never stored or rendered; no
 * scripts run and no resources load), or null when there is none. */
function oembedDocument(response: unknown): Document | null {
  if (typeof response !== "object" || response === null) return null;
  const html = (response as Record<string, unknown>).html;
  if (typeof html !== "string" || html.trim().length === 0) return null;
  return new JSDOM(html).window.document;
}

/** The post carried by an oEmbed `html` blockquote fallback, read by the
 * SAME recognizers as the page's own markup (#84) — so its text goes
 * through the article sanitizer and inline-run parsing, and only text,
 * line breaks and http(s) links survive. */
function postFromBlockquote(
  card: EmbedCard,
  document: Document,
): Pick<EmbedCard, "author" | "text" | "mediaNotShown"> | null {
  const found = detectEmbedCards(document, POST_RECOGNIZERS, {
    postText: (html) => postTextParagraphs(html),
  });
  return found.find((c) => c.provider.id === card.provider.id && c.text !== undefined) ?? null;
}

/** X's post id → its creation time: a snowflake id carries its millisecond
 * timestamp (ids from before November 2010 do not, and give none). */
function snowflakeTime(card: EmbedCard): string | undefined {
  const id = /\/status(?:es)?\/(\d+)\/?$/.exec(new URL(card.url).pathname)?.[1];
  if (id === undefined) return undefined;
  const ms = Number(BigInt(id) >> 22n) + 1_288_834_974_657;
  return plausibleTime(ms, Date.UTC(2010, 10, 4));
}

/** X's public oEmbed. The html's tweet blockquote carries the text and
 * author line; a `pic.twitter.com` link in it marks attached media. */
const xLookup: EmbedLookup = {
  providerId: "x",
  endpoint(card) {
    const endpoint = new URL("https://publish.twitter.com/oembed");
    endpoint.searchParams.set("url", card.url);
    endpoint.searchParams.set("omit_script", "true");
    endpoint.searchParams.set("dnt", "true");
    return endpoint.href;
  },
  capture(card, response) {
    const document = oembedDocument(response);
    if (document === null) return null;
    const mediaNotShown = Array.from(document.querySelectorAll("a")).some((a) =>
      /^\s*pic\.(?:twitter|x)\.com\//i.test(a.textContent ?? ""),
    );
    const post = postFromBlockquote(card, document);
    if (post === null) return null;
    const publishedAt = snowflakeTime(card);
    return capturedPost(card, post, response, {
      ...(publishedAt !== undefined ? { publishedAt } : {}),
      mediaNotShown,
    });
  },
};

const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

/** A Bluesky post's record key → its creation time: a TID key carries its
 * microsecond timestamp (atproto TID encoding). Other keys give none. */
function tidTime(card: EmbedCard): string | undefined {
  const rkey = /\/post\/([^/]+)\/?$/.exec(new URL(card.url).pathname)?.[1];
  if (rkey === undefined || !/^[234567a-j][234567a-z]{12}$/.test(rkey)) return undefined;
  let value = 0n;
  for (const ch of rkey) value = (value << 5n) | BigInt(TID_ALPHABET.indexOf(ch));
  const ms = Number((value >> 10n) / 1000n);
  return plausibleTime(ms, Date.UTC(2022, 0, 1));
}

/** Bluesky's public oEmbed. The html's bluesky-embed blockquote carries the
 * text and author line; its "[image or embed]" marker (read by the
 * blockquote recognizer) marks attached media. */
const blueskyLookup: EmbedLookup = {
  providerId: "bluesky",
  endpoint(card) {
    const endpoint = new URL("https://embed.bsky.app/oembed");
    endpoint.searchParams.set("url", card.url);
    endpoint.searchParams.set("format", "json");
    return endpoint.href;
  },
  capture(card, response) {
    const document = oembedDocument(response);
    const post = document === null ? null : postFromBlockquote(card, document);
    if (post === null) return null;
    const publishedAt = tidTime(card);
    return capturedPost(card, post, response, {
      ...(publishedAt !== undefined ? { publishedAt } : {}),
      mediaNotShown: post.mediaNotShown === true,
    });
  },
};

/** The status id and instance of a Mastodon card's canonical URL. */
function mastodonStatus(card: EmbedCard): { host: string; id: string } | null {
  const url = new URL(card.url);
  const id = /^\/(?:@[^/]+|users\/[^/]+\/statuses)\/(\d+)\/?$/.exec(url.pathname)?.[1];
  return url.protocol === "https:" && id !== undefined ? { host: url.host, id } : null;
}

/** A Mastodon instance's public status endpoint, on the embed's own host
 * (through the same guards as every lookup: an instance at a private,
 * internal or metadata address is refused). The instance's oEmbed html
 * carries no post text, so the status itself is asked for: its `content`
 * goes through the article sanitizer and inline-run parsing; the account's
 * names are plain text; a content warning (`spoiler_text`) opens the post
 * text as a plain "Content warning: …" paragraph; attached media sets the
 * media-not-shown notice. */
const mastodonLookup: EmbedLookup = {
  providerId: "mastodon",
  endpoint(card) {
    const status = mastodonStatus(card);
    return status === null ? null : `https://${status.host}/api/v1/statuses/${status.id}`;
  },
  capture(card, response) {
    const status = mastodonStatus(card);
    if (status === null || typeof response !== "object" || response === null) return null;
    const fields = response as Record<string, unknown>;
    const content = typeof fields.content === "string" ? fields.content : "";
    // A content warning is disclosed ahead of the post, as plain text.
    const spoiler = plainTextField(response, "spoiler_text");
    const text = [
      ...(spoiler !== undefined ? [plainRuns(`Content warning: ${spoiler}`)] : []),
      ...postTextParagraphs(content),
    ];
    const account = fields.account;
    const acct = plainTextField(account, "acct");
    const name = plainTextField(account, "display_name") ?? plainTextField(account, "username");
    const profile = httpUrlField(account, "url");
    const handle =
      acct === undefined ? undefined : acct.includes("@") ? `@${acct}` : `@${acct}@${status.host}`;
    const created = plainTextField(response, "created_at");
    const publishedAt =
      created === undefined ? undefined : plausibleTime(Date.parse(created), Date.UTC(2016, 0, 1));
    const media = fields.media_attachments;
    return capturedPost(
      card,
      {
        text,
        ...(name !== undefined
          ? {
              author: {
                name,
                ...(handle !== undefined ? { handle } : {}),
                ...(profile !== undefined ? { url: profile } : {}),
              },
            }
          : {}),
      },
      null,
      {
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        mediaNotShown: Array.isArray(media) && media.length > 0,
      },
    );
  },
};

/** A provider's well-known still for a card whose lookup gave none (failed,
 * skipped, or no `thumbnail_url`): YouTube serves every video's at
 * `i.ytimg.com/vi/<id>/hqdefault.jpg`. Like a lookup's, it is only a URL
 * for the asset stage — never fetched here, never stored as a remote src. */
function wellKnownThumbnailUrl(card: EmbedCard): string | undefined {
  if (card.provider.id !== "youtube") return undefined;
  const id = new URL(card.url).searchParams.get("v");
  return id !== null && /^[A-Za-z0-9_-]{11}$/.test(id)
    ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    : undefined;
}

/** The provider lookup table. */
export const EMBED_LOOKUPS: readonly EmbedLookup[] = [
  youtubeLookup,
  vimeoLookup,
  xLookup,
  blueskyLookup,
  mastodonLookup,
];

// ── The stage ────────────────────────────────────────────────────────────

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

/** Map every embed card (top level, in quotations and list items) through
 * `fn`, preserving every other block by identity. */
function mapCards(blocks: Block[], fn: (card: EmbedCard) => EmbedCard): Block[] {
  return blocks.map((b): Block => {
    if (b.kind === "embed-card") return fn(b);
    if (b.kind === "blockquote") return { ...b, children: mapCards(b.children, fn) };
    if (b.kind === "bulleted-list" || b.kind === "numbered-list") {
      return { ...b, items: b.items.map((i) => ({ content: mapCards(i.content, fn) })) };
    }
    return b;
  });
}

/** Visit every embed card in document order (top level, quotations, list
 * items). */
function forEachCard(blocks: Block[], fn: (card: EmbedCard) => void): void {
  for (const b of blocks) {
    if (b.kind === "embed-card") fn(b);
    else if (b.kind === "blockquote") forEachCard(b.children, fn);
    else if (b.kind === "bulleted-list" || b.kind === "numbered-list") {
      for (const item of b.items) forEachCard(item.content, fn);
    }
  }
}

/** A signal that aborts with `parent` or at `deadlineAt`; `dispose` clears
 * the timer so a finished stage leaves nothing scheduled. */
function stageSignal(
  parent: AbortSignal | undefined,
  deadlineAt: number | undefined,
): { signal: AbortSignal; expired: () => boolean; dispose: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", onParentAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (deadlineAt !== undefined && !controller.signal.aborted) {
    const ms = deadlineAt - Date.now();
    if (ms <= 0) controller.abort(new Error("embed-stage-deadline"));
    else timer = setTimeout(() => controller.abort(new Error("embed-stage-deadline")), ms);
  }
  return {
    signal: controller.signal,
    expired: () =>
      controller.signal.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt),
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * runEmbedStage — look up every card a provider in `lookups` serves, in
 * document order, at most `maxLookups` distinct requests (a URL embedded
 * twice is asked once), EMBED_LOOKUP_CONCURRENCY at a time, under the
 * stage signal/deadline. Captured cards replace their originals; every
 * other card is returned unchanged.
 */
export async function runEmbedStage(
  blocks: Block[],
  options: EmbedStageOptions = {},
): Promise<EmbedStageResult> {
  const lookups = options.lookups ?? EMBED_LOOKUPS;
  const maxLookups = options.maxLookups ?? MAX_EMBED_LOOKUPS_PER_ARTICLE;

  // Collect distinct requests in document order.
  const requests: Array<{ endpoint: string; lookup: EmbedLookup; card: EmbedCard }> = [];
  const seen = new Set<string>();
  forEachCard(blocks, (card) => {
    const lookup = lookups.find((l) => l.providerId === card.provider.id);
    const endpoint = lookup?.endpoint(card) ?? null;
    if (lookup !== undefined && endpoint !== null && !seen.has(endpoint)) {
      seen.add(endpoint);
      requests.push({ endpoint, lookup, card });
    }
  });
  const admitted = requests.slice(0, Math.max(0, maxLookups));

  const responses = new Map<string, unknown>();
  /** The card captured from its response, or null when it stays as it is. */
  const captureCard = (card: EmbedCard): LookupCapture | null => {
    const lookup = lookups.find((l) => l.providerId === card.provider.id);
    const endpoint = lookup?.endpoint(card) ?? null;
    if (lookup === undefined || endpoint === null || !responses.has(endpoint)) return null;
    try {
      return lookup.capture(card, responses.get(endpoint));
    } catch {
      return null;
    }
  };
  let lookupCount = 0;
  const stage = stageSignal(options.signal, options.deadlineAt);
  try {
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const request = admitted[cursor++];
        if (request === undefined || stage.expired()) return;
        lookupCount += 1;
        try {
          responses.set(
            request.endpoint,
            await safeJsonFetch(request.endpoint, { signal: stage.signal }),
          );
        } catch {
          // Failed, refused, timed out or aborted: the card stays as it is.
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(EMBED_LOOKUP_CONCURRENCY, admitted.length) }, () => worker()),
    );
  } finally {
    stage.dispose();
  }

  const thumbnailUrls = new Map<EmbedCard, string>();
  const rewritten = mapCards(blocks, (card) => {
    const result = captureCard(card) ?? { card };
    const thumbnailUrl = result.thumbnailUrl ?? wellKnownThumbnailUrl(result.card);
    if (thumbnailUrl !== undefined) thumbnailUrls.set(result.card, thumbnailUrl);
    return result.card;
  });
  return { blocks: rewritten, thumbnailUrls, lookupCount };
}
