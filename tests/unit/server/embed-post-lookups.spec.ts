// tests/unit/server/embed-post-lookups.spec.ts
// Spec #81 / issue #87 — post cards captured through provider lookups (X,
// Bluesky, Mastodon on any instance). The REAL `ingest` orchestrator runs
// with DNS faked via vi.mock("node:dns") and the network faked via
// vi.stubGlobal("fetch"); each fake request is routed by host. Cards are
// pinned by what the reader gets — never by stage internals.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ingest } from "../../../server/ingest";
import { mainTextLength, normalizeText } from "../../../src/content/normalizeText";
import { chunkArticleForSpeech } from "../../../src/readaloud/chunks";
import type { Block, CanonicalArticle } from "../../../src/content/types";

vi.mock("node:dns", () => ({
  default: {
    promises: {
      resolve4: vi.fn(),
      resolve6: vi.fn(),
    },
  },
}));

import dns from "node:dns";

const resolve4Mock = dns.promises.resolve4 as unknown as ReturnType<typeof vi.fn>;
const resolve6Mock = dns.promises.resolve6 as unknown as ReturnType<typeof vi.fn>;

const FILLER =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.";

function page(embedHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head><title>An article with an embed</title></head>
<body>
  <article>
    <h1>An article with an embed</h1>
    <p>Before the embed. ${FILLER}</p>
    ${embedHtml}
    <p>After the embed. ${FILLER}</p>
    <p>${FILLER}</p>
  </article>
</body>
</html>`;
}

type Card = Extract<Block, { kind: "embed-card" }>;

function cards(article: CanonicalArticle): Card[] {
  const out: Card[] = [];
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "embed-card") out.push(b);
      else if (b.kind === "blockquote") walk(b.children);
      else if (b.kind === "bulleted-list" || b.kind === "numbered-list")
        b.items.forEach((item) => walk(item.content));
    }
  };
  walk(article.blocks);
  return out;
}

async function ingestHtml(html: string): Promise<CanonicalArticle> {
  const result = await ingest({ html });
  if (!result.ok || !("article" in result)) {
    throw new Error(`ingest refused: ${JSON.stringify(result)}`);
  }
  return result.article;
}

function jsonResponse(value: unknown, url: string, headers: Record<string, string> = {}): Response {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return {
    status: 200,
    ok: true,
    url,
    headers: new Headers({ "content-type": "application/json", ...headers }),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    }),
  } as unknown as Response;
}

/** The oEmbed request a fake fetch received for a provider, decoded. */
function oembedTarget(url: string): string | null {
  const u = new URL(url);
  return u.searchParams.get("url");
}

let fetchMock: ReturnType<typeof vi.fn>;
/** oEmbed responders by provider host; the default answers 404. */
let oembed: Record<string, (target: string, url: string, init: RequestInit) => Promise<Response>>;

beforeEach(() => {
  resolve4Mock.mockReset();
  resolve6Mock.mockReset();
  resolve4Mock.mockResolvedValue(["93.184.216.34"]);
  resolve6Mock.mockResolvedValue([]);
  oembed = {};
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(url).hostname;
    const responder = oembed[host];
    if (responder) return responder(oembedTarget(url) ?? "", url, init);
    return { status: 404, ok: false, url, headers: new Headers() } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const TWEET_ID = "1445078208190291968"; // a snowflake: 2021-10-04T17:27:47.744Z
const TWEET_URL = `https://twitter.com/jack/status/${TWEET_ID}`;
const X_IFRAME = `<iframe src="https://platform.twitter.com/embed/Tweet.html?id=${TWEET_ID}" width="550" height="400"></iframe>`;
const TWEET_BLOCKQUOTE = `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Markup text of the post.</p>&mdash; jack (@jack) <a href="${TWEET_URL}?ref_src=twsrc%5Etfw">October 4, 2021</a></blockquote>`;

function xOembed(postHtml: string, extra: Record<string, unknown> = {}) {
  return {
    url: TWEET_URL,
    author_name: "jack",
    author_url: "https://twitter.com/jack",
    html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${postHtml}</p>&mdash; jack (@jack) <a href="${TWEET_URL}?ref_src=twsrc%5Etfw">October 4, 2021</a></blockquote>\n<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>\n`,
    type: "rich",
    provider_name: "Twitter",
    version: "1.0",
    ...extra,
  };
}

describe("X posts are captured from oEmbed (issue #87)", () => {
  it("an X iframe becomes a captured post card with text, author, handle and published time", async () => {
    oembed["publish.twitter.com"] = async (target, url) => {
      expect(target).toBe(`https://x.com/i/status/${TWEET_ID}`);
      return jsonResponse(
        xOembed('Captured text.<br><br>Second line with <a href="https://t.co/abc">a link</a>'),
        url,
      );
    };
    const [card] = cards(await ingestHtml(page(X_IFRAME)));
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "x", name: "X" },
      url: `https://x.com/i/status/${TWEET_ID}`,
      author: { name: "jack", handle: "@jack", url: "https://twitter.com/jack" },
      text: [
        [{ text: "Captured text.", marks: [] }],
        [
          { text: "Second line with ", marks: [] },
          { text: "a link", marks: [{ type: "link", href: "https://t.co/abc" }] },
        ],
      ],
      publishedAt: "2021-10-04T17:27:47.744Z",
      capture: "captured",
    });
  });
});

