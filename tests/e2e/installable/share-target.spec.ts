// tests/e2e/installable/share-target.spec.ts
// Issue #160 — the Web Share Target route, driven directly. The manifest's
// GET share target lands on the app root with share-* query parameters; the
// app opens the ordinary Add dialog with the shared link filled in and focus
// on Add, so the share goes through the same ingest guards and refusal copy
// as a pasted link. A share with no usable link lands on a calm library
// notice. /api/ingest is mocked with a schema-valid article.
import { test, expect, type Page } from "@playwright/test";
import { BASE, wipeDatabase } from "../annotations/_fixtures";
import { awaitAutoOpened } from "../library/add-dialog";

async function mockIngest(page: Page, requested: string[]): Promise<void> {
  await page.route("**/api/ingest", async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    if (body.url) requested.push(body.url);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        confidence: { state: "confident" },
        article: {
          id: "shared-article",
          revision: 1,
          lang: "en",
          provenance: {
            sourceUrl: "https://example.com/shared",
            title: "A Shared Article",
            retrievedAt: "2026-12-05T00:00:00.000Z",
            originalHtmlHash: "sha256:" + "0".repeat(64),
          },
          blocks: [{ kind: "paragraph", content: [{ text: "Body text.", marks: [] }] }],
          footnotes: [],
        },
      }),
    });
  });
}

const share = (params: Record<string, string>) =>
  `${BASE}/?${new URLSearchParams(params).toString()}`;

test.beforeEach(async ({ page }) => {
  await wipeDatabase(page);
});

test.describe("Web Share Target (#160)", () => {
  test("a shared link opens Add with the link filled in, then adds it", async ({ page }) => {
    const requested: string[] = [];
    await mockIngest(page, requested);
    await page.goto(
      share({ "share-title": "A Shared Article", "share-text": "https://example.com/shared" }),
    );

    const dialog = page.locator("dialog.add-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("textbox", { name: /add by url/i })).toHaveValue(
      "https://example.com/shared",
    );
    const add = page.getByRole("button", { name: /^add$/i });
    await expect(add).toBeFocused();
    // The share parameters leave the address bar, so a reload does not
    // share again.
    expect(new URL(page.url()).search).toBe("");

    await page.keyboard.press("Enter");
    await awaitAutoOpened(page, /#\/article\/shared-article$/);
    await expect(page.getByRole("heading", { level: 1, name: "A Shared Article" })).toBeVisible({
      timeout: 10_000,
    });
    expect(requested).toEqual(["https://example.com/shared"]);
  });

  test("a share with no usable link lands on a calm notice", async ({ page }) => {
    const requested: string[] = [];
    await mockIngest(page, requested);
    await page.goto(share({ "share-text": "just some words" }));

    await expect(page.getByRole("heading", { level: 1, name: "Saved articles" })).toBeVisible();
    await expect(page.locator(".library-add-notice")).toContainText(
      "The shared item had no web address.",
    );
    await expect(page.locator("dialog.add-dialog")).not.toBeVisible();
    expect(new URL(page.url()).search).toBe("");
    expect(requested).toEqual([]);
  });
});
