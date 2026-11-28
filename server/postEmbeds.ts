// server/postEmbeds.ts
// Spec #81 / issue #84 — social-post embeds, read from the page's own markup.
//
// Two tables feed server/embedCards.ts's extension points:
//
//   - POST_RECOGNIZERS: the providers' documented blockquote fallbacks (the
//     X/Twitter tweet blockquote, the Bluesky embed blockquote, the Instagram
//     media blockquote, the TikTok embed blockquote) and Mastodon's
//     `mastodon-embed` iframe/blockquote by class (#87; no post text, so a
//     not-captured card until its lookup). The fallback carries the
//     post's text and author line, so each becomes a FROM-MARKUP card with no
//     network. The post's text goes through the shared sanitizer and inline
//     parser (ctx.postText — only text, line breaks and http(s) links
//     survive); author names and handles are plain text. An Instagram
//     blockquote with no caption becomes a NOT-CAPTURED card.
//   - POST_SOURCE_PROVIDERS: the same providers' iframe forms (X's platform
//     embed, Bluesky's embed, Mastodon's `/embed` path on any instance,
//     Instagram's `/embed`). An iframe carries no text, so these are
//     not-captured link cards until a lookup (#85) supplies content.
//
// Pure DOM reading: nothing is fetched or executed.
import type { EmbedCard, EmbedRecognizer, SourceProvider } from "./embedCards";

type Author = NonNullable<EmbedCard["author"]>;

function hostIs(url: URL, ...hosts: string[]): boolean {
  const host = url.hostname.toLowerCase();
  return hosts.some((h) => host === h || host === `www.${h}` || host === `m.${h}`);
}

/** Plain text, whitespace collapsed and trimmed. */
function plain(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** The URL without its query and fragment (embed tracking parameters such
 * as `ref_src` and `utm_source` go). */
function withoutQuery(url: URL): string {
  const copy = new URL(url.href);
  copy.search = "";
  copy.hash = "";
  return copy.href;
}

/** The serialized markup of `nodes`, for ctx.postText. */
function htmlOf(nodes: readonly Node[]): string {
  return nodes
    .map((n) => (n.nodeType === 1 ? (n as Element).outerHTML : (n.textContent ?? "")))
    .join("");
}

/** A from-markup post card, or a not-captured one when no text survived. */
function postCard(
  fields: Omit<EmbedCard, "kind" | "capture" | "text">,
  text: EmbedCard["text"] | [],
): EmbedCard {
  return text !== undefined && text.length > 0
    ? { kind: "embed-card", ...fields, text, capture: "from-markup" }
    : { kind: "embed-card", ...fields, capture: "not-captured" };
}

/** Where a tweet/Bluesky blockquote's author line starts: the first
 * top-level text node opening with a dash ("— jack (@jack) …"). */
function trailerStart(blockquote: Element): number {
  const nodes = Array.from(blockquote.childNodes);
  const i = nodes.findIndex(
    (n) => n.nodeType === 3 && /^\s*[\u2014\u2013]/.test(n.textContent ?? ""),
  );
  return i === -1 ? nodes.length : i;
}

/** The post itself: everything before the author line. (Not just the
 * blockquote's paragraphs — hostile or sloppy markup can close a paragraph
 * early, and the rest of the post is still the post.) */
function postBody(blockquote: Element): Node[] {
  return Array.from(blockquote.childNodes).slice(0, trailerStart(blockquote));
}

/** The author line and what follows it, as plain text, e.g.
 * "— jack (@jack) March 21, 2006". */
function trailerText(blockquote: Element): string {
  return plain(
    Array.from(blockquote.childNodes)
      .slice(trailerStart(blockquote))
      .map((n) => n.textContent ?? "")
      .join(""),
  );
}

// ── X / Twitter ──────────────────────────────────────────────────────────

const TWEET_STATUS = /^\/[A-Za-z0-9_]{1,15}\/status(?:es)?\/\d+\/?$/;

/** `<blockquote class="twitter-tweet"><p>text</p>&mdash; Name (@handle)
 * <a href="https://twitter.com/handle/status/ID">date</a></blockquote>`. */
const tweetBlockquote: EmbedRecognizer = {
  id: "x-blockquote",
  selector: "blockquote.twitter-tweet, blockquote.twitter-video",
  recognize(el, ctx) {
    const status = Array.from(el.querySelectorAll("a[href]"))
      .map((a) => ctx.resolveUrl(a.getAttribute("href")))
      .reverse()
      .find(
        (u) => u !== null && hostIs(u, "twitter.com", "x.com") && TWEET_STATUS.test(u.pathname),
      );
    if (status === undefined || status === null) return null;
    const author = /^[—–-]\s*(.+?)\s*\((@[A-Za-z0-9_]{1,15})\)/.exec(trailerText(el));
    return postCard(
      {
        embedKind: "post",
        provider: { id: "x", name: "X" },
        url: withoutQuery(status),
        ...(author ? { author: { name: author[1]!, handle: author[2]! } } : {}),
      },
      ctx.postText(htmlOf(postBody(el))),
    );
  },
};

const xIframe: SourceProvider = (src) => {
  if (!hostIs(src, "platform.twitter.com")) return null;
  if (!/^\/embed\/(?:Tweet|index)\.html$/.test(src.pathname)) return null;
  const id = src.searchParams.get("id");
  if (id === null || !/^\d+$/.test(id)) return null;
  return {
    provider: { id: "x", name: "X" },
    embedKind: "post",
    url: `https://x.com/i/status/${id}`,
  };
};

// ── Bluesky ──────────────────────────────────────────────────────────────

const AT_POST =
  /^at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/;

function blueskyPostUrl(did: string, rkey: string): string {
  return `https://bsky.app/profile/${did}/post/${rkey}`;
}

/** Bluesky's embed snippet marks a post with media by ending its paragraph
 * with `<br><br><a href=post>[image or embed]</a>`. */
const BLUESKY_MEDIA_MARKER = "[image or embed]";

/** `blockquote` without Bluesky's media marker (as a link or as bare text),
 * and whether it had one. The marker is not the post's text. */
function withoutMediaMarker(blockquote: Element): { el: Element; hadMarker: boolean } {
  const el = blockquote.cloneNode(true) as Element;
  let hadMarker = false;
  for (const a of Array.from(el.querySelectorAll("a"))) {
    if (plain(a.textContent) === BLUESKY_MEDIA_MARKER) {
      a.remove();
      hadMarker = true;
    }
  }
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const value = n.nodeValue ?? "";
    if (value.includes(BLUESKY_MEDIA_MARKER)) {
      n.nodeValue = value.split(BLUESKY_MEDIA_MARKER).join("");
      hadMarker = true;
    }
  }
  return { el, hadMarker };
}