describe("hostile oEmbed html reduces to safe inline runs (issue #87)", () => {
  const HOSTILE = [
    'Hi <img src=x onerror="alert(1)"><script>steal()</script><b>bold</b> <em>em</em>',
    '<a href="javascript:alert(1)">js link</a> <a href="data:text/html,x">data link</a>',
    '<a href="mailto:a@example.org">mail</a> <a href="https://ok.example/p" onclick="x()">ok</a>',
    '<svg><a href="https://evil.example">svg</a></svg><iframe src="https://evil.example"></iframe>',
    '<style>p{}</style><noscript><p title="</noscript><img src=x onerror=alert(1)>">ns</p></noscript>',
  ].join("<br>");

  it("keeps only text, line breaks and http(s) links, and stores none of the html", async () => {
    oembed["publish.twitter.com"] = async (_t, url) => jsonResponse(xOembed(HOSTILE), url);
    const article = await ingestHtml(page(X_IFRAME));
    const [card] = cards(article);
    expect(card?.capture).toBe("captured");
    const runs = (card?.text ?? []).flat();
    for (const run of runs) {
      for (const mark of run.marks) {
        expect(mark).toEqual({ type: "link", href: expect.stringMatching(/^https?:/) });
      }
      expect(run.text).not.toMatch(/[<>]/);
    }
    const links = runs.flatMap((r) => r.marks.map((m) => (m.type === "link" ? m.href : "")));
    expect(links).toEqual(["https://ok.example/p"]);
    expect(runs.map((r) => r.text).join("")).toContain("bold");
    const stored = JSON.stringify(article);
    for (const fragment of ["<script", "onerror", "javascript:", "widgets.js", "<blockquote"]) {
      expect(stored).not.toContain(fragment);
    }
  });
});

describe("a post with attached media says so (issue #87)", () => {
  it("an X post with a pic.twitter.com link shows the media-not-shown notice", async () => {
    oembed["publish.twitter.com"] = async (_t, url) =>
      jsonResponse(xOembed('Look at this <a href="https://t.co/xyz">pic.twitter.com/xyz</a>'), url);
    const [card] = cards(await ingestHtml(page(X_IFRAME)));
    expect(card).toMatchObject({ capture: "captured", mediaNotShown: true });
  });

  it("an X post without media has no notice", async () => {
    oembed["publish.twitter.com"] = async (_t, url) => jsonResponse(xOembed("Just words."), url);
    const [card] = cards(await ingestHtml(page(X_IFRAME)));
    expect(card?.capture).toBe("captured");
    expect(card?.mediaNotShown).toBeUndefined();
  });
});

