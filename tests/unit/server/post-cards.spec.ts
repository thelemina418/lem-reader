// tests/unit/server/post-cards.spec.ts
// Spec #81 / issue #84 — social-post embeds become post cards from the
// page's own markup, with no network. At the ingest seam (the real `ingest`
// orchestrator, HTML in, no network), each provider's documented blockquote
// fallback becomes a from-markup post card carrying the author and the
// post's text, and each provider's iframe form becomes a not-captured link
// card. Fixtures are small real-world-shaped snippets pinned by the cards
// they produce — never by detection internals or intermediate markup.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingest } from "../../../server/ingest";
import type { Block, CanonicalArticle } from "../../../src/content/types";

// No network: since #87 the embed stage looks X, Bluesky and Mastodon posts
// up at ingest. Here every lookup fails (DNS faked public, fetch refuses), so
// the cards stay exactly as the page's markup made them.
vi.mock("node:dns", () => ({
  default: {
    promises: {
      resolve4: vi.fn(async () => ["93.184.216.34"]),
      resolve6: vi.fn(async () => []),
    },
  },
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("network disabled in this spec");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILLER =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.";

/** An article page whose body holds `embedHtml` between two paragraphs. */
function page(embedHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head><title>An article with a post</title></head>
<body>
  <nav><a href="/">Home</a> <a href="/about">About</a></nav>
  <article>
    <h1>An article with a post</h1>
    <p>Before the post. ${FILLER}</p>
    ${embedHtml}
    <p>After the post. ${FILLER}</p>
    <p>${FILLER}</p>
  </article>
</body>
</html>`;
}

async function ingestHtml(html: string): Promise<CanonicalArticle> {
  const result = await ingest({ html });
  if (!result.ok || !("article" in result)) {
    throw new Error(`ingest refused: ${JSON.stringify(result)}`);
  }
  return result.article;
}

type Card = Extract<Block, { kind: "embed-card" }>;

function allBlocks(blocks: Block[]): Block[] {
  return blocks.flatMap((b) =>
    b.kind === "blockquote"
      ? [b, ...allBlocks(b.children)]
      : b.kind === "bulleted-list" || b.kind === "numbered-list"
        ? [b, ...b.items.flatMap((item) => allBlocks(item.content))]
        : [b],
  );
}

async function onlyCard(embedHtml: string): Promise<{ card: Card; article: CanonicalArticle }> {
  const article = await ingestHtml(page(embedHtml));
  const found = allBlocks(article.blocks).filter((b): b is Card => b.kind === "embed-card");
  expect(found).toHaveLength(1);
  return { card: found[0]!, article };
}

const text = (t: string) => ({ text: t, marks: [] });

describe("tweet blockquotes become X post cards (issue #84)", () => {
  const TWEET = `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Just setting up my twttr.<br><br>Second line with <a href="https://t.co/AbCdEf">a link</a> and <a href="https://twitter.com/hashtag/calm?src=hash&amp;ref_src=twsrc%5Etfw">#calm</a></p>&mdash; jack (@jack) <a href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote> <script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>`;

  it("yields a from-markup post card with the author and the post's text as paragraphs", async () => {
    const { card } = await onlyCard(TWEET);
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "x", name: "X" },
      url: "https://twitter.com/jack/status/20",
      author: { name: "jack", handle: "@jack" },
      text: [
        [text("Just setting up my twttr.")],
        [
          text("Second line with "),
          { text: "a link", marks: [{ type: "link", href: "https://t.co/AbCdEf" }] },
          text(" and "),
          {
            text: "#calm",
            marks: [
              {
                type: "link",
                href: "https://twitter.com/hashtag/calm?src=hash&ref_src=twsrc%5Etfw",
              },
            ],
          },
        ],
      ],
      capture: "from-markup",
    });
  });

  it("no longer becomes a quotation", async () => {
    const { article } = await onlyCard(TWEET);
    expect(allBlocks(article.blocks).some((b) => b.kind === "blockquote")).toBe(false);
  });
});

