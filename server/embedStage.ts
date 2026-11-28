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
// - `EMBED_LOOKUPS` (#87): one entry per provider. `endpoint` names the
//   oEmbed request for a card (null declines — Mastodon builds it on the
//   embed's own instance host); `capture` turns the parsed response into the
//   captured card (post text for X/Bluesky/Mastodon goes through the
//   article sanitizer + inline-run parsing there), or null when unusable.
// - `thumbnailUrls` in the result (#86): the provider's `thumbnail_url` for
//   each captured card, keyed by the card object in the returned blocks.
//   The stage never fetches it — #86 hands these to the asset stage so
//   thumbnails count toward the image caps and become `asset:img-…` refs.
import type { Block, InlineRun } from "../src/content/types";
import { EmbedCardBlock } from "../src/content/schema";
import { safeJsonFetch } from "./safeFetch";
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

/** The provider lookup table. #87 adds X, Bluesky and Mastodon. */
export const EMBED_LOOKUPS: readonly EmbedLookup[] = [youtubeLookup, vimeoLookup];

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
    const lookup = lookups.find((l) => l.providerId === card.provider.id);
    const endpoint = lookup?.endpoint(card) ?? null;
    if (lookup === undefined || endpoint === null || !responses.has(endpoint)) return card;
    let captured: LookupCapture | null;
    try {
      captured = lookup.capture(card, responses.get(endpoint));
    } catch {
      captured = null;
    }
    if (captured === null) return card;
    if (captured.thumbnailUrl !== undefined)
      thumbnailUrls.set(captured.card, captured.thumbnailUrl);
    return captured.card;
  });
  return { blocks: rewritten, thumbnailUrls, lookupCount };
}