describe("a failed post lookup falls back to the page's markup (issue #87)", () => {
  it("a 404 leaves a tweet blockquote's from-markup card", async () => {
    const [card] = cards(await ingestHtml(page(TWEET_BLOCKQUOTE)));
    expect(card).toMatchObject({
      provider: { id: "x" },
      url: TWEET_URL,
      author: { name: "jack", handle: "@jack" },
      text: [[{ text: "Markup text of the post.", marks: [] }]],
      capture: "from-markup",
    });
  });

  it("a response whose html carries no post leaves the from-markup card", async () => {
    oembed["publish.twitter.com"] = async (_t, url) =>
      jsonResponse({ author_name: "jack", html: "<p>nothing here</p>" }, url);
    const [card] = cards(await ingestHtml(page(TWEET_BLOCKQUOTE)));
    expect(card).toMatchObject({
      capture: "from-markup",
      text: [[{ text: "Markup text of the post." }]],
    });
  });

  it("a successful lookup replaces the markup's text with the captured text", async () => {
    oembed["publish.twitter.com"] = async (target, url) => {
      expect(target).toBe(TWEET_URL);
      return jsonResponse(xOembed("Provider text."), url);
    };
    const [card] = cards(await ingestHtml(page(TWEET_BLOCKQUOTE)));
    expect(card).toMatchObject({
      capture: "captured",
      url: TWEET_URL,
      text: [[{ text: "Provider text.", marks: [] }]],
    });
  });
});

// A TID record key: 2024-03-15T12:34:56.789Z (atproto TID encoding).
const BSKY_DID = "did:plc:z72i7hdynmk6r22z27h6tvur";
const BSKY_RKEY = "3knqcy6m3kc2b";
const BSKY_URL = `https://bsky.app/profile/${BSKY_DID}/post/${BSKY_RKEY}`;
const BSKY_IFRAME = `<iframe src="https://embed.bsky.app/embed/${BSKY_DID}/app.bsky.feed.post/${BSKY_RKEY}" width="600" height="400"></iframe>`;

function bskyHtml(postHtml: string): string {
  return `<blockquote class="bluesky-embed" data-bluesky-uri="at://${BSKY_DID}/app.bsky.feed.post/${BSKY_RKEY}" data-bluesky-cid="bafyrei"><p lang="en">${postHtml}</p>&mdash; Bluesky (<a href="https://bsky.app/profile/${BSKY_DID}?ref_src=embed">@bsky.app</a>) <a href="${BSKY_URL}?ref_src=embed">March 15, 2024 at 12:34 PM</a></blockquote><script async src="https://embed.bsky.app/static/embed.js" charset="utf-8"></script>`;
}

describe("Bluesky posts are captured from oEmbed (issue #87)", () => {
  it("a Bluesky iframe becomes a captured post card with text, author, handle and published time", async () => {
    oembed["embed.bsky.app"] = async (target, url) => {
      expect(new URL(url).pathname).toBe("/oembed");
      expect(target).toBe(BSKY_URL);
      return jsonResponse(
        {
          type: "rich",
          version: "1.0",
          author_name: "Bluesky (@bsky.app)",
          author_url: "https://bsky.app/profile/bsky.app",
          provider_name: "Bluesky Social",
          html: bskyHtml("Hello from Bluesky.<br><br>Second paragraph."),
        },
        url,
      );
    };
    const [card] = cards(await ingestHtml(page(BSKY_IFRAME)));
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "bluesky", name: "Bluesky" },
      url: BSKY_URL,
      author: { name: "Bluesky", handle: "@bsky.app", url: "https://bsky.app/profile/bsky.app" },
      text: [
        [{ text: "Hello from Bluesky.", marks: [] }],
        [{ text: "Second paragraph.", marks: [] }],
      ],
      publishedAt: "2024-03-15T12:34:56.789Z",
      capture: "captured",
    });
  });
});