describe("Bluesky embed blockquotes become Bluesky post cards (issue #84)", () => {
  it("yields a from-markup post card with the author, profile and text", async () => {
    const { card } = await onlyCard(
      `<blockquote class="bluesky-embed" data-bluesky-uri="at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3kgkmbpepyx2u" data-bluesky-cid="bafyreia"><p lang="en">Calm reading is good.<br><br>Read more at <a href="https://example.org/calm">example.org/calm</a></p>&mdash; Bluesky (<a href="https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur?ref_src=embed">@bsky.app</a>) <a href="https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3kgkmbpepyx2u?ref_src=embed">January 1, 2024 at 10:00 AM</a></blockquote><script async src="https://embed.bsky.app/static/embed.js" charset="utf-8"></script>`,
    );
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "bluesky", name: "Bluesky" },
      url: "https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3kgkmbpepyx2u",
      author: {
        name: "Bluesky",
        handle: "@bsky.app",
        url: "https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur",
      },
      text: [
        [text("Calm reading is good.")],
        [
          text("Read more at "),
          {
            text: "example.org/calm",
            marks: [{ type: "link", href: "https://example.org/calm" }],
          },
        ],
      ],
      capture: "from-markup",
    });
  });
});

describe("a Bluesky post with attached media says so (spec #81)", () => {
  // Bluesky's embed snippet ends the post paragraph with
  // `<br><br><a href=post>[image or embed]</a>` when the post has media.
  it("the [image or embed] marker sets the media-not-shown notice and is not post text", async () => {
    const { card } = await onlyCard(
      `<blockquote class="bluesky-embed" data-bluesky-uri="at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3kgkmbpepyx2u" data-bluesky-cid="bafyreia"><p lang="en">A photo of the sea.<br><br><a href="https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3kgkmbpepyx2u?ref_src=embed">[image or embed]</a></p>&mdash; Bluesky (<a href="https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur?ref_src=embed">@bsky.app</a>) <a href="https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3kgkmbpepyx2u?ref_src=embed">January 1, 2024 at 10:00 AM</a></blockquote>`,
    );
    expect(card).toMatchObject({ capture: "from-markup", mediaNotShown: true });
    expect(card?.text).toEqual([[text("A photo of the sea.")]]);
  });
});

describe("Instagram media blockquotes (issue #84)", () => {
  it("a captioned blockquote yields a from-markup post card with its caption", async () => {
    const { card } = await onlyCard(
      `<blockquote class="instagram-media" data-instgrm-captioned data-instgrm-permalink="https://www.instagram.com/p/BxAbC123dEf/?utm_source=ig_embed&amp;utm_campaign=loading" data-instgrm-version="12" style="background:#FFF; border:0;"><div style="padding:8px;"><div style="background:#F8F8F8;"></div><p style="margin:8px 0 0 0; padding:0 4px;"><a href="https://www.instagram.com/p/BxAbC123dEf/?utm_source=ig_embed" style="color:#000;" target="_blank">Morning light over the harbour. #calm</a></p><p style="color:#c9c8cd;">A post shared by <a href="https://www.instagram.com/harbourlight/?utm_source=ig_embed" style="color:#c9c8cd;" target="_blank"> Harbour Light</a> (@harbourlight) on <time style="font-family:Arial;" datetime="2019-05-14T15:40:04+00:00">May 14, 2019 at 8:40am PDT</time></p></div></blockquote> <script async src="//www.instagram.com/embed.js"></script>`,
    );
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "instagram", name: "Instagram" },
      url: "https://www.instagram.com/p/BxAbC123dEf/",
      author: { name: "Harbour Light", handle: "@harbourlight" },
      text: [[text("Morning light over the harbour. #calm")]],
      capture: "from-markup",
    });
  });

  it("a blockquote with no caption becomes a not-captured card", async () => {
    const { card } = await onlyCard(
      `<blockquote class="instagram-media" data-instgrm-permalink="https://www.instagram.com/p/C1xYz987AbC/?utm_source=ig_embed&amp;utm_campaign=loading" data-instgrm-version="14" style="background:#FFF;"><div style="padding:16px;"> <a href="https://www.instagram.com/p/C1xYz987AbC/?utm_source=ig_embed&amp;utm_campaign=loading" style="background:#FFFFFF;" target="_blank"> <div style="display:flex;"><div style="background-color:#F4F4F4;"></div></div><div style="padding:19% 0;"></div><div style="padding-top:8px;"> <div style="color:#3897f0;">View this post on Instagram</div></div></a><p style="color:#c9c8cd;"><a href="https://www.instagram.com/p/C1xYz987AbC/?utm_source=ig_embed&amp;utm_campaign=loading" style="color:#c9c8cd;" target="_blank">A post shared by Harbour Light (@harbourlight)</a></p></div></blockquote> <script async src="//www.instagram.com/embed.js"></script>`,
    );
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider: { id: "instagram", name: "Instagram" },
      url: "https://www.instagram.com/p/C1xYz987AbC/",
      author: { name: "Harbour Light", handle: "@harbourlight" },
      capture: "not-captured",
    });
  });
});

