// server/embedCards.ts
// Spec #81 / ADR 0015 — embed-card detection, the ONE seam every embed form
// feeds: provider iframes and media elements (#83), the providers' documented
// blockquote fallbacks (#84), and — later, in the ingest embed stage — the
// provider lookups that enrich a detected card (#85).
//
// Detection runs on the ORIGINAL source DOM, before Readability and the
// sanitizer (the linked-footnote precedent, server/footnoteLinks.ts): the
// sanitizer forbids iframe/object/embed and strips class and data
// attributes, and Readability drops non-video iframes, so nothing is
// recognizable afterwards. Pure DOM reading and rewriting: nothing is
// fetched or executed.
//
// Each recognized embed is replaced in place by a controlled placeholder —
// `<p><a href="#embed-N">label</a></p>` — that survives both passes, and
// the card detection found is kept in a side table at index N-1. The block
// walk (htmlToBlocks) turns a placeholder naming a detected card into that
// card. Readability still decides what is article content, so an embed in
// page chrome disappears with the chrome (story 8). Source links already
// shaped like the controlled form lose their href first (forgery guard).
//
// ── Extension point ──────────────────────────────────────────────────────
// `EMBED_RECOGNIZERS` is an ordered list of element recognizers: each names
// a CSS selector of candidates on the original DOM and turns a candidate
// into a card (or declines with null). The first recognizer to claim an
// element wins; an element inside one already replaced is gone. #84 adds
// blockquote-fallback recognizers AHEAD of the media fallback. Provider
// iframes are one level deeper: `SOURCE_PROVIDERS` maps an embed's source
// URL to its provider, kind and canonical original URL; a source no entry
// claims becomes an "other" card named after its host.
import type { Block, InlineRun } from "../src/content/types";
import { embedCardLabel } from "../src/content/embedCard";
import { POST_RECOGNIZERS, POST_SOURCE_PROVIDERS } from "./postEmbeds";

export type EmbedCard = Extract<Block, { kind: "embed-card" }>;

/** The controlled placeholder href for card `n` (1-based). */
export function embedHref(n: number): string {
  return `#embed-${n}`;
}

/** Parse a controlled placeholder href back to its card number, or null. */
export function embedNumberFromHref(href: string): number | null {
  const m = /^#embed-([1-9]\d*)$/.exec(href);
  return m ? Number(m[1]) : null;
}

// ── Source providers (iframe / object / embed / video / audio sources) ─────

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

