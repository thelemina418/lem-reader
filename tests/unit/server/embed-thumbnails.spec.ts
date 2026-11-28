// tests/unit/server/embed-thumbnails.spec.ts
// Spec #81 / issue #86 — captured embed cards get a thumbnail stored with
// the article, like a figure's image. The REAL `ingest` orchestrator runs
// with DNS faked via vi.mock("node:dns") and the network faked via
// vi.stubGlobal("fetch"), each request routed by host: the provider's oEmbed
// endpoint or an image host. Pinned by what the ingest returns.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { ingest } from "../../../server/ingest";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import type { AssetEnvelope } from "../../../src/ingestion/types";
import { ANIMATED_GIF_B64, FIGURE_PNG_B64, PIXEL_BOMB_PNG_B64 } from "./epub-fixtures";

vi.mock("node:dns", () => ({
  default: { promises: { resolve4: vi.fn(), resolve6: vi.fn() } },
}));

import dns from "node:dns";

const resolve4Mock = dns.promises.resolve4 as unknown as ReturnType<typeof vi.fn>;
const resolve6Mock = dns.promises.resolve6 as unknown as ReturnType<typeof vi.fn>;

const FILLER =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.";

function page(embedHtml: string): string {
  return `<!doctype html><html lang="en"><head><title>Thumbnails</title></head><body><article>
    <h1>Thumbnails</h1>
    <p>Before the embed. ${FILLER}</p>
    ${embedHtml}
    <p>After the embed. ${FILLER}</p>
    <p>${FILLER}</p>
  </article></body></html>`;
}

const YT = (id: string) =>
  `<iframe width="560" height="315" src="https://www.youtube.com/embed/${id}" allowfullscreen></iframe>`;

type Card = Extract<Block, { kind: "embed-card" }>;

function cards(article: CanonicalArticle): Card[] {
  return article.blocks.filter((b): b is Card => b.kind === "embed-card");
}

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
const assetIdOf = (bytes: Uint8Array) =>
  "img-" + createHash("sha256").update(bytes).digest("hex").slice(0, 12);

function jsonResponse(value: unknown, url: string): Response {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return {
    status: 200,
    ok: true,
    url,
    headers: new Headers({ "content-type": "application/json" }),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    }),
  } as unknown as Response;
}

