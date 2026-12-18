// tests/e2e/library/book-cover-upload.spec.ts
// A reader-chosen cover (CONTEXT.md "Cover"). From a book's Reading
// details the reader chooses a picture, crops it to the 2:3 cover shape
// with the keyboard (the Zoom / Left to right sliders), and saves: the
// book page shows the crop, drawn from the same window the frame showed.
// "Use the book's own cover" then takes it away again. The picture is a
// generated two-colour image (left half red, right half blue), so the
// stored cover's colour proves which part of the picture was kept.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import { BASE } from "../_base";
import { prepareFreshPage, readRow, seedRows } from "../portability/_portability";
import { readingDetailsDialog } from "../readingDetails";

const HASH0 = `sha256:${"0".repeat(64)}`;
const BOOK_ID = "epub-coverupload1";
const TITLE = "Tidewater Almanac";

const CHAPTER = ArticleSchema.parse({
  id: `${BOOK_ID}-c00`,
  revision: 1,
  lang: "en",
  provenance: {
    title: "Chapter 1. Spring Tides",
    retrievedAt: "2026-08-20T00:00:00.000Z",
    originalHtmlHash: HASH0,
  },
  blocks: [{ kind: "paragraph", content: [{ text: "The tide came in twice a day.", marks: [] }] }],
  ingestionMeta: {
    source: "epub-chapter",
    origin: "upload",
    originalHtmlHash: HASH0,
    extractionConfidence: "high",
    extractionWarnings: [],
    bookId: BOOK_ID,
    chapterIndex: 0,
  },
});

const BOOK = BookSchema.parse({
  id: BOOK_ID,
  title: TITLE,
  authors: ["Nell Harbour"],
  language: "en",
  chapterArticleIds: [CHAPTER.id],
  skippedChapterCount: 0,
  source: "epub-upload",
  originalFileHash: `sha256:${"4".repeat(64)}`,
  tags: [],
  addedAt: "2026-08-23T00:00:00.000Z",
});

test.beforeEach(async ({ page, browserName }) => {
  test.skip(
    browserName === "webkit",
    "WebKit engine boundary: Playwright's WebKit cannot put Blob values into IndexedDB (tests/e2e/imagery/_helpers.ts), and saving a cover stores one; chromium/firefox carry the proof, as for the shelf's cover cells",
  );
  await prepareFreshPage(page);
  await seedRows(page, {
    books: [BOOK] as unknown as Record<string, unknown>[],
    articles: [{ ...CHAPTER, bookId: BOOK_ID }] as unknown as Record<string, unknown>[],
  });
});

/** A 600×300 PNG, left half red and right half blue, drawn in the page. */
async function twoColourPng(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 300;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(300, 0, 300, 300);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  return Buffer.from(base64, "base64");
}

/** The book page's cover image: its size and the colour at its centre. */
async function coverSample(page: Page) {
  const img = page.locator(".book-cover-box img");
  await expect(img).toBeVisible();
  return img.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    const canvas = document.createElement("canvas");
    canvas.width = el.naturalWidth;
    canvas.height = el.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(el, 0, 0);
    const [r, g, b] = ctx.getImageData(
      Math.floor(el.naturalWidth / 2),
      Math.floor(el.naturalHeight / 2),
      1,
      1,
    ).data;
    return { width: el.naturalWidth, height: el.naturalHeight, r, g, b };
  });
}

async function openDetails(page: Page) {
  const opener = page.locator(".book-page-actions").getByRole("button", {
    name: "Reading details",
  });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = readingDetailsDialog(page);
  await expect(dialog).toBeVisible();
  return { opener, dialog };
}

test("choose a picture, crop it by keyboard, save it as the cover, then go back to the book's own", async ({
  page,
}) => {
  await page.goto(`${BASE}/#/book/${BOOK_ID}`);
  await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".book-cover-box")).toHaveAttribute("data-cover", "typeset");
  const png = await twoColourPng(page);

  {
    const { opener, dialog } = await openDetails(page);
    await dialog
      .getByLabel("Choose a picture")
      .setInputFiles({ name: "almanac.png", mimeType: "image/png", buffer: png });
    const zoom = dialog.getByLabel("Zoom");
    await expect(zoom).toBeVisible();
    // A wide picture: it can move left and right, not up and down.
    await expect(dialog.getByLabel("Top to bottom")).toBeDisabled();
    // Zoom in a little, then move the window to the picture's left edge.
    await zoom.focus();
    await page.keyboard.press("ArrowRight");
    await expect(zoom).not.toHaveValue("1");
    const across = dialog.getByLabel("Left to right");
    await across.focus();
    await page.keyboard.press("Home");
    await expect(across).toHaveValue("0");
    // The frame shows the picture (the red left side), not an empty canvas.
    await expect
      .poll(() =>
        dialog.locator(".cover-crop-frame canvas").evaluate((c: HTMLCanvasElement) => {
          const [r, , b, a] = c
            .getContext("2d")!
            .getImageData(c.width / 2, c.height / 2, 1, 1).data;
          return a! > 0 && r! > 200 && b! < 60;
        }),
      )
      .toBe(true);
    // The crop editor is axe-clean, and fits a 320px-wide dialog.
    const results = await new AxeBuilder({ page })
      .include("dialog.edit-metadata")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    const serious = results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
    await page.setViewportSize({ width: 320, height: 640 });
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      "no sideways scroll inside the dialog at 320px",
    ).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }

  // The cover is the crop: the 2:3 shape, from the picture's red left side.
  await expect(page.locator(".book-cover-box")).toHaveAttribute("data-cover", "image");
  const sample = await coverSample(page);
  expect(sample.height / sample.width).toBeCloseTo(1.5, 1);
  expect(sample.height).toBeLessThanOrEqual(300);
  expect(sample.r).toBeGreaterThan(200);
  expect(sample.b).toBeLessThan(60);

  const stored = await readRow(page, "books", BOOK_ID);
  expect(stored?.readerCoverAssetId).toMatch(/^img-[a-z0-9]{12}$/);
  expect(stored?.coverAssetId).toBeUndefined();
  expect(stored?.title).toBe(TITLE);

  // Back to the book's own: this book has none, so the typeset cover.
  {
    const { dialog } = await openDetails(page);
    await dialog.getByRole("button", { name: "Use the book's own cover" }).click();
    await expect(dialog.getByText("its title and author show after you save")).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.locator(".book-cover-box")).toHaveAttribute("data-cover", "typeset");
  await expect
    .poll(async () => (await readRow(page, "books", BOOK_ID))?.readerCoverAssetId)
    .toBeUndefined();
});