function hostIs(url: URL, ...hosts: string[]): boolean {
  const host = url.hostname.toLowerCase();
  return hosts.some((h) => host === h || host === `www.${h}` || host === `m.${h}`);
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** A YouTube start time in seconds, from `start=90`, `t=90`, `t=90s` or
 * `t=1h2m3s`; null when absent or unreadable. */
function youtubeStartSeconds(url: URL): number | null {
  const raw = url.searchParams.get("start") ?? url.searchParams.get("t");
  if (raw === null) return null;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(raw.trim());
  if (m === null || raw.trim().length === 0) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 ? seconds : null;
}

const youtube: SourceProvider = (src) => {
  let id: string | undefined;
  if (hostIs(src, "youtube.com", "youtube-nocookie.com")) {
    const path = /^\/(?:embed|v|shorts|live)\/([^/?#]+)/.exec(src.pathname);
    if (path) id = path[1];
    else if (src.pathname === "/watch") id = src.searchParams.get("v") ?? undefined;
  } else if (hostIs(src, "youtu.be")) {
    id = src.pathname.slice(1).split("/")[0];
  }
  if (id === undefined || !YOUTUBE_ID.test(id)) return null;
  const watch = new URL("https://www.youtube.com/watch");
  watch.searchParams.set("v", id);
  const start = youtubeStartSeconds(src);
  if (start !== null) watch.searchParams.set("t", `${start}s`);
  return { provider: { id: "youtube", name: "YouTube" }, embedKind: "video", url: watch.href };
};

/** Vimeo's player: `player.vimeo.com/video/ID[?h=HASH][#t=…]` → the video
 * page (an unlisted video keeps its hash; a start time is kept). */
const vimeo: SourceProvider = (src) => {
  if (src.hostname.toLowerCase() !== "player.vimeo.com") return null;
  const id = /^\/video\/(\d+)/.exec(src.pathname)?.[1];
  if (id === undefined) return null;
  const hash = src.searchParams.get("h");
  const page = new URL(
    `https://vimeo.com/${id}${hash && /^[0-9a-f]+$/i.test(hash) ? `/${hash}` : ""}`,
  );
  const t = /^#t=(\w+)$/.exec(src.hash)?.[1];
  if (t !== undefined) page.hash = `t=${t}`;
  return { provider: { id: "vimeo", name: "Vimeo" }, embedKind: "video", url: page.href };
};

/** TikTok's embed player. TikTok's canonical video page needs the author's
 * handle, which the iframe does not carry, so the card opens the video's
 * own embed page (query dropped). */
const tiktok: SourceProvider = (src) => {
  if (!hostIs(src, "tiktok.com")) return null;
  const id = /^\/(?:embed(?:\/v2)?|player\/v1)\/(\d+)/.exec(src.pathname)?.[1];
  if (id === undefined) return null;
  return {
    provider: { id: "tiktok", name: "TikTok" },
    embedKind: "video",
    url: `https://www.tiktok.com/embed/v2/${id}`,
  };
};

/** Spotify's embed: `open.spotify.com/embed[-podcast]/TYPE/ID` → the item's
 * page. Tracks, episodes, shows, albums and playlists are all "other". */
const spotify: SourceProvider = (src) => {
  if (src.hostname.toLowerCase() !== "open.spotify.com") return null;
  const m =
    /^\/embed(?:-podcast)?\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/.exec(
      src.pathname,
    );
  if (m === null) return null;
  return {
    provider: { id: "spotify", name: "Spotify" },
    embedKind: "other",
    url: `https://open.spotify.com/${m[1]}/${m[2]}`,
  };
};

/** The ordered source-provider table. First claim wins. The X, Bluesky,
 * Instagram and Mastodon (any instance) iframe forms live in
 * server/postEmbeds.ts (#84). */
export const SOURCE_PROVIDERS: readonly SourceProvider[] = [
  youtube,
  vimeo,
  tiktok,
  spotify,
  ...POST_SOURCE_PROVIDERS,
];

/** The "other" card for a source no provider claims, named after its host. */
function unknownSource(src: URL): SourceMatch {
  return {
    provider: { id: "unknown", name: src.hostname.replace(/^www\./i, "") },
    embedKind: "other",
    url: src.href,
  };
}

// ── Element recognizers ──────────────────────────────────────────────────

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

/** The media element's source: src (or a lazy loader's data-src), an
 * object's data, or a video/audio element's first <source>. */
function mediaSource(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "object") return el.getAttribute("data");
  const own = el.getAttribute("src") ?? el.getAttribute("data-src");
  if (own !== null && own.trim().length > 0) return own;
  if (tag === "video" || tag === "audio") {
    return el.querySelector("source[src]")?.getAttribute("src") ?? null;
  }
  return null;
}

/** Hidden or pixel-sized media (tag-manager and tracking frames) is not
 * content and becomes no card. */
function isHiddenMedia(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  const style = (el.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
  if (style.includes("display:none") || style.includes("visibility:hidden")) return true;
  const tiny = (attr: string) => {
    const v = el.getAttribute(attr);
    return v !== null && /^\s*[01](?:px)?\s*$/.test(v);
  };
  return tiny("width") || tiny("height");
}

/** Any iframe, object, embed, video or audio with an http(s) source: a
 * provider's card when SOURCE_PROVIDERS claims the source, else an "other"
 * card named after the source's host. Never captured — only a link is
 * known until a lookup (#85) or markup fallback (#84) supplies content. */
const mediaElements: EmbedRecognizer = {
  id: "media-element",
  selector: "iframe, object, embed, video, audio",
  recognize(el, ctx) {
    if (isHiddenMedia(el)) return null;
    const src = ctx.resolveUrl(mediaSource(el));
    if (src === null) return null;
    const match =
      SOURCE_PROVIDERS.reduce<SourceMatch | null>(
        (found, provider) => found ?? provider(src),
        null,
      ) ?? unknownSource(src);
    return {
      kind: "embed-card",
      embedKind: match.embedKind,
      provider: match.provider,
      url: match.url,
      capture: "not-captured",
    };
  },
};

/** The ordered element-recognizer table (the extension point). The
 * blockquote fallbacks (server/postEmbeds.ts, #84) come first. */
export const EMBED_RECOGNIZERS: readonly EmbedRecognizer[] = [...POST_RECOGNIZERS, mediaElements];

// ── Detection + placeholder rewrite ──────────────────────────────────────

/** Wrappers a placeholder may stand in for when they hold nothing but the
 * embed (a short link-only div would otherwise be dropped by Readability's
 * conditional cleaning). Landmarks and sections are never climbed. */
const CLIMBABLE = new Set(["div", "span", "p", "center", "figure"]);

function holdsOnly(parent: Element, child: Element): boolean {
  for (const node of Array.from(parent.childNodes)) {
    if (node === child) continue;
    if (node.nodeType === 3 && (node.textContent ?? "").trim().length === 0) continue;
    if (node.nodeType === 8) continue; // comment
    if (node.nodeType === 1) {
      const tag = (node as Element).tagName.toLowerCase();
      if (tag === "br" || tag === "script" || tag === "style") continue;
      // A figure's caption travels with the card (see replaceWithPlaceholder).
      if (tag === "figcaption" && parent.tagName.toLowerCase() === "figure") continue;
    }
    return false;
  }
  return true;
}

/** The outermost element the placeholder replaces: the embed itself, or the
 * chain of otherwise-empty wrappers around it. */
function replacementTarget(el: Element, body: Element): Element {
  let target = el;
  for (;;) {
    const parent = target.parentElement;
    if (parent === null || parent === body) return target;
    if (!CLIMBABLE.has(parent.tagName.toLowerCase())) return target;
    if (!holdsOnly(parent, target)) return target;
    target = parent;
  }
}

/** Copy what Readability judges a node by (its class and id weights and its
 * visibility) from the replaced wrapper onto the placeholder, so the card's
 * fate as content-or-chrome is the embed's own. */
const JUDGED_ATTRIBUTES = ["class", "id", "hidden", "style", "aria-hidden"] as const;

function replaceWithPlaceholder(
  document: Document,
  target: Element,
  n: number,
  label: string,
): void {
  const a = document.createElement("a");
  a.setAttribute("href", embedHref(n));
  a.textContent = label;
  // Inside a paragraph the bare link stands in (a nested <p> would split the
  // author's paragraph on re-parse); the walk hoists the card after the
  // paragraph's own text.
  if (target.parentElement?.closest("p") != null) {
    target.replaceWith(a);
    return;
  }
  const p = document.createElement("p");
  for (const attr of JUDGED_ATTRIBUTES) {
    const value = target.getAttribute(attr);
    if (value !== null) p.setAttribute(attr, value);
  }
  p.appendChild(a);
  // A figure's caption is the author's own text: keep it, as a paragraph
  // after the card.
  const captions =
    target.tagName.toLowerCase() === "figure"
      ? Array.from(target.querySelectorAll("figcaption")).filter(
          (c) => (c.textContent ?? "").trim().length > 0,
        )
      : [];
  const captionParagraphs = captions.map((caption) => {
    const cp = document.createElement("p");
    while (caption.firstChild) cp.appendChild(caption.firstChild);
    return cp;
  });
  target.replaceWith(p, ...captionParagraphs);
}

function contextFor(document: Document, options: DetectEmbedOptions): RecognizeContext {
  const base = /^https?:/i.test(document.baseURI) ? document.baseURI : undefined;
  return {
    postText: options.postText ?? (() => []),
    resolveUrl(raw) {
      const value = raw?.trim();
      if (!value) return null;
      try {
        const url =
          base !== undefined
            ? new URL(value, base)
            : new URL(value.startsWith("//") ? `https:${value}` : value);
        return url.protocol === "http:" || url.protocol === "https:" ? url : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * detectEmbedCards — recognize every embed in `document` (see the module
 * comment), rewrite each into the controlled placeholder in place, and
 * return the cards in placeholder order: index i is `#embed-(i+1)`.
 */
export function detectEmbedCards(
  document: Document,
  recognizers: readonly EmbedRecognizer[] = EMBED_RECOGNIZERS,
  options: DetectEmbedOptions = {},
): EmbedCard[] {
  const body = document.body;
  if (body === null) return [];
  // Forgery guard: no source link may pose as a placeholder.
  for (const link of Array.from(body.querySelectorAll("a[href]"))) {
    if (embedNumberFromHref(link.getAttribute("href") ?? "") !== null) {
      link.removeAttribute("href");
    }
  }
  const ctx = contextFor(document, options);
  const found: EmbedCard[] = [];
  for (const recognizer of recognizers) {
    for (const el of Array.from(body.querySelectorAll(recognizer.selector))) {
      if (!el.isConnected) continue; // inside an embed already replaced
      const card = recognizer.recognize(el, ctx);
      if (card === null) continue;
      found.push(card);
      replaceWithPlaceholder(
        document,
        replacementTarget(el, body),
        found.length,
        embedCardLabel(card),
      );
    }
  }
  return found;
}
