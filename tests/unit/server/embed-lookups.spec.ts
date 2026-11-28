// tests/unit/server/embed-lookups.spec.ts
// Spec #81 / issue #85 — provider lookups at ingest. The REAL `ingest`
// orchestrator runs with DNS faked via vi.mock("node:dns") and the network
// faked via vi.stubGlobal("fetch") (the ingest-url-publishedat / safe-fetch
// discipline). Each fake request is routed by URL: the article page, a
// provider's oEmbed endpoint, or an image. Cards are pinned by what the
// reader gets — never by stage internals.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ingest } from "../../../server/ingest";
import { runEmbedStage } from "../../../server/embedStage";
import { EMBED_STAGE_SHARE_MS } from "../../../server/limits";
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

const YT = (id: string) =>
  `<iframe width="560" height="315" src="https://www.youtube.com/embed/${id}" allowfullscreen></iframe>`;
const VIMEO = (id: string) =>
  `<iframe src="https://player.vimeo.com/video/${id}?h=abc123" width="640" height="360"></iframe>`;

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

/** The requests sent as lookups — not the YouTube thumbnail fetches the
 * asset stage makes for every YouTube card (captured or not). */
function lookupCalls(): string[] {
  return fetchMock.mock.calls
    .map(([u]) => String(u))
    .filter((u) => new URL(u).hostname !== "i.ytimg.com");
}

describe("YouTube and Vimeo cards are captured from oEmbed (issue #85)", () => {
  it("a YouTube embed becomes a captured video card with the provider's title and author", async () => {
    oembed["www.youtube.com"] = async (target, url) => {
      expect(target).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      return jsonResponse(
        {
          type: "video",
          title: "Never Gonna Give You Up",
          author_name: "Rick Astley",
          author_url: "https://www.youtube.com/@RickAstleyYT",
          thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          html: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>',
        },
        url,
      );
    };
    const [card] = cards(await ingestHtml(page(YT("dQw4w9WgXcQ"))));
    expect(card).toMatchObject({
      kind: "embed-card",
      embedKind: "video",
      provider: { id: "youtube", name: "YouTube" },
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      capture: "captured",
      title: [{ text: "Never Gonna Give You Up", marks: [] }],
      author: { name: "Rick Astley", url: "https://www.youtube.com/@RickAstleyYT" },
    });
  });
});

describe("Vimeo and plain-text fields (issue #85)", () => {
  it("a Vimeo embed becomes a captured video card, asked about the video page", async () => {
    oembed["vimeo.com"] = async (target, url) => {
      expect(target).toBe("https://vimeo.com/76979871/abc123");
      return jsonResponse(
        { type: "video", title: "The New Vimeo Player", author_name: "Vimeo Staff" },
        url,
      );
    };
    const [card] = cards(await ingestHtml(page(VIMEO("76979871"))));
    expect(card).toMatchObject({
      provider: { id: "vimeo", name: "Vimeo" },
      url: "https://vimeo.com/76979871/abc123",
      capture: "captured",
      title: [{ text: "The New Vimeo Player", marks: [] }],
      author: { name: "Vimeo Staff" },
    });
  });

  it("titles and author names are plain text: markup stays literal, unsafe URLs are dropped", async () => {
    oembed["www.youtube.com"] = async (_t, url) =>
      jsonResponse(
        {
          title: '<img src=x onerror="alert(1)"> <b>Bold</b>\n\tclaim',
          author_name: "<script>steal()</script>Chan",
          author_url: "javascript:alert(1)",
        },
        url,
      );
    const [card] = cards(await ingestHtml(page(YT("dQw4w9WgXcQ"))));
    expect(card?.capture).toBe("captured");
    expect(card?.title).toEqual([
      { text: '<img src=x onerror="alert(1)"> <b>Bold</b> claim', marks: [] },
    ]);
    expect(card?.author).toEqual({ name: "<script>steal()</script>Chan" });
  });
});