function imageResponse(bytes: Uint8Array, url: string, type = "image/png"): Response {
  return {
    status: 200,
    ok: true,
    url,
    headers: new Headers({ "content-type": type }),
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Response;
}

/** Image bytes by URL; a URL not listed answers 404. */
let images: Record<string, { bytes: Uint8Array; type?: string }>;
let fetchMock: ReturnType<typeof vi.fn>;

/** The YouTube oEmbed answer for `id`: title + author + a thumbnail URL. */
function youtubeOembed(id: string, extra: Record<string, unknown> = {}) {
  return {
    type: "video",
    title: `Video ${id}`,
    author_name: "A Channel",
    thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    ...extra,
  };
}

beforeEach(() => {
  resolve4Mock.mockReset();
  resolve6Mock.mockReset();
  resolve4Mock.mockResolvedValue(["93.184.216.34"]);
  resolve6Mock.mockResolvedValue([]);
  images = {};
  fetchMock = vi.fn(async (url: string) => {
    const u = new URL(url);
    if (u.hostname === "www.youtube.com" && u.pathname === "/oembed") {
      const id = new URL(u.searchParams.get("url") ?? "").searchParams.get("v") ?? "";
      return jsonResponse(youtubeOembed(id), url);
    }
    const image = images[url];
    if (image) return imageResponse(image.bytes, url, image.type);
    return { status: 404, ok: false, url, headers: new Headers() } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function ingestHtml(
  html: string,
): Promise<{ article: CanonicalArticle; assets: AssetEnvelope[] }> {
  const result = await ingest({ html });
  if (!result.ok || !("article" in result)) {
    throw new Error(`ingest refused: ${JSON.stringify(result)}`);
  }
  return { article: result.article, assets: result.assets ?? [] };
}

describe("a captured card's thumbnail is stored with the article (issue #86)", () => {
  it("arrives as an img- asset the card references, with stored dims and decorative alt", async () => {
    const png = bytesOf(FIGURE_PNG_B64);
    images["https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"] = { bytes: png };
    const { article, assets } = await ingestHtml(page(YT("abcdefghijk")));

    const assetId = assetIdOf(png);
    expect(assets.map((a) => a.assetId)).toEqual([assetId]);
    expect(cards(article)[0]?.thumbnail).toEqual({
      src: `asset:${assetId}`,
      originalSrc: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
      alt: "", // the captured title already says what the video is
      width: 8,
      height: 6,
    });
    expect(article.ingestionMeta?.extractionWarnings).toEqual([]);
  });

  it.each([
    ["missing (404)", undefined],
    ["animated", { bytes: bytesOf(ANIMATED_GIF_B64), type: "image/gif" }],
    ["over the pixel cap", { bytes: bytesOf(PIXEL_BOMB_PNG_B64) }],
    [
      "not an image",
      {
        bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
        type: "image/svg+xml",
      },
    ],
  ])(
    "a %s thumbnail leaves a clean card with no image and no images warning",
    async (_l, image) => {
      if (image) images["https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"] = image;
      const { article, assets } = await ingestHtml(page(YT("abcdefghijk")));

      const [card] = cards(article);
      expect(card?.capture).toBe("captured");
      expect(card).not.toHaveProperty("thumbnail");
      expect(assets).toEqual([]);
      expect(article.ingestionMeta?.extractionWarnings).toEqual([]);
    },
  );

  it("a figure and a thumbnail both refused: only the figure is in the images warning", async () => {
    const { article } = await ingestHtml(
      page(`${YT("abcdefghijk")}
      <figure><img src="https://img.example.com/gone.png" alt="A chart"><figcaption>A chart</figcaption></figure>`),
    );
    expect(cards(article)[0]).not.toHaveProperty("thumbnail");
    expect(article.ingestionMeta?.extractionWarnings).toEqual(["1 image could not be included"]);
  });

  it("a YouTube card whose lookup failed still gets its well-known thumbnail, stored like any other", async () => {
    const png = bytesOf(FIGURE_PNG_B64);
    images["https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"] = { bytes: png };
    fetchMock.mockImplementation(async (url: string) => {
      const image = images[url];
      if (image) return imageResponse(image.bytes, url, image.type);
      return { status: 404, ok: false, url, headers: new Headers() } as unknown as Response;
    });
    const { article, assets } = await ingestHtml(page(YT("abcdefghijk")));
    const [card] = cards(article);
    expect(card?.capture).toBe("not-captured");
    expect(assets.map((a) => a.assetId)).toEqual([assetIdOf(png)]);
    expect(card?.thumbnail).toEqual({
      src: `asset:${assetIdOf(png)}`,
      originalSrc: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
      alt: "Thumbnail for a YouTube video",
      width: 8,
      height: 6,
    });
  });

  it("a YouTube lookup with no thumbnail_url falls back to the well-known thumbnail", async () => {
    const png = bytesOf(FIGURE_PNG_B64);
    images["https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"] = { bytes: png };
    fetchMock.mockImplementation(async (url: string) => {
      const u = new URL(url);
      if (u.hostname === "www.youtube.com" && u.pathname === "/oembed") {
        return jsonResponse(youtubeOembed("abcdefghijk", { thumbnail_url: undefined }), url);
      }
      const image = images[url];
      if (image) return imageResponse(image.bytes, url, image.type);
      return { status: 404, ok: false, url, headers: new Headers() } as unknown as Response;
    });
    const { article } = await ingestHtml(page(YT("abcdefghijk")));
    expect(cards(article)[0]?.capture).toBe("captured");
    expect(cards(article)[0]?.thumbnail?.originalSrc).toBe(
      "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
    );
  });

  it("a card of another provider that was not captured gets no thumbnail and no image request", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      return { status: 404, ok: false, url, headers: new Headers() } as unknown as Response;
    });
    const { article } = await ingestHtml(
      page(
        `<iframe src="https://player.vimeo.com/video/76979871" width="640" height="360"></iframe>`,
      ),
    );
    expect(cards(article)[0]?.capture).toBe("not-captured");
    expect(cards(article)[0]).not.toHaveProperty("thumbnail");
    const requested = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(requested.every((u) => new URL(u).hostname === "vimeo.com")).toBe(true);
  });
});