describe("a Bluesky post with attached media says so (spec #81)", () => {
  it.each([
    ["as a link", `Look at this.<br><br><a href="${BSKY_URL}?ref_src=embed">[image or embed]</a>`],
    ["as plain text", "Look at this.<br><br>[image or embed]"],
  ])("the [image or embed] marker %s sets the notice and is stripped", async (_n, postHtml) => {
    oembed["embed.bsky.app"] = async (_t, url) =>
      jsonResponse({ type: "rich", html: bskyHtml(postHtml) }, url);
    const [card] = cards(await ingestHtml(page(BSKY_IFRAME)));
    expect(card).toMatchObject({ capture: "captured", mediaNotShown: true });
    expect(card?.text).toEqual([[{ text: "Look at this.", marks: [] }]]);
  });
});

const MASTO_HOST = "social.example.net";
const MASTO_ID = "113487587468289536";
const MASTO_URL = `https://${MASTO_HOST}/@alice/${MASTO_ID}`;
const MASTO_IFRAME = `<iframe src="${MASTO_URL}/embed" class="mastodon-embed" style="max-width: 100%; border: 0" width="400" allowfullscreen="allowfullscreen"></iframe><script src="https://${MASTO_HOST}/embed.js" async="async"></script>`;
// Mastodon 4.3+ embed code: a blockquote naming the post, with no post text.
const MASTO_BLOCKQUOTE = `<blockquote class="mastodon-embed" data-embed-url="${MASTO_URL}/embed" style="background: #FCF8FF; border-radius: 8px;"> <a href="${MASTO_URL}" target="_blank"> <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg> <div>Post by @alice@${MASTO_HOST}</div> <div>View on Mastodon</div> </a> </blockquote> <script data-allowed-prefixes="https://${MASTO_HOST}/" async src="https://${MASTO_HOST}/embed.js"></script>`;

function mastoStatus(extra: Record<string, unknown> = {}) {
  return {
    id: MASTO_ID,
    created_at: "2024-11-13T09:15:00.000Z",
    url: MASTO_URL,
    content:
      '<p>Hello, <a href="https://social.example.net/tags/fediverse" class="mention hashtag" rel="tag">#<span>fediverse</span></a></p><p>Line one<br />Line two</p>',
    spoiler_text: "",
    media_attachments: [],
    account: {
      username: "alice",
      acct: "alice",
      display_name: "Alice Example",
      url: `https://${MASTO_HOST}/@alice`,
    },
    ...extra,
  };
}

const MASTO_CAPTURED = {
  kind: "embed-card",
  embedKind: "post",
  provider: { id: "mastodon", name: "Mastodon" },
  url: MASTO_URL,
  author: {
    name: "Alice Example",
    handle: `@alice@${MASTO_HOST}`,
    url: `https://${MASTO_HOST}/@alice`,
  },
  text: [
    [
      { text: "Hello, ", marks: [] },
      {
        text: "#fediverse",
        marks: [{ type: "link", href: "https://social.example.net/tags/fediverse" }],
      },
    ],
    [{ text: "Line one", marks: [] }],
    [{ text: "Line two", marks: [] }],
  ],
  publishedAt: "2024-11-13T09:15:00.000Z",
  capture: "captured",
};

