// tests/e2e/printed-pages.spec.ts
// Issue #234 (ADR 0027) — Printed pages in real browsers: a PDF added to
// open in printed pages draws its own pages (canvas pixels under a text
// layer of plain spans), turns pages, switches to the text and back keeping
// the article's last view, and makes highlights from an exact selection on
// the printed page that show in the text too. jsdom owns none of this
// (tests/component/printed-pages-view.test.tsx covers the rules).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { BASE, wipeDatabase } from "./annotations/_fixtures";
import { waitForLocationSaved } from "./location-readiness";
import {
  awaitAutoOpened,
  openAddDialog,
  pickSource,
  skipContentsReview,
} from "./library/add-dialog";

const SINGLE_COLUMN_PDF = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "fixtures",
    "pdf",
    "synthetic-single-column.pdf",
  ),
);

const printed = (page: Page) => page.getByRole("region", { name: "Printed pages" });
const toggle = (page: Page) => page.getByRole("button", { name: "Printed pages", exact: true });

async function addInPrintedPages(page: Page): Promise<void> {
  await page.goto(`${BASE}/#/`);
  await openAddDialog(page);
  await pickSource(page, "file");
  await page.locator("input#ingest-file").setInputFiles({
    name: "calm-report.pdf",
    mimeType: "application/pdf",
    buffer: SINGLE_COLUMN_PDF,
  });
  const openIn = page.getByRole("group", { name: "Open in" });
  await expect(openIn.getByRole("radio", { name: "Text" })).toBeChecked();
  await openIn.getByRole("radio", { name: "Printed pages" }).check();
  await expect(openIn).toHaveAccessibleDescription(
    "Keepbook keeps this PDF to show its pages. The text is always there too.",
  );
  await page.getByRole("button", { name: /add file/i }).click();
  await skipContentsReview(page);
  await awaitAutoOpened(page, /#\/article\/pdf-/);
}

/** How many of the canvas's pixels are not paper-white. */
async function inkedPixels(page: Page): Promise<number> {
  return page.locator(".printed-pages-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext("2d")!;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let inked = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! < 200 || data[i + 1]! < 200 || data[i + 2]! < 200) inked += 1;
    }
    return inked;
  });
}

/** The stored article's remembered view (the write is best effort and
 * asynchronous: a reload must wait for it to land). */
async function storedLastView(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const open = indexedDB.open("lem-reader");
        open.onsuccess = () => {
          const db = open.result;
          const id = location.hash.replace(/^#\/article\//, "").split(/[?#]/)[0]!;
          const get = db.transaction("articles").objectStore("articles").get(id);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { lastView?: string } | undefined)?.lastView ?? null);
          };
          get.onerror = () => resolve(null);
        };
        open.onerror = () => resolve(null);
      }),
  );
}

test.beforeEach(async ({ page, browserName }) => {
  test.skip(
    browserName === "webkit",
    "WebKit engine boundary: Playwright's WebKit cannot put Blob values into IndexedDB (tests/e2e/imagery/_helpers.ts), and turning printed pages on keeps the PDF as one; chromium/firefox carry the proof, as for the book cover upload",
  );
  await wipeDatabase(page);
});

test("a PDF added in printed pages opens on its drawn pages, and the text is one press away", async ({
  page,
}) => {
  await addInPrintedPages(page);
  await expect(printed(page)).toBeVisible({ timeout: 15_000 });
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".printed-pages-count").getByText("Page 1 of 3")).toBeVisible();
  // Pixels, drawn: the page is not blank paper.
  await expect.poll(() => inkedPixels(page), { timeout: 10_000 }).toBeGreaterThan(500);
  // The text layer: the page's words as plain spans over the drawing, with
  // no links, forms or pdf.js layers.
  const words = printed(page).locator(".printed-pages-text span", {
    hasText: "A Study of Calm Reading",
  });
  await expect(words).toHaveCount(1);
  await expect(printed(page).locator("a, form, input, .annotationLayer")).toHaveCount(0);
  // The words sit over the printed words: the span is stretched to them.
  const box = (await words.boundingBox())!;
  expect(box.width).toBeGreaterThan(50);

  // Turning pages: chevrons and keys.
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.locator(".printed-pages-count").getByText("Page 2 of 3")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".printed-pages-count").getByText("Page 1 of 3")).toBeVisible();

  // Back to the text: the reading surface returns, the toggle keeps focus.
  await toggle(page).click();
  await expect(printed(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => storedLastView(page)).toBeNull();

  // Each article remembers its last view: it now opens in the text...
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
  await expect(printed(page)).toHaveCount(0);
  // ...and, back in printed pages, opens in them.
  await toggle(page).click();
  await expect(printed(page)).toBeVisible();
  await expect.poll(() => storedLastView(page)).toBe("printed-pages");
  // The page turned to is the reader's place: it reopens there.
  const turnedAt = new Date().toISOString();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.locator(".printed-pages-count").getByText("Page 2 of 3")).toBeVisible();
  const articleId = new URL(page.url()).hash.replace(/^#\/article\//, "").split(/[?#]/)[0]!;
  await waitForLocationSaved(page, articleId, turnedAt);
  await page.reload();
  await expect(printed(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".printed-pages-count").getByText("Page 2 of 3")).toBeVisible();
});

test("a selection on the printed page becomes a highlight in the text, or is refused", async ({
  page,
}) => {
  await addInPrintedPages(page);
  await expect(printed(page)).toBeVisible({ timeout: 15_000 });
  const select = async (words: string) =>
    page.evaluate((words) => {
      const span = Array.from(
        document.querySelectorAll<HTMLElement>(".printed-pages-text span"),
      ).find((s) => s.textContent?.includes(words));
      if (!span) throw new Error(`no span holds ${words}`);
      const node = span.firstChild!;
      const at = node.textContent!.indexOf(words);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + words.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }, words);

  await expect(printed(page).locator(".printed-pages-text span").first()).toBeVisible();
  await select("steady attention");
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect(printed(page).locator("mark.printed-pages-mark")).toHaveText("steady attention");

  // Words that occur more than once on the page are refused, never placed.
  await select("the");
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect(
    page.getByText(
      "This passage can't be highlighted on the printed page. Highlight it in the text.",
    ),
  ).toBeVisible();

  // The highlight belongs to the text: it shows there too.
  await toggle(page).click();
  await expect(
    page.locator("mark.highlight", { hasText: "steady attention" }).first(),
  ).toBeVisible();
});
