// tests/unit/server/epub-embed-cards.spec.ts
// Spec #81 / issue #89 — embeds in EPUB chapters become embed cards built
// from the chapter's own markup, at the ingest seam (the real `ingest`
// orchestrator, an EPUB in, the book envelope out). Recognition is the one
// the article path runs; there are no provider lookups or thumbnail fetches,
// so a book upload stays free of outbound network calls — asserted with a
// fetch stub and a DNS stub that record every call.
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns", () => ({
  default: {
    promises: {
      resolve4: vi.fn(),
      resolve6: vi.fn(),
    },
  },
}));

import dns from "node:dns";
import { ingest } from "../../../server/ingest";
import { normalizeText } from "../../../src/content/normalizeText";
import type { Block, CanonicalArticle } from "../../../src/content/types";
import { chunkArticleForSpeech } from "../../../src/readaloud/chunks";

const resolve4Mock = dns.promises.resolve4 as unknown as ReturnType<typeof vi.fn>;
const resolve6Mock = dns.promises.resolve6 as unknown as ReturnType<typeof vi.fn>;

// ── A tiny deterministic EPUB 3 builder (one document per chapter) ─────────

const MTIME = new Date("2026-01-01T00:00:00Z").getTime();

function xhtml(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en">
  <head><title>${title}</title></head>
  <body>
${body}
  </body>
</html>
`;
}

function buildEpub(chapters: { href: string; title: string; body: string }[]): Uint8Array {
  const toc = chapters.map((d) => `<li><a href="${d.href}">${d.title}</a></li>`).join("\n");
  const nav = xhtml("Contents", `<nav epub:type="toc"><h1>Contents</h1><ol>${toc}</ol></nav>`);
  const manifest = chapters
    .map((d, i) => `<item id="d${i}" href="${d.href}" media-type="application/xhtml+xml"/>`)
    .join("\n");
  const spine = chapters.map((_, i) => `<itemref idref="d${i}"/>`).join("\n");
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">urn:uuid:embed-book</dc:identifier>
    <dc:title>The Embedded Book</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>Ada Author</dc:creator>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${manifest}
  </manifest>
  <spine>
    <itemref idref="nav" linear="no"/>
${spine}
  </spine>
</package>
`;
  const entries: Record<string, [Uint8Array, { level?: 0; mtime: number }]> = {
    mimetype: [strToU8("application/epub+zip"), { level: 0, mtime: MTIME }],
    "META-INF/container.xml": [
      strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
      { mtime: MTIME },
    ],
    "content.opf": [strToU8(opf), { mtime: MTIME }],
    "nav.xhtml": [strToU8(nav), { mtime: MTIME }],
  };
  for (const d of chapters) entries[d.href] = [strToU8(xhtml(d.title, d.body)), { mtime: MTIME }];
  return zipSync(entries);
}

function prose(label: string): string {
  return [1, 2, 3]
    .map(
      (k) => `<p>${label} filler paragraph ${k} keeps the chapter readerable and long enough.</p>`,
    )
    .join("\n");
}

const TWEET = `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Just setting up my twttr.</p>— jack (@jack) <a href="https://twitter.com/jack/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote>`;
const YOUTUBE = `<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="YouTube video player" allowfullscreen="allowfullscreen"></iframe>`;
const UNKNOWN = `<iframe src="https://maps.example.org/embed?q=harbour" width="600" height="450"></iframe>`;

const EMBED_CHAPTER = `<section epub:type="chapter">
<h1>Chapter One</h1>
<p>Before the embeds. ${"The chapter opens with real prose. ".repeat(4)}</p>
${TWEET}
${YOUTUBE}
${UNKNOWN}
<p>After the embeds. ${"The chapter closes with more prose. ".repeat(4)}</p>
${prose("One")}
</section>`;

// ── Reading the envelope ────────────────────────────────────────────────────

type Card = Extract<Block, { kind: "embed-card" }>;

function cards(article: CanonicalArticle): Card[] {
  const out: Card[] = [];
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "embed-card") out.push(b);
      else if (b.kind === "blockquote") walk(b.children);
      else if (b.kind === "bulleted-list" || b.kind === "numbered-list") {
        for (const item of b.items) walk(item.content);
      }
    }
  };
  walk(article.blocks);
  return out;
}

