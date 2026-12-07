// tests/e2e/post-cards.spec.ts
// Spec #81 / issue #84 — post cards in the reader, over the embed-case
// canonical fixture: a post's text is reading text (highlightable, listed in
// the annotation panel and Annotations review, read aloud) while the card's
// chrome is not; a post taller than a page splits between its paragraphs,
// header with the first part, open link with the last.
import { test, expect, type Page } from "@playwright/test";
import {
  BASE,
  announcementRegion,
  drawerTrigger,
  modeToggle,
  openArticle,
  switchMode,
  totalPages,
  turnToPage,
  wipeDatabase,
} from "./annotations/_fixtures";
import { clearAllRows } from "./readaloud/_harness";
import { installFakeSpeech } from "./readaloud/_speech";
import { FOLLOW_LABELS } from "../../src/reader/ReadAloudBar";
import { bundledFixtures } from "../../src/fixtures";

const FIXTURE = "embed-case";
const ARTICLE = bundledFixtures.find((a) => a.id === FIXTURE)!;
const LONG_POST = "X post by Studio Archive";
const LONG_POST_PARAGRAPHS = (() => {
  const card = ARTICLE.blocks.find(
    (b) => b.kind === "embed-card" && b.author?.name === "Studio Archive",
  );
  if (card?.kind !== "embed-card") throw new Error("fixture lost its long post");
  return (card.text ?? []).map((runs) => runs.map((r) => r.text).join(""));
})();

async function ensureMode(page: Page, mode: "paginated" | "scrolling"): Promise<void> {
  const pressed = await modeToggle(page).getAttribute("aria-pressed");
  if (pressed !== String(mode === "paginated")) await switchMode(page);
}

/** The live reading surface's card with this group name (never the hidden
 * measurement clone). */
function liveCards(page: Page, name: string) {
  return page
    .locator(".page-fragment, .article-body:not(.article-body-measurement):not(.paginated-surface)")
    .getByRole("group", { name, exact: true });
}

/** Select from `startText` (its first occurrence, in a text node under the
 * live card named `name`) through the end of `endText`. */
