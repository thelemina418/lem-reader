// Spec #81 / issue #90 — Reprocessing brings embed cards to an existing
// article. The ingest endpoint is mocked (the reprocess-url precedent): the
// saved revision holds a tweet as a quotation and has dropped a video; the
// re-fetched page has a post card and a card that captured nothing. The
// preview names both cards (the not-captured one has no text for the passage
// diff to show), reports each highlight's re-match outcome, and cancelling
// leaves the article unchanged; applying writes the cards.
import { openSourceTool } from "../readingDetails";
import { test, expect } from "@playwright/test";
import { ArticleSchema } from "../../../src/content/schema";
import { deriveQuoteSelector, normalizeText } from "../../../src/content/normalizeText";
import { prepareFreshPage, seedRows, readRow } from "../portability/_portability";
import { BASE } from "../_base";
import { gotoThenReload } from "../_navigation";

const para = (text: string) => ({ kind: "paragraph", content: [{ text, marks: [] }] });
const INTRO = "Calm readers keep their place through long arguments, page after page.";
const TWEET =
  "Rewatched the open rabbit film with my niece tonight. She laughed at the butterfly for a full minute.";
const ATTRIBUTION = "— Ada Okafor (@adaokafor) November 20, 2023";

const saved = ArticleSchema.parse({
  id: "film-essay",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/film",
    title: "An essay with embeds",
    retrievedAt: "2026-01-01T00:00:00Z",
    originalHtmlHash: "hash-at-add",
  },
  blocks: [para(INTRO), { kind: "blockquote", children: [para(TWEET), para(ATTRIBUTION)] }],
  ingestionMeta: {
    source: "url",
    sourceUrl: "https://example.com/film",
    fetchedAt: "2026-01-01T00:00:00Z",
    originalHtmlHash: "hash-at-add",
    extractionConfidence: "high",
  },
});
const postCard = {
  kind: "embed-card",
  embedKind: "post",
  provider: { id: "x", name: "X" },
  url: "https://twitter.com/adaokafor/status/1726483920175439872",
  author: { name: "Ada Okafor", handle: "@adaokafor" },
  text: [[{ text: TWEET, marks: [] }]],
  capture: "from-markup",
};
const videoCard = {
  kind: "embed-card",
  embedKind: "video",
  provider: { id: "vimeo", name: "Vimeo" },
  url: "https://vimeo.com/1084537",
  capture: "not-captured",
};
const fresh = { ...saved, blocks: [para(INTRO), postCard, videoCard] };

function highlight(id: string, exact: string) {
  const text = normalizeText(saved);
  const start = [...text.slice(0, text.indexOf(exact))].length;
  const position = { start, end: start + [...exact].length };
  return {
    schemaVersion: 1,
    id,
    articleId: saved.id,
    revision: 1,
    position,
    quote: deriveQuoteSelector(saved, position),
    createdAt: "2026-01-02T00:00:00Z",
  };
}

test("the reprocess preview names the embed cards an article gains", async ({ page }) => {
  await prepareFreshPage(page);
  await seedRows(page, {
    articles: [saved],
    highlights: [
      highlight("h-words", "laughed at the butterfly"),
      highlight("h-attribution", "Ada Okafor (@adaokafor)"),
    ],
  });
  await page.route("**/api/ingest", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, article: fresh, confidence: { state: "confident" } }),
    }),
  );
  await gotoThenReload(page, `${BASE}/#/`);
  const openPreview = async () => {
    await page
      .getByRole("button", {
        name: `Edit reading details for ${saved.provenance.title}`,
        exact: true,
      })
      .click();
    await openSourceTool(page, "Reprocess article");
    await page.getByRole("button", { name: "Preview reprocessing", exact: true }).click();
    return page.getByRole("region", { name: "Reprocess preview" });
  };

  const region = await openPreview();
  await expect(region.getByText("Embed cards: 2 added.")).toBeVisible();
  const cards = region.getByRole("list", { name: "Embed cards after reprocessing" });
  await expect(cards.getByRole("listitem")).toHaveText([
    "Added: X post by Ada Okafor",
    "Added: Vimeo video, not captured",
  ]);
  await expect(region.getByText("“laughed at the butterfly” — re-matches")).toBeVisible();
  await expect(region.getByText(/“Ada Okafor \(@adaokafor\)” — orphaned/)).toBeVisible();

  // Cancelling discards the preview: the saved quotation stays.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(ArticleSchema.parse(await readRow(page, "articles", saved.id))).toEqual(saved);

  await openPreview();
  await page.getByRole("button", { name: "Apply reprocessing", exact: true }).click();
  await expect(page.locator("dialog.edit-metadata")).not.toBeVisible();
  const after = ArticleSchema.parse(await readRow(page, "articles", saved.id));
  expect(after.revision).toBe(2);
  expect(after.blocks).toEqual(fresh.blocks);
});