describe("Mastodon posts are captured from the post's own instance (issue #87)", () => {
  beforeEach(() => {
    oembed[MASTO_HOST] = async (_t, url) => {
      expect(url).toBe(`https://${MASTO_HOST}/api/v1/statuses/${MASTO_ID}`);
      return jsonResponse(mastoStatus(), url);
    };
  });

  it("a Mastodon iframe on an arbitrary instance becomes a captured post card", async () => {
    const [card] = cards(await ingestHtml(page(MASTO_IFRAME)));
    expect(card).toEqual(MASTO_CAPTURED);
  });

  it("Mastodon's blockquote embed code is recognised by its class and captured", async () => {
    const article = await ingestHtml(page(MASTO_BLOCKQUOTE));
    expect(cards(article)).toEqual([MASTO_CAPTURED]);
    expect(normalizeText(article)).not.toContain("View on Mastodon");
  });

  it("a post with media attachments shows the media-not-shown notice", async () => {
    oembed[MASTO_HOST] = async (_t, url) =>
      jsonResponse(
        mastoStatus({ media_attachments: [{ id: "1", type: "image", url: "https://x/a.png" }] }),
        url,
      );
    const [card] = cards(await ingestHtml(page(MASTO_IFRAME)));
    expect(card).toMatchObject({ capture: "captured", mediaNotShown: true });
  });

  it("a content warning is disclosed as the post's first paragraph, as plain text", async () => {
    oembed[MASTO_HOST] = async (_t, url) =>
      jsonResponse(mastoStatus({ spoiler_text: "  Spoilers for <b>the finale</b>  " }), url);
    const [card] = cards(await ingestHtml(page(MASTO_IFRAME)));
    expect(card?.text?.[0]).toEqual([
      { text: "Content warning: Spoilers for <b>the finale</b>", marks: [] },
    ]);
    expect(card?.text?.slice(1)).toEqual(MASTO_CAPTURED.text);
  });

  it("an empty content warning adds nothing", async () => {
    oembed[MASTO_HOST] = async (_t, url) => jsonResponse(mastoStatus({ spoiler_text: "  " }), url);
    const [card] = cards(await ingestHtml(page(MASTO_IFRAME)));
    expect(card).toEqual(MASTO_CAPTURED);
  });

  it("an instance at a private or internal address is refused without a request; the card falls back", async () => {
    resolve4Mock.mockImplementation(async (host: string) =>
      host === MASTO_HOST ? ["10.0.0.5"] : ["93.184.216.34"],
    );
    const [card] = cards(await ingestHtml(page(MASTO_IFRAME)));
    expect(card).toMatchObject({
      provider: { id: "mastodon" },
      url: MASTO_URL,
      capture: "not-captured",
    });
    expect(fetchMock.mock.calls.map(([u]) => new URL(u as string).hostname)).not.toContain(
      MASTO_HOST,
    );
  });

  it("an instance on a cloud-metadata address is refused", async () => {
    const meta = `<iframe src="https://169.254.169.254/@alice/${MASTO_ID}/embed"></iframe>`;
    const [card] = cards(await ingestHtml(page(meta)));
    expect(card?.capture).toBe("not-captured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** Each provider: its embed, the lookup host, and a response carrying
 * `postHtml` as the post's text markup. */
const PROVIDERS = [
  {
    name: "X",
    embed: X_IFRAME,
    host: "publish.twitter.com",
    respond: (postHtml: string) => xOembed(postHtml),
  },
  {
    name: "Bluesky",
    embed: BSKY_IFRAME,
    host: "embed.bsky.app",
    respond: (postHtml: string) => ({ author_name: "Bluesky", html: bskyHtml(postHtml) }),
  },
  {
    name: "Mastodon",
    embed: MASTO_IFRAME,
    host: MASTO_HOST,
    respond: (postHtml: string) => mastoStatus({ content: `<p>${postHtml}</p>` }),
  },
] as const;

describe.each(PROVIDERS)("$name: hostile html and refusals (issue #87)", (provider) => {
  it("hostile post html reduces to text, line breaks and http(s) links", async () => {
    oembed[provider.host] = async (_t, url) =>
      jsonResponse(
        provider.respond(
          'Safe <img src=x onerror="alert(1)"><script>steal()</script><b>words</b><br>' +
            '<a href="javascript:alert(1)">js</a> <a href="https://ok.example/" onclick="x()">ok</a>' +
            '<iframe src="https://evil.example/"></iframe><svg><a href="https://evil.example/">svg</a></svg>',
        ),
        url,
      );
    const article = await ingestHtml(page(provider.embed));
    const [card] = cards(article);
    expect(card?.capture).toBe("captured");
    expect(card?.text).toEqual([
      [{ text: "Safe words", marks: [] }],
      [
        { text: "js ", marks: [] },
        { text: "ok", marks: [{ type: "link", href: "https://ok.example/" }] },
        ...(card?.text?.[1]?.slice(2) ?? []),
      ],
    ]);
    const hrefs = (card?.text ?? [])
      .flat()
      .flatMap((r) => r.marks.map((m) => (m.type === "link" ? m.href : "")));
    expect(hrefs).toEqual(["https://ok.example/"]);
    const stored = JSON.stringify(article);
    for (const fragment of ["<script", "onerror", "javascript:", "evil.example", "<p>"]) {
      expect(stored).not.toContain(fragment);
    }
  });

  it("a lookup host that resolves to a private address is refused without a request", async () => {
    oembed[provider.host] = async (_t, url) => jsonResponse(provider.respond("never"), url);
    resolve4Mock.mockImplementation(async (host: string) =>
      host === provider.host ? ["192.168.1.10"] : ["93.184.216.34"],
    );
    const [card] = cards(await ingestHtml(page(provider.embed)));
    expect(card?.capture).toBe("not-captured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a redirect to an internal address is refused before following it", async () => {
    resolve4Mock.mockImplementation(async (host: string) =>
      host === "internal.example" ? ["10.1.2.3"] : ["93.184.216.34"],
    );
    oembed["internal.example"] = async (_t, url) => jsonResponse(provider.respond("leaked"), url);
    oembed[provider.host] = async (_t, url) =>
      ({
        status: 302,
        ok: false,
        url,
        headers: new Headers({ location: "http://internal.example/internal" }),
      }) as unknown as Response;
    const [card] = cards(await ingestHtml(page(provider.embed)));
    expect(card?.capture).toBe("not-captured");
    expect(fetchMock.mock.calls.map(([u]) => new URL(u as string).hostname)).toEqual([
      provider.host,
    ]);
  });
});

describe("captured post text is reading text (issue #87)", () => {
  async function ingestBoth(): Promise<{ captured: CanonicalArticle; plain: CanonicalArticle }> {
    const plain = await ingestHtml(page(MASTO_IFRAME));
    oembed[MASTO_HOST] = async (_t, url) =>
      jsonResponse(mastoStatus({ content: "<p>Captured post words.</p>" }), url);
    const captured = await ingestHtml(page(MASTO_IFRAME));
    return { captured, plain };
  }

  it("is in the text stream between the prose around it (what highlights anchor to); the author is not", async () => {
    const { captured } = await ingestBoth();
    const text = normalizeText(captured);
    const before = text.indexOf("Before the embed.");
    const post = text.indexOf("Captured post words.");
    expect(post).toBeGreaterThan(before);
    expect(text.indexOf("After the embed.")).toBeGreaterThan(post);
    expect(text).not.toContain("Alice Example");
  });

  it("is read aloud where it occurs", async () => {
    const { captured } = await ingestBoth();
    const spoken = chunkArticleForSpeech(captured).map((c) => c.text);
    const at = spoken.findIndex((t) => t.includes("Captured post words."));
    expect(at).toBeGreaterThan(0);
    expect(spoken.slice(0, at).some((t) => t.startsWith("Before the embed."))).toBe(true);
  });

  it("counts toward the estimated reading time", async () => {
    const { captured, plain } = await ingestBoth();
    expect(mainTextLength(captured) - mainTextLength(plain)).toBe("Captured post words.".length);
  });
});
