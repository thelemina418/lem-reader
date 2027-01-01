// tests/e2e/embed-transcript-action.spec.ts
// Issue #88 (spec #81) — "Add transcript to library" on a YouTube embed
// card, over the embed-case fixture (one YouTube card among four other
// providers). The ingest endpoint is stubbed with page.route (prior art:
// ingestion/youtube-transcript.spec.ts); the policy module's unit test owns
// the outcome mapping. Here: only the YouTube card offers the action, it is
// keyboard-reachable with a focus ring, and every outcome lands in the
// status region without moving the reader's place.
import { test, expect, type Page } from "@playwright/test";
import {
  currentPageIdx,
  modeToggle,
  openArticle,
  pressTab,
  switchMode,
  totalPages,
  turnToPage,
  wipeDatabase,
} from "./annotations/_fixtures";

const FIXTURE = "embed-case";
const CARD_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=130s";
const VIDEO_ID = "aqz-KE-bpKQ";
const ARTICLE_ID = "yt-e2e-card-video";
const TITLE = "Big Buck Bunny, Narrated";
const ACTION = "Add transcript to library";

function transcriptEnvelope() {
  const paragraphs = [
    "A large rabbit wakes up in a meadow and stretches in the morning sun.",
    "Three small rodents watch from a tree and plan their mischief for the day.",
  ];
  return {
    ok: true,
    confidence: { state: "confident" },
    article: {
      id: ARTICLE_ID,
      revision: 1,
      lang: "en",
      provenance: {
        sourceUrl: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
        title: TITLE,
        author: "Blender Studio",
        retrievedAt: "2026-11-28T12:00:00.000Z",
        originalHtmlHash: "sha256:" + "a".repeat(64),
      },
      blocks: paragraphs.map((text) => ({ kind: "paragraph", content: [{ text }] })),
      footnotes: [],
      ingestionMeta: {
        source: "youtube",
        origin: "url",
        sourceUrl: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
        originalHtmlHash: "sha256:" + "a".repeat(64),
        fetchedAt: "2026-11-28T12:00:00.000Z",
        extractionConfidence: "high",
        extractionWarnings: [],
        transcript: {
          videoId: VIDEO_ID,
          durationSeconds: 596,
          captionSource: "manual",
          captionLanguage: "en",
          segments: paragraphs.map((_, blockIndex) => ({
            blockIndex,
            startMs: blockIndex * 30_000,
          })),
        },
      },
    },
  };
}

/** Stub POST /api/ingest with one response; returns the posted urls. */
function mockIngest(page: Page, respond: { status?: number; body: unknown }): () => string[] {
  const posted: string[] = [];
  void page.route("**/api/ingest", async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    posted.push(body.url ?? "");
    await route.fulfill({
      status: respond.status ?? 200,
      contentType: "application/json",
      body: JSON.stringify(respond.body),
    });
  });
  return () => posted;
}

function surface(page: Page) {
  return page.locator(".article-body:not(.article-body-measurement)");
}

function actionButton(page: Page) {
  return surface(page)
    .getByRole("group", { name: "YouTube video", exact: true })
    .getByRole("button", { name: ACTION });
}

function transcriptStatus(page: Page) {
  return page.locator(".transcript-notice .transcript-notice-status");
}

async function ensureMode(page: Page, mode: "paginated" | "scrolling"): Promise<void> {
  const pressed = await modeToggle(page).getAttribute("aria-pressed");
  if (pressed !== String(mode === "paginated")) await switchMode(page);
}

test.describe("embed card: Add transcript to library (issue #88)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  test("only the YouTube card offers the action; it is keyboard-reachable with a focus ring", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    await expect(surface(page).getByRole("button", { name: ACTION })).toHaveCount(1);
    const button = actionButton(page);
    await expect(button).toBeVisible();
    for (let i = 0; i < 80; i++) {
      await pressTab(page);
      if (await button.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(button).toBeFocused();
    const outline = await button.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
  });

  test("scrolling: adds the transcript, reports success with an open link, and keeps the reader's place", async ({
    page,
  }) => {
    const posted = mockIngest(page, { body: transcriptEnvelope() });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const button = actionButton(page);
    await button.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await button.click();
    await expect(transcriptStatus(page)).toContainText("Transcript added to your library.");
    expect(posted()).toEqual([CARD_URL]);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    await expect(page).toHaveURL(new RegExp(`#/article/${FIXTURE}$`));
    const open = transcriptStatus(page).getByRole("link", { name: "Open the transcript" });
    await expect(open).toHaveAttribute("href", `#/article/${ARTICLE_ID}`);
    await open.click();
    await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible();
  });

  test("paginated: the current page is unchanged after the action", async ({ page }) => {
    mockIngest(page, { body: transcriptEnvelope() });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "paginated");
    const pages = await totalPages(page);
    let cardPage = -1;
    for (let p = 0; p < pages && cardPage < 0; p++) {
      await turnToPage(page, p);
      if (await page.locator(".page-fragment [data-embed-card] button").count()) cardPage = p;
    }
    expect(cardPage).toBeGreaterThanOrEqual(0);
    await page
      .locator(".page-fragment")
      .getByRole("group", { name: "YouTube video", exact: true })
      .getByRole("button", { name: ACTION })
      .click();
    await expect(transcriptStatus(page)).toContainText("Transcript added to your library.");
    expect(await currentPageIdx(page)).toBe(cardPage);
  });

  test("a video already in the library reports so with an open link and adds nothing", async ({
    page,
  }) => {
    const posted = mockIngest(page, { body: transcriptEnvelope() });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    await actionButton(page).click();
    await expect(transcriptStatus(page)).toContainText("Transcript added to your library.");
    await actionButton(page).click();
    await expect(transcriptStatus(page)).toContainText("Already in your library.");
    await expect(
      transcriptStatus(page).getByRole("link", { name: "Open the transcript" }),
    ).toHaveAttribute("href", `#/article/${ARTICLE_ID}`);
    // The second press never re-ingests.
    expect(posted()).toEqual([CARD_URL]);
  });

  test("no transcript reports a calm message and changes nothing", async ({ page }) => {
    mockIngest(page, { body: { ok: false, reason: "youtube-no-captions" } });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    await actionButton(page).click();
    await expect(transcriptStatus(page)).toContainText(
      "This video has no captions, so there is no transcript to read.",
    );
    await expect(transcriptStatus(page).getByRole("link")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`#/article/${FIXTURE}$`));
    // The action stays available to retry.
    await expect(actionButton(page)).toBeEnabled();
  });

  test("a failed request reports a calm message", async ({ page }) => {
    mockIngest(page, { status: 500, body: "boom" });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    await actionButton(page).click();
    await expect(transcriptStatus(page)).toContainText(/Couldn't|try again/i);
    await expect(transcriptStatus(page).getByRole("link")).toHaveCount(0);
  });
});