describe("a lookup that fails leaves the card as the markup made it (issue #85)", () => {
  const notCaptured = {
    provider: { id: "youtube" },
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    capture: "not-captured",
  };

  async function onlyCard(): Promise<Card> {
    const found = cards(await ingestHtml(page(YT("dQw4w9WgXcQ"))));
    expect(found).toHaveLength(1);
    return found[0] as Card;
  }

  it("a 404 from the provider", async () => {
    const card = await onlyCard();
    expect(card).toMatchObject(notCaptured);
    expect(card.title).toBeUndefined();
  });

  it("a provider host that resolves to a private address is refused without a request", async () => {
    resolve4Mock.mockImplementation(async (host: string) =>
      host === "www.youtube.com" ? ["169.254.169.254"] : ["93.184.216.34"],
    );
    oembed["www.youtube.com"] = async (_t, url) => jsonResponse({ title: "leaked" }, url);
    expect(await onlyCard()).toMatchObject(notCaptured);
    expect(lookupCalls()).toEqual([]);
  });

  it("a redirect to an internal address is refused before following it", async () => {
    resolve4Mock.mockImplementation(async (host: string) =>
      host === "metadata.internal.example" ? ["10.1.2.3"] : ["93.184.216.34"],
    );
    oembed["www.youtube.com"] = async (_t, url) =>
      ({
        status: 302,
        ok: false,
        url,
        headers: new Headers({ location: "http://metadata.internal.example/computeMetadata/v1/" }),
      }) as unknown as Response;
    oembed["metadata.internal.example"] = async (_t, url) => jsonResponse({ title: "leaked" }, url);
    expect(await onlyCard()).toMatchObject(notCaptured);
    expect(lookupCalls().map((u) => new URL(u).hostname)).toEqual(["www.youtube.com"]);
  });

  it("a chunked response with no Content-Length past the byte cap is cut off", async () => {
    let cancelled = false;
    oembed["www.youtube.com"] = async (_t, url) =>
      ({
        status: 200,
        ok: true,
        url,
        headers: new Headers({ "content-type": "application/json" }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('{"title":"'));
          },
          pull(c) {
            c.enqueue(new Uint8Array(8192).fill(0x61));
          },
          cancel() {
            cancelled = true;
          },
        }),
      }) as unknown as Response;
    expect(await onlyCard()).toMatchObject(notCaptured);
    expect(cancelled).toBe(true);
  });

  it("a response with neither title nor author", async () => {
    oembed["www.youtube.com"] = async (_t, url) => jsonResponse({ type: "video" }, url);
    expect(await onlyCard()).toMatchObject(notCaptured);
  });
});

describe("lookups reveal as little as possible (issue #85)", () => {
  it("send no cookies and no referrer, even on URL ingest where images get one", async () => {
    oembed["blog.example.com"] = async (_t, url) =>
      ({
        status: 200,
        ok: true,
        url,
        headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
        text: async () => page(YT("dQw4w9WgXcQ")),
      }) as unknown as Response;
    oembed["www.youtube.com"] = async (_t, url) => jsonResponse({ title: "A talk" }, url);
    const result = await ingest({ url: "https://blog.example.com/post" });
    expect(result.ok).toBe(true);
    const lookup = fetchMock.mock.calls.find(([u]) =>
      (u as string).startsWith("https://www.youtube.com/oembed"),
    );
    expect(lookup).toBeDefined();
    const init = lookup?.[1] as RequestInit;
    expect(init.credentials).toBe("omit");
    expect(init.referrerPolicy).toBe("no-referrer");
    const names = Object.keys(init.headers as Record<string, string>).map((h) => h.toLowerCase());
    expect(names).not.toContain("cookie");
    expect(names).not.toContain("referer");
  });
});

describe("the lookup cap (issue #85)", () => {
  it("asks about at most 50 videos; the rest keep their markup cards and the ingest succeeds", async () => {
    const ids = Array.from({ length: 52 }, (_, i) => `vid${String(i).padStart(8, "0")}`);
    oembed["www.youtube.com"] = async (target, url) =>
      jsonResponse({ title: `Title ${new URL(target).searchParams.get("v")}` }, url);
    const found = cards(
      await ingestHtml(page(ids.map((id) => `<p>${FILLER}</p>${YT(id)}`).join("\n"))),
    );
    expect(found).toHaveLength(52);
    expect(lookupCalls()).toHaveLength(50);
    expect(found.slice(0, 50).every((c) => c.capture === "captured")).toBe(true);
    expect(found.slice(50).map((c) => c.capture)).toEqual(["not-captured", "not-captured"]);
  });

  it("the same video embedded twice is asked about once and both cards are captured", async () => {
    oembed["www.youtube.com"] = async (_t, url) => jsonResponse({ title: "Twice" }, url);
    const found = cards(
      await ingestHtml(page(`${YT("dQw4w9WgXcQ")}<p>${FILLER}</p>${YT("dQw4w9WgXcQ")}`)),
    );
    expect(found.map((c) => c.capture)).toEqual(["captured", "captured"]);
    expect(lookupCalls()).toHaveLength(1);
  });
});