describe("TikTok embed blockquotes (issue #84)", () => {
  it("yields a from-markup card with the author and caption, the sound credit left out", async () => {
    const { card } = await onlyCard(
      `<blockquote class="tiktok-embed" cite="https://www.tiktok.com/@scout2015/video/6718335390845095173" data-video-id="6718335390845095173" style="max-width: 605px;min-width: 325px;"> <section> <a target="_blank" title="@scout2015" href="https://www.tiktok.com/@scout2015?refer=embed">@scout2015</a> Scramble up ur name &amp; I'll try to guess it <a title="foryoupage" target="_blank" href="https://www.tiktok.com/tag/foryoupage?refer=embed">#foryoupage</a> <a target="_blank" title="♬ original sound - Scout" href="https://www.tiktok.com/music/original-sound-6718335395442219781?refer=embed">♬ original sound - Scout</a> </section> </blockquote> <script async src="https://www.tiktok.com/embed.js"></script>`,
    );
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "video",
      provider: { id: "tiktok", name: "TikTok" },
      url: "https://www.tiktok.com/@scout2015/video/6718335390845095173",
      author: { name: "@scout2015" },
      text: [
        [
          text("Scramble up ur name & I'll try to guess it "),
          {
            text: "#foryoupage",
            marks: [{ type: "link", href: "https://www.tiktok.com/tag/foryoupage?refer=embed" }],
          },
        ],
      ],
      capture: "from-markup",
    });
  });
});

describe("post providers' iframe forms become not-captured link cards (issue #84)", () => {
  const cases: [string, string, Card["provider"], string][] = [
    [
      "X's platform embed",
      `<iframe src="https://platform.twitter.com/embed/Tweet.html?dnt=true&amp;id=1234567890123456789" width="550" height="400"></iframe>`,
      { id: "x", name: "X" },
      "https://x.com/i/status/1234567890123456789",
    ],
    [
      "Bluesky's embed",
      `<iframe src="https://embed.bsky.app/embed/did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3kgkmbpepyx2u?id=123" width="600" height="300"></iframe>`,
      { id: "bluesky", name: "Bluesky" },
      "https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3kgkmbpepyx2u",
    ],
    [
      "Mastodon's /embed path on an arbitrary instance",
      `<iframe src="https://social.example.coop/@calmreader/113456789012345678/embed" class="mastodon-embed" style="max-width: 100%; border: 0" width="400" allowfullscreen="allowfullscreen"></iframe><script src="https://social.example.coop/embed.js" async="async"></script>`,
      { id: "mastodon", name: "Mastodon" },
      "https://social.example.coop/@calmreader/113456789012345678",
    ],
    [
      "Instagram's /embed",
      `<iframe src="https://www.instagram.com/p/C1xYz987AbC/embed/captioned/" width="400" height="480" frameborder="0"></iframe>`,
      { id: "instagram", name: "Instagram" },
      "https://www.instagram.com/p/C1xYz987AbC/",
    ],
  ];
  it.each(cases)("%s", async (_name, html, provider, url) => {
    const { card } = await onlyCard(html);
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "post",
      provider,
      url,
      capture: "not-captured",
    });
  });
});

describe("post text is sanitized like article text (issue #84, mXSS)", () => {
  it("hostile markup in a post reduces to text and http(s) links", async () => {
    const { card } = await onlyCard(
      `<blockquote class="twitter-tweet"><p>Hello <img src=x onerror="alert(1)"><a href="javascript:alert(2)">click</a> <svg><style><img src=x onerror=alert(3)></style></svg><noscript><p title="</noscript><img src=x onerror=alert(4)>">x</p></noscript> <strong>bold</strong> <a href="mailto:a@example.org">mail</a> <a href="https://ok.example/" onclick="alert(5)">ok</a></p>&mdash; Mallory (@mallory) <a href="https://twitter.com/mallory/status/42">date</a></blockquote>`,
    );
    const serialized = JSON.stringify(card.text);
    expect(serialized).not.toMatch(/onerror|onclick|javascript:|<img|<svg|<style|mailto:/i);
    const links = (card.text ?? []).flat().flatMap((r) => r.marks);
    expect(links).toEqual([{ type: "link", href: "https://ok.example/" }]);
    expect(
      (card.text ?? [])
        .flat()
        .map((r) => r.text)
        .join(""),
    ).toContain("bold");
  });
});
