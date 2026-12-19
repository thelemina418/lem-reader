// tests/e2e/legacy-domain-notice.spec.ts
// Issue #46 — the Legacy-domain notice on Library. The local host is never
// Legacy by the hostname rule (unit-tested in tests/unit/channel), so the
// Legacy cases force it through the DEV-only `__lemLegacyDomainOverride`
// seam (src/channel/channel.ts onLegacyDomain()). The content rule
// (anything the reader made) is unit-tested in tests/unit/library.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ArticleSchema } from "../../src/content/schema";
import { STARTER_ARTICLE_ID } from "../../src/persistence/starterArticleStore";
import { openArticle, pressTab, seedHighlightRecord, wipeDatabase } from "./annotations/_fixtures";
import { focusWalkStart } from "./_keyboard";
import { seedStoreRows } from "./library/seedStoreRows";
import { BASE } from "./_base";
import { LIBRARY_HEADING } from "./_library";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const NOTICE_HEADING = "Lem Reader is now Keepbook, at a new address: reader.thelemina.dev";

const READER_ARTICLE = ArticleSchema.parse({
  id: "legacy-notice-own-article",
  revision: 1,
  lang: "en",
  provenance: {
    title: "A Reader's Own Article",
    retrievedAt: "2026-11-01T00:00:00.000Z",
    originalHtmlHash: `sha256:${"4".repeat(64)}`,
  },
  blocks: [
    {
      kind: "paragraph",
      content: [{ text: "Something the reader saved themselves.", marks: [] }],
    },
  ],
});

function notice(page: Page) {
  return page.getByRole("region", { name: NOTICE_HEADING });
}

async function forceLegacy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __lemLegacyDomainOverride: boolean }).__lemLegacyDomainOverride = true;
  });
  // The init script runs on the next document load (the forceNext lesson).
  await page.goto("about:blank");
}

/** Open Library once so the app creates its database, seed the reader's own
 * article, then reload so the snapshot reads it. */
async function seedReaderArticle(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  await seedStoreRows(page, "articles", [READER_ARTICLE]);
  await page.reload();
  await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
}

/** The library has settled (the starter row is listed). */
async function libraryReady(page: Page): Promise<void> {
  await expect(page.locator(".library-list")).toContainText("Getting started", {
    ignoreCase: true,
  });
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test("Production (local host): the notice never shows, even with the reader's own content", async ({
  page,
}) => {
  await seedReaderArticle(page);
  await libraryReady(page);
  await expect(page.locator(".legacy-notice")).toHaveCount(0);
});

test.describe("Legacy (forced through the test seam)", () => {
  test.beforeEach(async ({ page }) => {
    await forceLegacy(page);
  });

  test("absent when the library holds only the untouched starter article", async ({ page }) => {
    await page.goto(`${BASE}/`);
    await libraryReady(page);
    await expect(page.locator(".legacy-notice")).toHaveCount(0);
  });

  test("shows a static labelled region at the top of Library when the reader has content", async ({
    page,
  }) => {
    await seedReaderArticle(page);
    const region = notice(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText(
      "Your library stays here and won't move on its own. To bring it along, export it here, then import the file at the new address.",
    );
    // Static: not a live region, and no motion.
    await expect(region).not.toHaveAttribute("aria-live", /.*/);
    await expect(region).not.toHaveAttribute("role", /alert|status|log/);
    expect(await region.locator("[aria-live], [role=status], [role=alert]").count()).toBe(0);
    const motion = await region.evaluate((el) => {
      const s = getComputedStyle(el);
      return { animation: s.animationName, transition: s.transitionDuration };
    });
    expect(motion.animation).toBe("none");
    expect(motion.transition).toMatch(/^0s(, 0s)*$/);
    // Placement: after the page heading, before the library list.
    const order = await page.evaluate(() => {
      const n = document.querySelector(".legacy-notice")!;
      const h1 = document.querySelector("main h1")!;
      const list = document.querySelector(".library-list")!;
      return {
        afterH1: !!(h1.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING),
        beforeList: !!(n.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    expect(order).toEqual({ afterH1: true, beforeList: true });
    // The existing a11y bar holds with the notice shown.
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).include("main").analyze();
    const serious = results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  });

  test("shows when the only reader content is a highlight on the starter article", async ({
    page,
  }) => {
    await page.goto(`${BASE}/`);
    await libraryReady(page);
    await seedHighlightRecord(page, {
      id: "legacy-notice-highlight",
      articleId: STARTER_ARTICLE_ID,
      revision: 1,
      position: { start: 0, end: 5 },
      quote: { prefix: "", exact: "Getti", suffix: "ng" },
    });
    await page.reload();
    await expect(notice(page)).toBeVisible();
  });

  test("absent in Reader", async ({ page }) => {
    await seedReaderArticle(page);
    await expect(notice(page)).toBeVisible();
    await openArticle(page, READER_ARTICLE.id);
    await expect(page.locator(".legacy-notice")).toHaveCount(0);
  });

  test("keyboard: Export your library lands focus on Export library bundle in Settings", async ({
    page,
  }) => {
    await seedReaderArticle(page);
    let downloads = 0;
    page.on("download", () => downloads++);
    const exportButton = notice(page).getByRole("button", { name: "Export your library" });
    await exportButton.focus();
    await page.keyboard.press("Enter");
    const settings = page.locator("dialog.settings-panel");
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("button", { name: "Export library bundle" })).toBeFocused();
    // Nothing exported on its own: no download started, notice still there.
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await expect(exportButton).toBeFocused();
    await expect(notice(page)).toBeVisible();
    expect(downloads).toBe(0);
  });

  test("keyboard: Dismiss hides the notice, focuses the Library heading, and stays dismissed after reload", async ({
    page,
  }) => {
    await seedReaderArticle(page);
    const exportButton = notice(page).getByRole("button", { name: "Export your library" });
    await focusWalkStart(page, exportButton, "Export your library");
    // Engine-honest Tab: macOS WebKit's plain Tab skips buttons (Safari's
    // default); pressTab sends Alt+Tab there, the full keyboard walk.
    await pressTab(page);
    const dismiss = notice(page).getByRole("button", { name: "Dismiss" });
    await expect(dismiss).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".legacy-notice")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeFocused();
    await page.reload();
    await libraryReady(page);
    await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
    await expect(page.locator(".legacy-notice")).toHaveCount(0);
  });
});