describe("a captured title is reading text (issue #85)", () => {
  // The text stream is what highlights anchor to, read-aloud speaks and the
  // estimated reading time counts. Selecting inside a card in the reader
  // (capture windows, highlight slicer) is #84's.
  async function ingestBoth(): Promise<{ captured: CanonicalArticle; plain: CanonicalArticle }> {
    const plain = await ingestHtml(page(YT("dQw4w9WgXcQ")));
    oembed["www.youtube.com"] = async (_t, url) =>
      jsonResponse({ title: "Never Gonna Give You Up", author_name: "Rick Astley" }, url);
    const captured = await ingestHtml(page(YT("dQw4w9WgXcQ")));
    return { captured, plain };
  }

  it("is in the card's text stream, between the prose around it; the author is not", async () => {
    const { captured } = await ingestBoth();
    const text = normalizeText(captured);
    const before = text.indexOf("Before the embed.");
    const title = text.indexOf("Never Gonna Give You Up");
    const after = text.indexOf("After the embed.");
    expect(before).toBeGreaterThanOrEqual(0);
    expect(title).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(title);
    expect(text).not.toContain("Rick Astley");
    expect(text).not.toContain("Watch on YouTube");
  });

  it("is read aloud where it occurs", async () => {
    const { captured } = await ingestBoth();
    const spoken = chunkArticleForSpeech(captured).map((c) => c.text);
    const at = spoken.findIndex((t) => t.includes("Never Gonna Give You Up"));
    expect(at).toBeGreaterThan(0);
    expect(spoken.slice(0, at).some((t) => t.startsWith("Before the embed."))).toBe(true);
    expect(spoken.some((t) => t.includes("Rick Astley"))).toBe(false);
  });

  it("counts toward the estimated reading time", async () => {
    const { captured, plain } = await ingestBoth();
    // The reading-time total is the main text's grapheme count. A card
    // already holds its block slot in the stream, so the title adds exactly
    // its own length.
    expect(mainTextLength(captured) - mainTextLength(plain)).toBe("Never Gonna Give You Up".length);
  });
});

/** A lookup responder that never answers until its request is aborted, and
 * records why it was aborted. */
function hangingLookup(reasons: unknown[], requested?: () => void) {
  return async (_t: string, _url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        reasons.push(init.signal?.reason);
        reject(init.signal?.reason);
      });
      requested?.();
    });
}

function ytCard(id: string): Card {
  return {
    kind: "embed-card",
    embedKind: "video",
    provider: { id: "youtube", name: "YouTube" },
    url: `https://www.youtube.com/watch?v=${id}`,
    capture: "not-captured",
  };
}

describe("the shared deadline (issue #85)", () => {
  it("a spent deadline sends no lookups and returns every card unchanged", async () => {
    oembed["www.youtube.com"] = async (_t, url) => jsonResponse({ title: "late" }, url);
    const blocks = [ytCard("aaaaaaaaaaa"), ytCard("bbbbbbbbbbb")];
    const result = await runEmbedStage(blocks, { deadlineAt: Date.now() - 1 });
    expect(result.blocks).toEqual(blocks);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the article's abort signal stops lookups in flight; remaining cards fall back", async () => {
    const reasons: unknown[] = [];
    const controller = new AbortController();
    let requested!: () => void;
    const sent = new Promise<void>((r) => (requested = r));
    oembed["www.youtube.com"] = hangingLookup(reasons, requested);
    const ids = Array.from({ length: 8 }, (_, i) => `vid${String(i).padStart(8, "0")}`);
    const pending = runEmbedStage(ids.map(ytCard), { signal: controller.signal });
    await sent;
    controller.abort(new Error("request closed"));
    const result = await pending;
    expect(
      result.blocks.every((b) => b.kind === "embed-card" && b.capture === "not-captured"),
    ).toBe(true);
    // Only the first concurrent batch was ever sent; nothing after the abort.
    expect(fetchMock.mock.calls.length).toBeLessThan(ids.length);
  });

  describe("at ingest", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("the embed stage stops at its share of the deadline and the asset stage still fetches images", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const reasons: unknown[] = [];
      let requested!: () => void;
      const sent = new Promise<void>((r) => (requested = r));
      oembed["www.youtube.com"] = hangingLookup(reasons, requested);
      const png = Uint8Array.from(atob(TINY_PNG_B64), (ch) => ch.charCodeAt(0));
      oembed["img.example.com"] = async (_t, url) =>
        ({
          status: 200,
          ok: true,
          url,
          headers: new Headers({ "content-type": "image/png" }),
          arrayBuffer: async () => png.slice().buffer,
        }) as unknown as Response;

      const pending = ingestHtml(
        page(`${YT("dQw4w9WgXcQ")}
        <figure><img src="https://img.example.com/a.png" alt="A chart"><figcaption>A chart</figcaption></figure>`),
      );
      await sent;
      await vi.advanceTimersByTimeAsync(EMBED_STAGE_SHARE_MS);
      const article = await pending;

      // The lookup was cut off by the embed stage's share, not its own timeout.
      expect(reasons).toHaveLength(1);
      expect(String(reasons[0])).toContain("embed-stage-deadline");
      expect(cards(article)[0]?.capture).toBe("not-captured");
      const figure = article.blocks.find((b) => b.kind === "figure");
      expect(figure).toMatchObject({ src: expect.stringMatching(/^asset:img-[0-9a-f]{12}$/) });
    });
  });
});

/** A 1×1 PNG. */
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
