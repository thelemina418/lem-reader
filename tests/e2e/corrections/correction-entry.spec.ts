// tests/e2e/corrections/correction-entry.spec.ts
// The reader-menu consolidation — the ways into the Correction view:
//   - the header toggle is opt-in (Settings → Reading → Corrections), off
//     by default, and always shown while the view is up (the way out);
//   - the C shortcut works with or without the toggle, and the setting's
//     help line names it;
//   - a FLAGGED article carries its own quiet "Correct the layout" action;
//     an unflagged one carries none.

import { test, expect, type Page } from "@playwright/test";
import { expandSettingsGroup, openSettingsPanel, showCorrectionButton } from "../settings";
import { freshLibrary, openReader, para, view } from "./_corrections";

const FLAGGED = {
  id: "flagged-harbour",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/flagged-harbour",
    title: "Flagged Harbour",
    retrievedAt: "2026-12-02T00:00:00.000Z",
    originalHtmlHash: "hash-flagged-harbour",
  },
  blocks: [
    para("The ferry leaves at dawn, before the fog has lifted off the water."),
    { kind: "unsupported", originalKind: "embedded-video", plainDescription: "A harbour video." },
    para("By the time the sun is up, the far shore has come into view."),
  ],
  footnotes: [],
  ingestionMeta: {
    source: "url",
    sourceUrl: "https://example.com/flagged-harbour",
    fetchedAt: "2026-12-02T00:00:00.000Z",
    originalHtmlHash: "hash-flagged-harbour",
    extractionConfidence: "high",
    extractionWarnings: ["1 unsupported part omitted"],
  },
  addedAt: "2026-12-02T00:00:00.000Z",
};

const PLAIN = {
  id: "plain-harbour",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/plain-harbour",
    title: "Plain Harbour",
    retrievedAt: "2026-12-02T00:00:00.000Z",
    originalHtmlHash: "hash-plain-harbour",
  },
  blocks: [
    para("Gulls follow the ferry out past the breakwater."),
    para("They wheel back toward the town when the bell rings."),
  ],
  footnotes: [],
  addedAt: "2026-12-02T00:00:00.000Z",
};

test.beforeEach(async ({ page }) => freshLibrary(page, [FLAGGED, PLAIN]));

const toggle = (page: Page) =>
  page.locator(".reader-bar").getByRole("button", { name: "Correct article layout" });
const entryAction = (page: Page) => page.getByRole("button", { name: "Correct the layout" });

test.describe("Correction view entry (reader-menu consolidation)", () => {
  test("the header toggle is off by default; C still opens the view, which shows the toggle as its way out", async ({
    page,
  }) => {
    await openReader(page, PLAIN, "Gulls follow the ferry");
    await expect(toggle(page)).toHaveCount(0);
    await expect(entryAction(page)).toHaveCount(0); // unflagged: silence

    await page.keyboard.press("c");
    await expect(view(page)).toBeVisible();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");

    await toggle(page).click();
    await expect(view(page)).toBeHidden();
    await expect(toggle(page)).toHaveCount(0);
  });

  test("the setting shows the toggle, and its help names the C shortcut", async ({ page }) => {
    await openReader(page, PLAIN, "Gulls follow the ferry");
    const settings = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Reading");
    const box = settings.getByRole("checkbox", { name: "Show the correction button" });
    await expect(box).not.toBeChecked();
    await expect(settings.locator("#show-correction-button-help")).toContainText("Press C");
    await page.keyboard.press("Escape");

    await showCorrectionButton(page);
    const more = page.locator(".reader-bar .reader-bar-overflow-toggle");
    if (await more.isVisible()) await more.click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await toggle(page).click();
    await expect(view(page)).toBeVisible();
  });

  test("a flagged article offers 'Correct the layout', which opens the view", async ({ page }) => {
    await openReader(page, FLAGGED, "The ferry leaves at dawn");
    await expect(entryAction(page)).toBeVisible();
    await entryAction(page).click();
    await expect(view(page)).toBeVisible();
    await page.keyboard.press("c");
    await expect(view(page)).toBeHidden();
  });
});