async function selectInCard(
  page: Page,
  name: string,
  startText: string,
  endText: string = startText,
): Promise<void> {
  const ok = await page.evaluate(
    ({ name, startText, endText }) => {
      const card = [...document.querySelectorAll<HTMLElement>("[data-embed-card]")].find(
        (el) =>
          el.getAttribute("aria-label") === name &&
          el.closest(".article-body-measurement") === null &&
          el.getClientRects().length > 0,
      );
      if (!card) return false;
      const texts: Text[] = [];
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
      const start = texts.find((t) => t.data.includes(startText));
      const end = texts.find((t) => t.data.includes(endText));
      if (!start || !end) return false;
      const range = document.createRange();
      range.setStart(start, start.data.indexOf(startText));
      range.setEnd(end, end.data.indexOf(endText) + endText.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    },
    { name, startText, endText },
  );
  expect(ok, `selection set in ${name}`).toBe(true);
}

test.describe("post cards (spec #81, issue #84)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  test("a post's text is highlightable and listed in the panel and the Annotations review", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const card = liveCards(page, "Bluesky post by Rowan Vale");
    await card.scrollIntoViewIfNeeded();
    await selectInCard(page, "Bluesky post by Rowan Vale", "the same ten-minute film");
    const toolbar = page.locator(".selection-toolbar");
    await toolbar.getByRole("button", { name: "Slot 1: Default" }).click();
    await expect(announcementRegion(page)).toContainText(/Highlight saved/i);
    const mark = card.locator("mark.highlight");
    await expect(mark).toHaveText("the same ten-minute film");

    await drawerTrigger(page).click();
    await expect(page.locator("dialog.annotations-drawer")).toContainText(
      "the same ten-minute film",
    );

    await page.goto(`${BASE}/#/annotations`);
    await expect(page.getByRole("heading", { level: 1, name: "Annotations" })).toBeVisible();
    await expect(page.getByText("the same ten-minute film").first()).toBeVisible();
  });

  test("the card's chrome is not reading text: a selection reaching into it refuses", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const name = "X post by Ada Okafor";
    await liveCards(page, name).scrollIntoViewIfNeeded();
    const slot = page
      .locator(".selection-toolbar")
      .getByRole("button", { name: "Slot 1: Default" });
    // Post text alone offers a highlight…
    await selectInCard(page, name, "Rewatched the open rabbit film");
    await expect(slot).toBeVisible();
    // …but one that starts in the author line does not.
    await selectInCard(page, name, "Ada Okafor", "Rewatched the open rabbit film");
    await expect(slot).toHaveCount(0);
    // Nor one that ends in the open-original link.
    await selectInCard(page, name, "right next to the film", "Open on X");
    await expect(slot).toHaveCount(0);
  });

  test("paginated: a post taller than a page splits between its paragraphs", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "paginated");
    const pages = await totalPages(page);
    const parts: {
      page: number;
      author: boolean;
      link: boolean;
      paragraphs: string[];
      inside: boolean;
    }[] = [];
    for (let p = 0; p < pages; p++) {
      await turnToPage(page, p);
      const onPage = await page
        .locator(`.page-fragment [data-embed-card][aria-label="${LONG_POST}"]`)
        .evaluateAll((cards) => {
          const viewport = document.querySelector(".page-viewport")!.getBoundingClientRect();
          return cards.map((card) => {
            const box = card.getBoundingClientRect();
            return {
              author: card.querySelector(".embed-card-author") !== null,
              link: card.querySelector(".embed-card-open a") !== null,
              paragraphs: [...card.querySelectorAll(".embed-card-text")].map(
                (p) => p.textContent ?? "",
              ),
              inside: box.top >= viewport.top - 1 && box.bottom <= viewport.bottom + 1,
            };
          });
        });
      for (const part of onPage) parts.push({ page: p, ...part });
    }
    expect(parts.length, "the long post spans two or more pages").toBeGreaterThanOrEqual(2);
    // Consecutive pages, each part inside its page.
    parts.forEach((part, i) => {
      expect(part.inside, `part ${i + 1} is clipped by its page`).toBe(true);
      if (i > 0) expect(part.page).toBe(parts[i - 1]!.page + 1);
    });
    // Header with the first part, link with the last, neither in between.
    expect(parts.map((p) => p.author)).toEqual(parts.map((_, i) => i === 0));
    expect(parts.map((p) => p.link)).toEqual(parts.map((_, i) => i === parts.length - 1));
    // Whole paragraphs, each exactly once, in order.
    expect(parts.flatMap((p) => p.paragraphs)).toEqual(LONG_POST_PARAGRAPHS);
  });

  test("paginated: post text on a continued part highlights at the right words", async ({
    page,
  }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "paginated");
    const pages = await totalPages(page);
    // The page holding the long post's second part.
    let continued = -1;
    let seenFirst = false;
    for (let p = 0; p < pages && continued === -1; p++) {
      await turnToPage(page, p);
      const here = await page
        .locator(`.page-fragment [data-embed-card][aria-label="${LONG_POST}"]`)
        .count();
      if (here > 0 && seenFirst) continued = p;
      if (here > 0) seenFirst = true;
    }
    expect(continued, "a continued part exists").toBeGreaterThan(-1);
    const firstParagraph = await page
      .locator(`.page-fragment [data-embed-card][aria-label="${LONG_POST}"] .embed-card-text`)
      .first()
      .textContent();
    const phrase = firstParagraph!.split(" ").slice(1, 5).join(" ");
    await selectInCard(page, LONG_POST, phrase);
    await page
      .locator(".selection-toolbar")
      .getByRole("button", { name: "Slot 1: Default" })
      .click();
    await expect(announcementRegion(page)).toContainText(/Highlight saved/i);
    await expect(page.locator(".page-fragment mark.highlight")).toHaveText(phrase);
    // The same words in scrolling mode: the stored position is canonical.
    await ensureMode(page, "scrolling");
    await expect(liveCards(page, LONG_POST).locator("mark.highlight")).toHaveText(phrase);
  });

  test("read-aloud reads a post's text where it occurs, and nothing else of the card", async ({
    page,
  }) => {
    await installFakeSpeech(page, "word");
    await page.goto(`${BASE}/`);
    await expect(page.getByRole("heading", { name: "Saved articles" })).toBeVisible({
      timeout: 10_000,
    });
    await clearAllRows(page);
    await page.goto(`${BASE}/#/article/${FIXTURE}`);
    const bar = page.locator(".readaloud-bar");
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Read aloud" }).click();
    await expect(bar.getByText(FOLLOW_LABELS.word)).toBeVisible({ timeout: 10_000 });

    // Drain utterances from the top until the paragraph after the card.
    const spoken: string[] = [];
    for (let i = 0; i < 80; i++) {
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { __speechLiveText: () => string | null }).__speechLiveText(),
          ),
        )
        .not.toBeNull();
      const text = await page.evaluate(() =>
        (window as unknown as { __speechAdvance: () => string | null }).__speechAdvance(),
      );
      spoken.push(text ?? "");
      if (text?.includes("Teachers mention it too")) break;
    }
    const all = spoken.join(" ");
    expect(all).toContain("A viewer who watched it again");
    expect(all).toContain("Rewatched the open rabbit film with my niece tonight.");
    expect(all).toContain("The source files are still up, right next to the film");
    expect(all).toContain("Teachers mention it too");
    for (const chrome of ["X post", "Ada Okafor", "@adaokafor", "Open on X", "new tab"]) {
      expect(all, `read-aloud spoke card chrome "${chrome}"`).not.toContain(chrome);
    }
  });
});
