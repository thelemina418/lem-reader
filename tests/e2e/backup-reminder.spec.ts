// tests/e2e/backup-reminder.spec.ts
// Issue #156 — the back-up reminder for local-only readers, in a real
// browser. The when-to-show rules (growth, time, snooze, first-day quiet)
// are unit-tested in tests/unit/library/backup-reminder.test.ts; here the
// reminder record is seeded as a reader who first saw their library over a
// week ago and never exported, and the spec pins the surface: Library only,
// polite announcement, keyboard path, snooze across reload, and a real
// export resetting it.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ArticleSchema } from "../../src/content/schema";
import { openArticle, pressTab, wipeDatabase } from "./annotations/_fixtures";
import { focusWalkStart } from "./_keyboard";
import { seedStoreRows } from "./library/seedStoreRows";
import { BASE } from "./_base";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const REMINDER_KEY = "lem-backup-reminder";
const DAY = 24 * 60 * 60 * 1000;

const READER_ARTICLE = ArticleSchema.parse({
  id: "backup-reminder-own-article",
  revision: 1,
  lang: "en",
  provenance: {
    title: "A Reader's Saved Essay",
    retrievedAt: "2026-11-01T00:00:00.000Z",
    originalHtmlHash: `sha256:${"5".repeat(64)}`,
  },
  blocks: [
    {
      kind: "paragraph",
      content: [{ text: "Something worth keeping a copy of.", marks: [] }],
    },
  ],
});

function reminder(page: Page) {
  return page.getByRole("region", { name: "Back up your library" });
}

/** A reader with their own article who first saw it eight days ago and has
 * never exported: the reminder is due. */
async function seedDueLibrary(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { level: 1, name: "My library" })).toBeVisible();
  await seedStoreRows(page, "articles", [READER_ARTICLE]);
  await page.evaluate(
    ([key, firstSeenAt]) => localStorage.setItem(key, JSON.stringify({ firstSeenAt })),
    [REMINDER_KEY, Date.now() - 8 * DAY] as const,
  );
  await page.reload();
  await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
}

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test("a new reader's library shows no reminder on their first day", async ({ page }) => {
  await page.goto(`${BASE}/`);
  // The library on screen means its database exists, so the seed can land.
  await expect(page.getByRole("heading", { level: 1, name: "My library" })).toBeVisible();
  await seedStoreRows(page, "articles", [READER_ARTICLE]);
  await page.reload();
  await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
  await expect(page.locator(".backup-reminder [role=status]")).toBeEmpty();
});

test("a due reminder shows in Library inside a polite status region, with no motion", async ({
  page,
}) => {
  await seedDueLibrary(page);
  const region = reminder(page);
  await expect(region).toBeVisible();
  await expect(region).toContainText("Your library is kept only in this browser.");
  const live = page.locator(".backup-reminder > [role=status]");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await expect(live.getByRole("region", { name: "Back up your library" })).toBeVisible();
  const motion = await live.evaluate((el) => {
    const s = getComputedStyle(el);
    return { animation: s.animationName, transition: s.transitionDuration };
  });
  expect(motion.animation).toBe("none");
  expect(motion.transition).toMatch(/^0s(, 0s)*$/);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).include("main").analyze();
  const serious = results.violations.filter((v) =>
    ["serious", "critical"].includes(v.impact ?? ""),
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

test("never shows while reading", async ({ page }) => {
  await seedDueLibrary(page);
  await expect(reminder(page)).toBeVisible();
  await openArticle(page, READER_ARTICLE.id);
  await expect(page.locator(".backup-reminder")).toHaveCount(0);
});

test("keyboard: Export a backup opens the existing export; a finished export resets the reminder", async ({
  page,
}) => {
  await seedDueLibrary(page);
  const exportButton = reminder(page).getByRole("button", { name: "Export a backup" });
  await exportButton.focus();
  await page.keyboard.press("Enter");
  const settings = page.locator("dialog.settings-panel");
  await expect(settings).toBeVisible();
  const bundleButton = settings.getByRole("button", { name: "Export library bundle" });
  await expect(bundleButton).toBeFocused();
  const download = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  await download;
  await expect(settings).toContainText("Exported 1 article");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.reload();
  await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
  await expect(page.locator(".backup-reminder [role=status]")).toBeEmpty();
});

test("keyboard: Not now hides the reminder, focuses the Library heading, and stays snoozed after reload", async ({
  page,
}) => {
  await seedDueLibrary(page);
  const exportButton = reminder(page).getByRole("button", { name: "Export a backup" });
  await focusWalkStart(page, exportButton, "Export a backup");
  await pressTab(page);
  const notNow = reminder(page).getByRole("button", { name: "Not now" });
  await expect(notNow).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reminder(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "My library" })).toBeFocused();
  await page.reload();
  await expect(page.locator(".library-list")).toContainText(READER_ARTICLE.provenance.title);
  await expect(page.locator(".backup-reminder [role=status]")).toBeEmpty();
});
