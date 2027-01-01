// tests/unit/server/epub-cover.spec.ts
// Issue #207 (CONTEXT.md "Cover") — the cover a book DECLARES, found at
// ingest: the EPUB 3 manifest item with properties="cover-image", else the
// EPUB 2 <meta name="cover"> naming a manifest item; never a guess. The
// declared bytes run through the same sniff seam and caps as every chapter
// figure, so an unsafe or unreadable cover is simply no cover.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  epubToBooks,
  findDeclaredCover,
  parseEpubArchive,
  type EpubManifestItem,
} from "../../../server/epubToBooks";
import {
  COVER_PNG_HEIGHT,
  COVER_PNG_WIDTH,
  coverEpub2Book,
  coverImageBook,
  coverMetaBook,
  coverPng,
  validBookEpub3,
} from "./epub-fixtures";

const item = (
  id: string,
  href: string,
  mediaType: string,
  properties?: string,
): EpubManifestItem => ({ id, href, mediaType, ...(properties ? { properties } : {}) });

describe("findDeclaredCover", () => {
  const chapter = item("c1", "OEBPS/ch1.xhtml", "application/xhtml+xml");

  it("takes the EPUB 3 cover-image property first", () => {
    const declared = item("art", "OEBPS/images/a.jpg", "image/jpeg", "cover-image");
    const meta = item("meta-cover", "OEBPS/images/b.jpg", "image/jpeg");
    expect(findDeclaredCover([chapter, meta, declared], "meta-cover", "OEBPS")).toBe(declared);
  });

  it("reads the property among several space-separated properties", () => {
    const declared = item("art", "OEBPS/a.png", "image/png", "svg cover-image");
    expect(findDeclaredCover([declared], undefined, "OEBPS")).toBe(declared);
  });

  it("falls back to the EPUB 2 meta naming a manifest id", () => {
    const meta = item("my-cover", "OEBPS/images/cover.png", "image/png");
    expect(findDeclaredCover([chapter, meta], "my-cover", "OEBPS")).toBe(meta);
  });

  it("accepts a meta that names the image's href instead of its id", () => {
    const meta = item("img1", "OEBPS/images/cover.png", "image/png");
    expect(findDeclaredCover([chapter, meta], "images/cover.png", "OEBPS")).toBe(meta);
  });

  it("never treats a non-image item as a cover", () => {
    const page = item("cover", "OEBPS/cover.xhtml", "application/xhtml+xml", "cover-image");
    expect(findDeclaredCover([page], "cover", "OEBPS")).toBeUndefined();
  });

  it("has no cover when the book declares none (no guessing by name)", () => {
    const named = item("cover", "OEBPS/images/cover.jpg", "image/jpeg");
    expect(findDeclaredCover([chapter, named], undefined, "OEBPS")).toBeUndefined();
  });
});

describe("epubToBooks — declared covers", () => {
  const idOf = (bytes: Uint8Array) =>
    "img-" + createHash("sha256").update(bytes).digest("hex").slice(0, 12);

  it("EPUB 3: captures the cover-image item, sniffed with its real dimensions", async () => {
    const archive = parseEpubArchive(coverImageBook());
    expect(archive.coverItem?.href).toBe("images/front.png");
    const result = await epubToBooks(coverImageBook());
    expect(result.cover).toMatchObject({
      assetId: idOf(coverPng()),
      contentType: "image/png",
      width: COVER_PNG_WIDTH,
      height: COVER_PNG_HEIGHT,
    });
    // The cover plate is not a chapter, and the cover is no chapter's asset.
    expect(result.chapters.map((c) => c.title)).toEqual([
      "Chapter 1. The Lamp Room",
      "Chapter 2. Fog Signals",
    ]);
    expect(result.chapters.flatMap((c) => c.assets)).toEqual([]);
  });

  it("EPUB 2: captures the cover named by <meta name=cover>", async () => {
    const result = await epubToBooks(coverEpub2Book());
    expect(result.cover).toMatchObject({
      assetId: idOf(coverPng(240, 360)),
      width: 240,
      height: 360,
    });
  });

  it("EPUB 2 meta inside an EPUB 3 package still counts", async () => {
    const result = await epubToBooks(coverMetaBook());
    expect(result.cover?.contentType).toBe("image/png");
  });

  it("a book that declares no cover has none", async () => {
    const result = await epubToBooks(validBookEpub3());
    expect(result.cover).toBeUndefined();
    expect("cover" in result).toBe(false);
  });
});
