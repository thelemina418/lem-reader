// tests/e2e/imagery/embed-thumbnails.spec.ts
// Spec #81 / issue #86 — a captured embed card's thumbnail is a stored
// `img-` asset, rendered from a local blob like a figure's image:
//
//   1. offline reopen: an article whose card thumbnail lives in the Dexie
//      assets store reopens with the thumbnail decoded from a local blob,
//      ZERO third-party requests (the offline-reopen abort guard), and no
//      remote thumbnail URL anywhere in the DOM. Chromium + Firefox (WebKit
//      cannot put Blobs into IndexedDB — the offline-reopen boundary).
//   2. geometry: the thumbnail's box takes the stored aspect, is the same
//      size before and after the image decodes, and walking every page
//      (so every thumbnail loads) leaves the page count unchanged with no
//      fallback banner. Seeded under the registry-backed id so the asset
//      resolves without a Blob put (engine-complete).
import { test, expect, type Page } from "@playwright/test";
import { ArticleSchema, type CanonicalArticle } from "../../../src/content/schema";
import {
  openArticle,
  switchMode,
  totalPages,
  turnToPage,
  registrySample,
  sampleBytes,
  seedImageryArticle,
  waitForDecoded,
} from "./_helpers";

const EXTERNAL_GUARD = /^https?:\/\/(?!localhost)/i;
const REMOTE_THUMB = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

function armGuard(page: Page): { external: () => string[] } {
  const external: string[] = [];
  void page.route(EXTERNAL_GUARD, (route) => route.abort());
  page.on("request", (req) => {
    if (EXTERNAL_GUARD.test(req.url())) external.push(req.url());
  });
  return { external: () => external };
}

const PROSE = [
  "This essay embeds a talk. The card in its flow carries the provider's still thumbnail, stored with the article when it was saved, so the card is recognisable and works offline.",
  "Nothing from the video service loads while reading: the card is a calm, static group with a link to watch the original in a new tab.",
  "The thumbnail's box is reserved from the stored dimensions, so the page never moves when the image paints.",
];

function cardArticle(id: string, assetId: string, width: number, height: number): CanonicalArticle {
  const paragraph = (text: string) => ({ kind: "paragraph", content: [{ text, marks: [] }] });
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/embed-thumbnails",
      title: "An Essay With A Captured Talk",
      retrievedAt: "2026-11-28T00:00:00.000Z",
      originalHtmlHash: `sha256:${"0".repeat(64)}`,
    },
    blocks: [
      ...PROSE.map(paragraph),
      {
        kind: "embed-card",
        embedKind: "video",
        provider: { id: "youtube", name: "YouTube" },
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        title: [{ text: "A captured talk", marks: [] }],
        author: { name: "A Channel" },
        thumbnail: { src: `asset:${assetId}`, originalSrc: REMOTE_THUMB, alt: "", width, height },
        capture: "captured",
      },
      ...PROSE.map(paragraph),
      ...PROSE.map(paragraph),
    ],
  });
}

/** The visible card thumbnails — never the hidden measurement body. */
const VISIBLE_THUMB =
  ".page-fragment .embed-card-thumbnail, .article-body:not(.article-body-measurement) .embed-card-thumbnail";

test.describe("embed card thumbnails (issue #86)", () => {
  test("reopen renders the stored thumbnail from a local blob with zero third-party requests", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName === "webkit",
      "WebKit cannot store Blob values in IndexedDB (deferred-items.md) — persisted-asset seeding is engine-skipped",
    );
    // The card (~392px) needs a page whose 75% oversize threshold holds it;
    // under the header and the reader bar (issue #212) a 720px-tall window
    // leaves a 520px page and the card honestly falls back. The geometry
    // test below uses the same tall window.
    await page.setViewportSize({ width: 1280, height: 1000 });
    const jpeg = registrySample("jpeg");
    const article = cardArticle("embed-thumb-dexie-e2e", jpeg.assetId, jpeg.width, jpeg.height);
    const dataBytes = await sampleBytes(jpeg);

    const guard = armGuard(page);
    await seedImageryArticle(page, article, [
      {
        assetId: jpeg.assetId,
        contentType: jpeg.contentType,
        byteLength: dataBytes.length,
        dataBytes,
      },
    ]);
    await openArticle(page, article.id);
    await switchMode(page); // scrolling: the card mounts in the visible body

    const img = page.locator(`${VISIBLE_THUMB.split(", ")[1]} img`);
    await expect(img).toHaveCount(1, { timeout: 10_000 });
    await expect(img).toHaveAttribute("src", /^blob:/);
    await expect(img).toHaveAttribute("alt", "");
    await waitForDecoded(img);

    expect(guard.external(), guard.external().join("\n")).toEqual([]);
    const html = await page.content();
    expect(html).not.toContain("i.ytimg.com");
  });

  test("the thumbnail box keeps the stored aspect before and after decode; page count never changes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    const jpeg = registrySample("jpeg");
    // Registry-backed id: resolves from the bundled registry, no Blob put.
    const article = cardArticle("figure-heavy", jpeg.assetId, jpeg.width, jpeg.height);
    await seedImageryArticle(page, article);
    await openArticle(page, article.id);
    await expect(
      page.getByRole("heading", { level: 1, name: article.provenance.title }),
    ).toBeVisible();

    const pagesBefore = await totalPages(page);
    expect(pagesBefore).toBeGreaterThan(0);

    // Walk every page; on the card's page, measure the box, decode, re-measure.
    let measured = 0;
    for (let target = 0; target < pagesBefore; target += 1) {
      await turnToPage(page, target);
      const box = page.locator(".page-fragment .embed-card-thumbnail");
      if ((await box.count()) === 0) continue;
      const before = await box.first().boundingBox();
      const img = box.first().locator("img");
      await waitForDecoded(img);
      const after = await box.first().boundingBox();
      expect(before).not.toBeNull();
      expect(after).toEqual(before);
      const ratio = after!.width / after!.height;
      expect(Math.abs(ratio - jpeg.width / jpeg.height)).toBeLessThanOrEqual(0.03);
      // The img fills its reserved box exactly.
      const imgBox = await img.boundingBox();
      expect(imgBox?.width).toBeCloseTo(after!.width, 0);
      expect(imgBox?.height).toBeCloseTo(after!.height, 0);
      measured += 1;
    }
    expect(measured, "the walk must find the card's thumbnail").toBe(1);

    expect(await totalPages(page), "thumbnail load must not change the page count").toBe(
      pagesBefore,
    );
    await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
  });
});
