// tests/e2e/corrections/hide-notice.spec.ts
// Issue #124 — hide an unsupported-content notice from reading, without the
// Correction view. "Hide" beside the notice's summary — no need to expand
// it — makes that block a hidden block (an ordinary hide correction): gone
// from reading in both modes, dimmed in the Correction view, listed among
// the corrections. No inline Undo: the announcement points to the
// Correction view, where it comes back. The header's partial-content note
// keeps listing the part. Prose never offers the control.
import { test, expect, type Page } from "@playwright/test";
import { modeToggle, switchMode } from "../annotations/_fixtures";
import {
  frameFor,
  freshLibrary,
  openReader as openArticle,
  para,
  readingText,
  status,
  view,
} from "./_corrections";

const VIDEO = "An embedded video of the harbour at dawn.";
const MAP = "An interactive map of the coast.";
const WARNING = "2 unsupported parts omitted";
const ARTICLE = {
  id: "harbour-notices",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/harbour-notices",
    title: "Notices at the Harbour",
    retrievedAt: "2026-12-02T00:00:00.000Z",
    originalHtmlHash: "hash-harbour-notices",
  },
  blocks: [
    para("The ferry leaves at dawn, before the fog has lifted off the water."),
    { kind: "unsupported", originalKind: "embedded-video", plainDescription: VIDEO },
    para("Gulls follow it out past the breakwater and wheel back toward the town."),
    { kind: "unsupported", originalKind: "embedded-map", plainDescription: MAP },
    para("By the time the sun is up, the far shore has come into view."),
  ],
  footnotes: [],
  ingestionMeta: {
    source: "url",
    sourceUrl: "https://example.com/harbour-notices",
    fetchedAt: "2026-12-02T00:00:00.000Z",
    originalHtmlHash: "hash-harbour-notices",
    extractionConfidence: "high",
    extractionWarnings: [WARNING],
  },
  addedAt: "2026-12-02T00:00:00.000Z",
};

test.beforeEach(async ({ page }) => freshLibrary(page, [ARTICLE]));

const openReader = (page: Page) => openArticle(page, ARTICLE, "ferry leaves at dawn");

/** The notice holding `description` on the page the reader sees (never
 * the hidden measurement copy, never the Correction view). */
const notice = (page: Page, description: string) =>
  page
    .locator(".page-fragment, .article-body")
    .locator("[data-unsupported-notice]:visible")
    .filter({ hasText: description });

/** Press the collapsed notice's Hide with the keyboard — never expanding it. */
async function hideNotice(page: Page, description: string): Promise<void> {
  const card = notice(page, description);
  await expect(card.locator("details")).not.toHaveAttribute("open", /.*/);
  const button = card.getByRole("button", { name: "Hide this notice" });
  await expect(button).toHaveText("Hide");
  await button.focus();
  await page.keyboard.press("Enter");
}

const HIDDEN = /^Notice hidden\. You can bring it back from the Correction view\.$/;

test.describe("Hide an unsupported notice from reading (#124)", () => {
  test("paged: hidden without expanding it, still listed in the header, no Undo card, focus on what follows", async ({
    page,
  }) => {
    await openReader(page);
    await expect(modeToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(notice(page, VIDEO)).toHaveCount(1);
    // Prose offers no hide control: every Hide on the page belongs to a notice.
    const hides = readingText(page).getByRole("button", { name: /hide/i });
    await expect(hides).toHaveCount(2);
    for (const button of await hides.all()) {
      expect(await button.evaluate((el) => el.closest("[data-unsupported-notice]") !== null)).toBe(
        true,
      );
    }

    await hideNotice(page, VIDEO);
    await expect(status(page, HIDDEN)).toHaveCount(1);
    await expect(notice(page, VIDEO)).toHaveCount(0);
    await expect(readingText(page)).toContainText("Gulls follow it out");
    // The header's partial-content note still discloses it.
    await expect(page.locator(".partial-content-note")).toContainText(WARNING);
    // No Undo card: undo lives in the Correction view.
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
    // Focus never falls to the page: it lands on the passage that followed.
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent ?? ""))
      .toContain("Gulls follow it out");
  });

  test("paged: the reader stays on the same page and passage across a hide", async ({ page }) => {
    const long = {
      ...ARTICLE,
      id: "harbour-notices-long",
      provenance: { ...ARTICLE.provenance, title: "A Long Day at the Harbour" },
      blocks: [
        ...Array.from({ length: 38 }, (_, i) =>
          para(`Paragraph ${i + 1}: the tide turns and the boats swing slowly on their moorings.`),
        ),
        { kind: "unsupported", originalKind: "embedded-video", plainDescription: VIDEO },
        ...Array.from({ length: 40 }, (_, i) =>
          para(`Paragraph ${i + 39}: the tide turns and the boats swing slowly on their moorings.`),
        ),
      ],
    };
    await freshLibrary(page, [long]);
    await openArticle(page, long, "Paragraph 1:");
    const next = page.getByRole("button", { name: "Next page" });
    for (let i = 0; i < 40 && (await notice(page, VIDEO).count()) === 0; i++) await next.click();
    await expect(notice(page, VIDEO)).toHaveCount(1);
    const pageRegion = page.getByRole("region", { name: /^Page \d+$/ });
    const where = await pageRegion.getAttribute("aria-label");
    const firstLine = (await pageRegion.locator("p").first().textContent())!.slice(0, 14);
    // The case under test is a notice in the middle of its page. A notice
    // that opens its page is a different case: hiding it lets the passage
    // after it pull back onto the previous page.
    expect(firstLine).toMatch(/^Paragraph \d+:/);
    await expect(pageRegion.getByText("Paragraph 38:"), "the notice is mid-page").toBeVisible();

    await hideNotice(page, VIDEO);
    await expect(status(page, HIDDEN)).toHaveCount(1);
    await expect(notice(page, VIDEO)).toHaveCount(0);
    await expect(pageRegion).toHaveAttribute("aria-label", where!);
    await expect(pageRegion.locator("p").first()).toContainText(firstLine);
  });

  test("scrolling: hidden from reading, dimmed in the Correction view, in the corrections list; one at a time", async ({
    page,
  }) => {
    await openReader(page);
    await switchMode(page);
    await expect(modeToggle(page)).toHaveAttribute("aria-pressed", "false");

    await hideNotice(page, VIDEO);
    await expect(status(page, HIDDEN)).toHaveCount(1);
    await expect(notice(page, VIDEO)).toHaveCount(0);
    await expect(notice(page, MAP)).toHaveCount(1);

    // Survives a reload (an ordinary correction record).
    await page.reload();
    await expect(readingText(page)).toContainText("ferry leaves at dawn");
    await expect(notice(page, VIDEO)).toHaveCount(0);

    await page.keyboard.press("c");
    await expect(view(page)).toBeVisible();
    await expect(frameFor(page, VIDEO)).toHaveAttribute("data-hidden", "true");
    await page.getByRole("button", { name: /Corrections \(1\)/ }).click();
    await expect(page.locator(".corrections-list-panel li")).toHaveCount(1);
    await expect(page.locator(".corrections-list-panel li").first()).toContainText(
      "Hid the unsupported block",
    );
    // The Correction view shows no in-notice hide button (X hides there).
    await expect(page.getByRole("button", { name: "Hide this notice" })).toHaveCount(0);
    await page.keyboard.press("c");
    await expect(view(page)).toBeHidden();

    // The other notice hides on its own.
    await hideNotice(page, MAP);
    await expect(notice(page, MAP)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  });
});