/** `<blockquote class="bluesky-embed" data-bluesky-uri="at://DID/app.bsky.
 * feed.post/RKEY"><p>text</p>&mdash; Name (<a href=profile>@handle</a>)
 * <a href=post>date</a></blockquote>`. */
const blueskyBlockquote: EmbedRecognizer = {
  id: "bluesky-blockquote",
  selector: "blockquote.bluesky-embed",
  recognize(el, ctx) {
    const uri = AT_POST.exec((el.getAttribute("data-bluesky-uri") ?? "").trim());
    let url: string | null = uri ? blueskyPostUrl(uri[1]!, uri[2]!) : null;
    let profile: URL | null = null;
    for (const a of Array.from(el.querySelectorAll(":scope > a[href]"))) {
      const href = ctx.resolveUrl(a.getAttribute("href"));
      if (href === null || !hostIs(href, "bsky.app")) continue;
      if (/^\/profile\/[^/]+\/post\/[^/]+\/?$/.test(href.pathname)) url ??= withoutQuery(href);
      else if (/^\/profile\/[^/]+\/?$/.test(href.pathname)) profile ??= href;
    }
    if (url === null) return null;
    const { el: post, hadMarker } = withoutMediaMarker(el);
    const author = /^[—–-]\s*(.+?)\s*\((@[^\s()]+)\)/.exec(trailerText(el));
    const authorField: Author | undefined = author
      ? {
          name: author[1]!,
          handle: author[2]!,
          ...(profile !== null ? { url: withoutQuery(profile) } : {}),
        }
      : undefined;
    return postCard(
      {
        embedKind: "post",
        provider: { id: "bluesky", name: "Bluesky" },
        url,
        ...(authorField ? { author: authorField } : {}),
        ...(hadMarker ? { mediaNotShown: true as const } : {}),
      },
      ctx.postText(htmlOf(postBody(post))),
    );
  },
};

