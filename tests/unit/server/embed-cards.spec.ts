// tests/unit/server/embed-cards.spec.ts
// Spec #81 / issue #83 — embeds stop vanishing. At the ingest seam (the real
// `ingest` orchestrator, HTML in, no network), every embedded iframe, object,
// embed, video or audio with an http(s) source becomes an embed card where it
// stood. Fixtures are small real-world-shaped snippets pinned by the cards
// they produce — never by detection internals or intermediate markup.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingest } from "../../../server/ingest";
import { extractAndNormalize } from "../../../server/htmlToBlocks";
import type { Block, CanonicalArticle } from "../../../src/content/types";

// No network: since #85 the embed stage looks YouTube and Vimeo cards up at
// ingest. Here every lookup fails (DNS faked public, fetch refuses), so the
// cards stay exactly as detection made them — the from-markup baseline.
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
function page(embedHtml: string, extra = ""): string {
  return `<!doctype html>
<html lang="en">
<head><title>An article with an embed</title></head>
<body>
  <nav><a href="/">Home</a> <a href="/about">About</a></nav>
  <article>
    <h1>An article with an embed</h1>
    <p>Before the embed. ${FILLER}</p>
    ${embedHtml}
    <p>After the embed. ${FILLER}</p>
    <p>${FILLER}</p>
  </article>
  ${extra}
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

async function onlyCard(embedHtml: string): Promise<Card> {
  const found = cards(await ingestHtml(page(embedHtml)));
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe("YouTube iframes become video cards (issue #83)", () => {
  it("an /embed/ iframe becomes a not-captured YouTube video card linking to the watch URL", async () => {
    const card = await onlyCard(
      `<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="YouTube video player" frameborder="0" allowfullscreen></iframe>`,
    );
    expect(card).toEqual({
      kind: "embed-card",
      embedKind: "video",
      provider: { id: "youtube", name: "YouTube" },
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      capture: "not-captured",
    });
  });

  it("a youtube-nocookie iframe keeps its start time on the watch URL", async () => {
    const card = await onlyCard(
      `<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=130&amp;rel=0"></iframe>`,
    );
    expect(card.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=130s");
    expect(card.provider).toEqual({ id: "youtube", name: "YouTube" });
  });

  it("reads t= start times in h/m/s form", async () => {
    const card = await onlyCard(
      `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?t=1m5s"></iframe>`,
    );
    expect(card.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=65s");
  });

  it("survives the WordPress embed figure, keeping the author's caption after the card", async () => {
    const article = await ingestHtml(
      page(`<figure class="wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube wp-embed-aspect-16-9 wp-has-aspect-ratio"><div class="wp-block-embed__wrapper">
<iframe title="A talk" width="500" height="281" src="https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed" frameborder="0" allowfullscreen></iframe>
</div><figcaption>The talk that started it all.</figcaption></figure>`),
    );
    const i = article.blocks.findIndex((b) => b.kind === "embed-card");
    expect(i).toBeGreaterThan(0);
    expect(article.blocks[i - 1]).toMatchObject({ kind: "paragraph" });
    expect(article.blocks[i + 1]).toEqual({
      kind: "paragraph",
      content: [{ text: "The talk that started it all.", marks: [] }],
    });
  });

  it("a protocol-relative src in pasted HTML reads as https", async () => {
    const card = await onlyCard(
      `<div><iframe src="//www.youtube.com/embed/dQw4w9WgXcQ"></iframe></div>`,
    );
    expect(card.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
});

describe("other providers and unknown embeds (issue #83)", () => {
  it.each([
    [
      "Vimeo",
      `<iframe src="https://player.vimeo.com/video/76979871?h=8272103f6e&amp;title=0" width="640" height="360" allow="autoplay; fullscreen"></iframe>`,
      { id: "vimeo", name: "Vimeo" },
      "video",
      "https://vimeo.com/76979871/8272103f6e",
    ],
    [
      "TikTok",
      `<iframe src="https://www.tiktok.com/embed/v2/7234567890123456789?lang=en-US" style="width:325px;height:740px"></iframe>`,
      { id: "tiktok", name: "TikTok" },
      "video",
      "https://www.tiktok.com/embed/v2/7234567890123456789",
    ],
    [
      "Spotify",
      `<iframe style="border-radius:12px" src="https://open.spotify.com/embed/episode/4rOoJ6Egrf8K2IrywzwOMk?utm_source=generator" width="100%" height="152" frameborder="0" allow="encrypted-media"></iframe>`,
      { id: "spotify", name: "Spotify" },
      "other",
      "https://open.spotify.com/episode/4rOoJ6Egrf8K2IrywzwOMk",
    ],
  ])(
    "a %s iframe becomes a card with its provider name",
    async (_, html, provider, embedKind, url) => {
      const card = await onlyCard(html);
      expect(card).toEqual({
        kind: "embed-card",
        embedKind,
        provider,
        url,
        capture: "not-captured",
      });
    },
  );

  it.each([
    [
      "iframe",
      `<iframe src="https://maps.example.org/embed?q=harbour" width="600" height="450"></iframe>`,
      "https://maps.example.org/embed?q=harbour",
    ],
    [
      "object",
      `<object data="https://www.media.example.org/player.swf" width="400" height="300"></object>`,
      "https://www.media.example.org/player.swf",
    ],
    [
      "embed",
      `<embed src="https://media.example.org/doc.pdf" width="500" height="375">`,
      "https://media.example.org/doc.pdf",
    ],
    [
      "video",
      `<video controls poster="https://media.example.org/poster.jpg"><source src="https://media.example.org/clip.mp4" type="video/mp4"></video>`,
      "https://media.example.org/clip.mp4",
    ],
    [
      "audio",
      `<audio controls src="https://media.example.org/talk.mp3"></audio>`,
      "https://media.example.org/talk.mp3",
    ],
  ])("an unknown %s becomes an other card named after its host", async (_, html, url) => {
    const card = await onlyCard(html);
    expect(card.embedKind).toBe("other");
    expect(card.provider.id).toBe("unknown");
    expect(card.provider.name).toMatch(/^(maps|media)\.example\.org$/);
    expect(card.url).toBe(url);
    expect(card.capture).toBe("not-captured");
  });

  it("media with no http(s) source becomes no card", async () => {
    const article = await ingestHtml(
      page(
        `<iframe src="javascript:alert(1)"></iframe><video src="data:video/mp4;base64,AAAA"></video><iframe srcdoc="<p>hi</p>"></iframe>`,
      ),
    );
    expect(cards(article)).toEqual([]);
  });

  it("hidden tracking frames become no card", async () => {
    const article = await ingestHtml(
      page(
        `<iframe src="https://www.googletagmanager.com/ns.html?id=GTM-XXXX" height="0" width="0" style="display:none;visibility:hidden"></iframe>`,
      ),
    );
    expect(cards(article)).toEqual([]);
  });
});

describe("cards and the article around them (issue #83)", () => {
  it("an embed in page chrome is dropped with the chrome", async () => {
    const article = await ingestHtml(
      page(
        `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>`,
        `<aside class="sidebar"><h3>Popular</h3><iframe src="https://player.vimeo.com/video/1111111"></iframe><a href="/a">A</a> <a href="/b">B</a></aside>
         <footer class="site-footer"><div class="widget"><iframe src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"></iframe></div><p>© Example</p></footer>`,
      ),
    );
    expect(cards(article).map((c) => c.provider.id)).toEqual(["youtube"]);
  });

  it("keeps the card in the same place in the text", async () => {
    const article = await ingestHtml(
      page(`<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>`),
    );
    const kinds = article.blocks.map((b) => b.kind);
    const i = kinds.indexOf("embed-card");
    const text = (b: Block | undefined) =>
      b?.kind === "paragraph" ? b.content.map((r) => r.text).join("") : "";
    expect(text(article.blocks[i - 1])).toMatch(/^Before the embed\./);
    expect(text(article.blocks[i + 1])).toMatch(/^After the embed\./);
  });

  it("an embed inside a paragraph splits out after the paragraph's text", async () => {
    const article = await ingestHtml(
      page(
        `<p>Watch what happens at 2:10. <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?start=130"></iframe></p>`,
      ),
    );
    const kinds = article.blocks.map((b) => b.kind);
    const i = kinds.indexOf("embed-card");
    const before = article.blocks[i - 1];
    expect(
      before?.kind === "paragraph" &&
        before.content
          .map((r) => r.text)
          .join("")
          .trim(),
    ).toBe("Watch what happens at 2:10.");
    // No stray empty paragraph is left behind.
    expect(kinds.slice(i + 1, i + 2)).toEqual(["paragraph"]);
  });

  it("cards add no limits warning and leave confidence alone", async () => {
    const plain = await ingest({ html: page("") });
    const withCards = await ingest({
      html: page(
        `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>
         <iframe src="https://maps.example.org/embed"></iframe>
         <audio src="https://media.example.org/talk.mp3"></audio>`,
      ),
    });
    if (!plain.ok || !("article" in plain) || !withCards.ok || !("article" in withCards)) {
      throw new Error("ingest refused");
    }
    expect(cards(withCards.article)).toHaveLength(3);
    expect(withCards.article.ingestionMeta?.extractionWarnings).toEqual([]);
    expect(withCards.article.ingestionMeta?.extractionConfidence).toBe("high");
    expect(withCards.article.ingestionMeta?.extractionConfidence).toBe(
      plain.article.ingestionMeta?.extractionConfidence,
    );
    expect("confidence" in withCards && withCards.confidence).toEqual(
      "confidence" in plain && plain.confidence,
    );
  });

  it("a source link posing as a placeholder stays plain text", async () => {
    const article = await ingestHtml(
      page(
        `<p><a href="#embed-1">Forged card</a></p><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>`,
      ),
    );
    expect(cards(article)).toHaveLength(1);
    expect(article.blocks).toContainEqual({
      kind: "paragraph",
      content: [{ text: "Forged card", marks: [] }],
    });
  });
});

describe("URL ingest (issue #83)", () => {
  it("resolves a relative media source against the page and keeps the card through Readability", async () => {
    const result = await extractAndNormalize(
      page(`<video controls src="/media/clip.mp4"></video>`),
      "https://news.example.com/2026/11/story",
    );
    expect(result.blocks.filter((b) => b.kind === "embed-card")).toEqual([
      {
        kind: "embed-card",
        embedKind: "other",
        provider: { id: "unknown", name: "news.example.com" },
        url: "https://news.example.com/media/clip.mp4",
        capture: "not-captured",
      },
    ]);
  });
});
