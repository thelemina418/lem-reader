// tests/e2e/embed-cards.spec.ts
// Spec #81 / issue #83 — embed cards in the reader, both reading modes, over
// the embed-case canonical fixture (one not-captured card per provider).
// Layout truth (whole-on-one-page, focus ring, no remote request) lives here;
// structure and names are pinned by the BlockView component tests.
import { test, expect, type Page } from "@playwright/test";
import {
  modeToggle,
  openArticle,
  pressTab,
  switchMode,
  totalPages,
  turnToPage,
  wipeDatabase,
} from "./annotations/_fixtures";

const FIXTURE = "embed-case";
/** The not-captured cards (#83), each showing its notice. */
const NOT_CAPTURED = [
  "YouTube video",
  "Vimeo video",
  "Embedded content from archive.org",
  "TikTok video",
  "Embedded content from Spotify",
  "Mastodon post",
  "Instagram post",
];
/** The long post (#84) that splits across pages; post-cards.spec.ts owns it. */
const LONG_POST = "X post by Studio Archive";
/** Every card's group name, in reading order (#84 adds the post cards). */
const LABELS = [
  "YouTube video",
  "Vimeo video",
  "Embedded content from archive.org",
  "TikTok video",
  "Embedded content from Spotify",
  "X post by Ada Okafor",
  "Bluesky post by Rowan Vale",
  "Mastodon post",
  "Instagram post by Harbour Light",
  "Instagram post",
  "TikTok video by @chasecuts",
  LONG_POST,
];

// Every non-localhost http(s) request (the imagery offline-reopen guard).
const EXTERNAL = /^https?:\/\/(?!localhost|127\.0\.0\.1)/i;

function collectExternal(page: Page): () => string[] {
  const seen: string[] = [];
  page.on("request", (req) => {
    if (EXTERNAL.test(req.url())) seen.push(req.url());
  });
  return () => seen;
}

/** The cards on the live page (never the hidden measurement clone, which
 * is mounted inside the paginated surface). */
function pageCards(page: Page) {
  return page.locator(".page-fragment [data-embed-card]");
}

async function ensureMode(page: Page, mode: "paginated" | "scrolling"): Promise<void> {
  const pressed = await modeToggle(page).getAttribute("aria-pressed");
  if (pressed !== String(mode === "paginated")) await switchMode(page);
}

test.describe("embed cards (spec #81, issue #83)", () => {
  test.beforeEach(async ({ page }) => {
    await wipeDatabase(page);
  });

  test("scrolling mode: every card is a labelled group with a notice and a safe new-tab link", async ({
    page,
  }) => {
    const external = collectExternal(page);
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const surface = page.locator(".article-body:not(.article-body-measurement)");
    for (const label of LABELS) {
      const card = surface.getByRole("group", { name: label, exact: true });
      await expect(card).toBeVisible();
      if (NOT_CAPTURED.includes(label)) {
        await expect(card).toContainText(`${label} — not captured. Open the original.`);
      } else {
        await expect(card).not.toContainText("not captured");
      }
      const link = card.getByRole("link", { name: /opens in a new tab\)$/ });
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", /noopener/);
      await expect(link).toHaveAttribute("rel", /noreferrer/);
      await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
    }
    await expect(
      surface.getByRole("link", { name: "Watch on YouTube (opens in a new tab)" }),
    ).toHaveAttribute("href", "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=130s");
    // The legacy unsupported-case iframe block is untouched (separate fixture,
    // covered by open-every-fixture); here: no frame, player or remote media.
    await expect(surface.locator("iframe, video, audio, object, embed")).toHaveCount(0);
    expect(external()).toEqual([]);
  });

  test("the open link is reachable by keyboard with a visible focus ring", async ({ page }) => {
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const link = page
      .locator(".article-body:not(.article-body-measurement)")
      .getByRole("link", { name: "Watch on YouTube (opens in a new tab)" });
    // Tab until the card's link holds focus (bounded walk).
    for (let i = 0; i < 60; i++) {
      await pressTab(page);
      if (await link.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
  });

  test("paginated mode keeps every card that fits whole on one page, and loads nothing remote", async ({
    page,
  }) => {
    const external = collectExternal(page);
    await openArticle(page, FIXTURE);
    await ensureMode(page, "paginated");
    const pages = await totalPages(page);
    expect(pages).toBeGreaterThan(0);
    const seen: string[] = [];
    for (let p = 0; p < pages; p++) {
      await turnToPage(page, p);
      const onPage = await pageCards(page).evaluateAll((cards) => {
        const viewport = document.querySelector(".page-viewport")?.getBoundingClientRect();
        return cards.map((card) => {
          const box = card.getBoundingClientRect();
          return {
            label: card.getAttribute("aria-label") ?? "",
            inside:
              viewport !== undefined &&
              box.top >= viewport.top - 1 &&
              box.bottom <= viewport.bottom + 1,
          };
        });
      });
      for (const { label, inside } of onPage) {
        expect(inside, `${label} on page ${p + 1} is clipped by the page`).toBe(true);
        if (label !== LONG_POST) seen.push(label);
      }
    }
    // Each card that fits appears on exactly one page — never split across
    // two. (The long post, taller than a page, splits: post-cards.spec.ts.)
    expect(seen).toEqual(LABELS.filter((l) => l !== LONG_POST));
    expect(external()).toEqual([]);
  });

  test("forced colours: every card keeps a visible edge", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const edges = await page
      .locator(".article-body:not(.article-body-measurement) [data-embed-card]")
      .evaluateAll((cards) =>
        cards.map((card) => {
          const s = getComputedStyle(card);
          return {
            style: s.borderTopStyle,
            width: parseFloat(s.borderTopWidth),
            color: s.borderTopColor,
          };
        }),
      );
    expect(edges).toHaveLength(LABELS.length);
    for (const edge of edges) {
      expect(edge.style).not.toBe("none");
      expect(edge.width).toBeGreaterThanOrEqual(1);
      expect(edge.color).not.toBe("rgba(0, 0, 0, 0)");
    }
  });

  test("reduced motion: cards and their links declare no transition or animation", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const motion = await page
      .locator(
        ".article-body:not(.article-body-measurement) [data-embed-card], .article-body:not(.article-body-measurement) [data-embed-card] *",
      )
      .evaluateAll((els) =>
        els.flatMap((el) => {
          const s = getComputedStyle(el);
          const moving =
            s.transitionDuration.split(",").some((d) => parseFloat(d) > 0) ||
            (s.animationName !== "none" && s.animationName !== "");
          return moving ? [el.outerHTML.slice(0, 80)] : [];
        }),
      );
    expect(motion).toEqual([]);
  });

  test("320px: cards reflow with no horizontal scroll", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openArticle(page, FIXTURE);
    await ensureMode(page, "scrolling");
    const card = page
      .locator(".article-body:not(.article-body-measurement)")
      .getByRole("group", { name: "Embedded content from archive.org" });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cards: [
        ...document.querySelectorAll(
          ".article-body:not(.article-body-measurement) [data-embed-card]",
        ),
      ].map((c) => c.scrollWidth - c.clientWidth),
    }));
    expect(overflow.doc).toBeLessThanOrEqual(0);
    for (const o of overflow.cards) expect(o).toBeLessThanOrEqual(0);
  });
});