const blueskyIframe: SourceProvider = (src) => {
  if (src.hostname.toLowerCase() !== "embed.bsky.app") return null;
  const m =
    /^\/embed\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)\/?$/.exec(
      src.pathname,
    );
  if (m === null) return null;
  return {
    provider: { id: "bluesky", name: "Bluesky" },
    embedKind: "post",
    url: blueskyPostUrl(m[1]!, m[2]!),
  };
};

// ── Mastodon (any instance) ──────────────────────────────────────────────

/** An instance's status embed: `/@user/ID/embed` (also a remote
 * `/@user@host/ID/embed`) or the older `/users/user/statuses/ID/embed`. */
const mastodonIframe: SourceProvider = (src) => {
  const m =
    /^(\/@[A-Za-z0-9_]+(?:@[A-Za-z0-9.-]+)?\/\d+)\/embed\/?$/.exec(src.pathname) ??
    /^(\/users\/[A-Za-z0-9_]+\/statuses\/\d+)\/embed\/?$/.exec(src.pathname);
  if (m === null || src.protocol !== "https:") return null;
  return {
    provider: { id: "mastodon", name: "Mastodon" },
    embedKind: "post",
    url: `https://${src.host}${m[1]}`,
  };
};

/** An instance's status page: `/@user/ID` (or `/@user@host/ID`) or the
 * older `/users/user/statuses/ID`, with or without `/embed`. */
const MASTODON_STATUS =
  /^(\/@[A-Za-z0-9_]+(?:@[A-Za-z0-9.-]+)?\/\d+|\/users\/[A-Za-z0-9_]+\/statuses\/\d+)(?:\/embed)?\/?$/;

function mastodonStatusUrl(url: URL | null): string | null {
  if (url === null || url.protocol !== "https:") return null;
  const m = MASTODON_STATUS.exec(url.pathname);
  return m ? `https://${url.host}${m[1]}` : null;
}

/** Mastodon's embed code, recognised by its `mastodon-embed` class: the
 * iframe (`src` = the status's `/embed`), or the 4.3+ blockquote that names
 * the post in `data-embed-url` and links to it, with no post text — so a
 * not-captured card until the lookup (#87) supplies the post. */
const mastodonEmbed: EmbedRecognizer = {
  id: "mastodon-embed",
  selector: "blockquote.mastodon-embed, iframe.mastodon-embed",
  recognize(el, ctx) {
    const url =
      mastodonStatusUrl(ctx.resolveUrl(el.getAttribute("data-embed-url"))) ??
      mastodonStatusUrl(ctx.resolveUrl(el.getAttribute("src"))) ??
      Array.from(el.querySelectorAll("a[href]"))
        .map((a) => mastodonStatusUrl(ctx.resolveUrl(a.getAttribute("href"))))
        .find((u) => u !== null) ??
      null;
    if (url === null) return null;
    return {
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "mastodon", name: "Mastodon" },
      url,
      capture: "not-captured",
    };
  },
};

// ── Instagram ────────────────────────────────────────────────────────────