async function ingestBook(bytes: Uint8Array): Promise<CanonicalArticle[]> {
  const response = await ingest({ epub: Buffer.from(bytes).toString("base64") });
  if (!response.ok || !("book" in response)) {
    throw new Error(`expected a book envelope, got ${JSON.stringify(response)}`);
  }
  return response.articles;
}

async function embedChapter(): Promise<CanonicalArticle> {
  const articles = await ingestBook(
    buildEpub([{ href: "ch1.xhtml", title: "Chapter One", body: EMBED_CHAPTER }]),
  );
  expect(articles).toHaveLength(1);
  return articles[0]!;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resolve4Mock.mockReset();
  resolve6Mock.mockReset();
  resolve4Mock.mockRejectedValue(new Error("EPUB ingest must not resolve DNS"));
  resolve6Mock.mockRejectedValue(new Error("EPUB ingest must not resolve DNS"));
  fetchMock = vi.fn(async (url: string) => {
    throw new Error(`EPUB ingest must not fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EPUB chapters: embed cards from the chapter's markup (issue #89)", () => {
  it("a tweet blockquote, a YouTube iframe and an unknown iframe become a post card and two not-captured cards", async () => {
    const chapter = await embedChapter();
    expect(cards(chapter)).toEqual([
      {
        kind: "embed-card",
        embedKind: "post",
        provider: { id: "x", name: "X" },
        url: "https://twitter.com/jack/status/20",
        author: { name: "jack", handle: "@jack" },
        text: [[{ text: "Just setting up my twttr.", marks: [] }]],
        capture: "from-markup",
      },
      {
        kind: "embed-card",
        embedKind: "video",
        provider: { id: "youtube", name: "YouTube" },
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        capture: "not-captured",
      },
      {
        kind: "embed-card",
        embedKind: "other",
        provider: { id: "unknown", name: "maps.example.org" },
        url: "https://maps.example.org/embed?q=harbour",
        capture: "not-captured",
      },
    ]);
    // The tweet is a card, not a quotation, and the cards keep their place.
    const kinds = chapter.blocks.map((b) => b.kind);
    expect(kinds).not.toContain("blockquote");
    const first = kinds.indexOf("embed-card");
    expect(kinds.slice(first, first + 3)).toEqual(["embed-card", "embed-card", "embed-card"]);
  });

  it("makes no network requests and no DNS lookups", async () => {
    await embedChapter();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolve4Mock).not.toHaveBeenCalled();
    expect(resolve6Mock).not.toHaveBeenCalled();
  });

  it("cards add no unsupported-parts warning to the chapter", async () => {
    const chapter = await embedChapter();
    expect(chapter.ingestionMeta?.extractionWarnings ?? []).toEqual([]);
    expect(chapter.blocks.some((b) => b.kind === "unsupported")).toBe(false);
  });

  it("the post's text is in the chapter's text stream and read aloud where it occurs", async () => {
    const chapter = await embedChapter();
    expect(normalizeText(chapter)).toContain("Just setting up my twttr.");
    const spoken = chunkArticleForSpeech(chapter).map((c) => c.text);
    const at = spoken.findIndex((t) => t.includes("Just setting up my twttr."));
    expect(at).toBeGreaterThan(0);
    expect(spoken.slice(0, at).some((t) => t.startsWith("Before the embeds."))).toBe(true);
  });

  it("a source link posing as a placeholder stays plain text", async () => {
    const articles = await ingestBook(
      buildEpub([
        {
          href: "ch1.xhtml",
          title: "Chapter One",
          body: `<section><h1>Chapter One</h1><p>See <a href="#embed-1">this forged link</a> here.</p>${UNKNOWN}${prose("One")}</section>`,
        },
      ]),
    );
    const chapter = articles[0]!;
    expect(cards(chapter).map((c) => c.url)).toEqual(["https://maps.example.org/embed?q=harbour"]);
    const forged = chapter.blocks.find(
      (b) => b.kind === "paragraph" && b.content.some((r) => r.text.includes("forged")),
    );
    expect(forged).toMatchObject({
      kind: "paragraph",
      content: [{ text: "See this forged link here.", marks: [] }],
    });
  });
});