const INSTAGRAM_POST = /^\/(p|reel|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/;

function instagramPostUrl(url: URL | null): string | null {
  if (url === null || !hostIs(url, "instagram.com")) return null;
  const m = INSTAGRAM_POST.exec(url.pathname);
  return m ? `https://www.instagram.com/${m[1]}/${m[2]}/` : null;
}

const SHARED_BY = /A (?:post|video|photo|reel) shared by\s+(.+?)\s*\((@[A-Za-z0-9._]+)\)/;

/** `<blockquote class="instagram-media" data-instgrm-permalink=…>`. The
 * current embed code carries only a "View this post on Instagram" link and
 * a "A post shared by Name (@handle)" line; older captioned codes carry the
 * caption as a paragraph whose text links to the post. The caption's links
 * to Instagram itself are the embed's chrome and read as plain text. */
const instagramBlockquote: EmbedRecognizer = {
  id: "instagram-blockquote",
  selector: "blockquote.instagram-media",
  recognize(el, ctx) {
    const url =
      instagramPostUrl(ctx.resolveUrl(el.getAttribute("data-instgrm-permalink"))) ??
      Array.from(el.querySelectorAll("a[href]"))
        .map((a) => instagramPostUrl(ctx.resolveUrl(a.getAttribute("href"))))
        .find((u) => u !== null) ??
      null;
    if (url === null) return null;
    let author: Author | undefined;
    const captions: Element[] = [];
    for (const p of Array.from(el.querySelectorAll("p"))) {
      const line = plain(p.textContent);
      const shared = SHARED_BY.exec(line);
      if (shared) {
        author ??= { name: shared[1]!, handle: shared[2]! };
        continue;
      }
      if (line.length === 0 || /^View this (?:post|profile) on Instagram$/i.test(line)) continue;
      const caption = p.cloneNode(true) as Element;
      for (const a of Array.from(caption.querySelectorAll("a[href]"))) {
        const href = ctx.resolveUrl(a.getAttribute("href"));
        if (href !== null && hostIs(href, "instagram.com"))
          a.replaceWith(...Array.from(a.childNodes));
      }
      captions.push(caption);
    }
    return postCard(
      {
        embedKind: "post",
        provider: { id: "instagram", name: "Instagram" },
        url,
        ...(author ? { author } : {}),
      },
      captions.length > 0 ? ctx.postText(htmlOf(captions)) : [],
    );
  },
};

const instagramIframe: SourceProvider = (src) => {
  if (!hostIs(src, "instagram.com")) return null;
  if (!/^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\/embed(?:\/captioned)?\/?$/.test(src.pathname))
    return null;
  const url = instagramPostUrl(src);
  if (url === null) return null;
  return { provider: { id: "instagram", name: "Instagram" }, embedKind: "post", url };
};

// ── TikTok ───────────────────────────────────────────────────────────────

/** `<blockquote class="tiktok-embed" cite="https://www.tiktok.com/@user/
 * video/ID"><section><a title="@user">@user</a> caption <a>#tag</a>
 * <a href=…/music/…>♬ sound</a></section></blockquote>`. The author link
 * and the sound credit are chrome; the caption (hashtag links kept) is the
 * text. A TikTok is a video, so the card reads "TikTok video" and opens
 * with "Watch on TikTok", the same as TikTok's iframe form (#83). */
const tiktokBlockquote: EmbedRecognizer = {
  id: "tiktok-blockquote",
  selector: "blockquote.tiktok-embed",
  recognize(el, ctx) {
    const cite = ctx.resolveUrl(el.getAttribute("cite"));
    if (cite === null || !hostIs(cite, "tiktok.com")) return null;
    if (!/^\/@[A-Za-z0-9._]+\/video\/\d+\/?$/.test(cite.pathname)) return null;
    const section = (el.querySelector(":scope > section") ?? el).cloneNode(true) as Element;
    let author: Author | undefined;
    for (const a of Array.from(section.querySelectorAll("a[href]"))) {
      const href = ctx.resolveUrl(a.getAttribute("href"));
      const handle =
        href !== null && hostIs(href, "tiktok.com")
          ? /^\/(@[A-Za-z0-9._]+)\/?$/.exec(href.pathname)
          : null;
      if (handle) {
        author ??= { name: handle[1]! };
        a.remove();
      } else if (href !== null && /^\/music\//.test(href.pathname)) {
        a.remove();
      }
    }
    return postCard(
      {
        embedKind: "video",
        provider: { id: "tiktok", name: "TikTok" },
        url: withoutQuery(cite),
        ...(author ? { author } : {}),
      },
      ctx.postText(section.innerHTML),
    );
  },
};

/** Blockquote fallbacks, ahead of the media fallback in EMBED_RECOGNIZERS
 * (a fallback's own script/iframe siblings are not part of the post). */
export const POST_RECOGNIZERS: readonly EmbedRecognizer[] = [
  tweetBlockquote,
  blueskyBlockquote,
  instagramBlockquote,
  tiktokBlockquote,
  mastodonEmbed,
];

/** The post providers' iframe forms, for SOURCE_PROVIDERS. */
export const POST_SOURCE_PROVIDERS: readonly SourceProvider[] = [
  xIframe,
  blueskyIframe,
  instagramIframe,
  mastodonIframe,
];
