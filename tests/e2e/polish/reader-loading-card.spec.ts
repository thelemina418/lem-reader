// tests/e2e/polish/reader-loading-card.spec.ts
// Issue #205 — the reader's loading card. A book chapter names itself
// ("Opening Chapter 2: The Bell Founders"); a plain article keeps "Opening
// article…" exactly. The open is announced once, politely ("Opening Chapter
// 2"), never repeated as the loading screen hands over to the page. The
// leaves turn in the theme's ink; under reduced motion they stay still and
// only a gentle fade remains. (The delay and minimum-display timing are
// unit-tested: tests/unit/reader/loadingCard.test.tsx.)
//
// The article read is held at IndexedDB (the book-continuation discipline)
// so the card is reliably on screen while the assertions run.
import { expect, test, type Page } from "@playwright/test";
import { longProseArticle } from "../../fixtures/longProse";
import { BASE } from "../_base";
import { CHAPTER_BOOK_CHAPTERS, seedChapterBook } from "../_chapterBook";
import { waitForPaginationSettled } from "../pagination/_harness";
import { prepareFreshPage, seedRows } from "../portability/_portability";

/** Hold the next IndexedDB read of article `targetId` until released. */
async function holdArticleLoad(page: Page, targetId: string): Promise<void> {
  await page.evaluate((id) => {
    const original = IDBObjectStore.prototype.get;
    const control = window as unknown as { releaseArticleLoad: () => void };
    IDBObjectStore.prototype.get = function (key) {
      const request = original.call(this, key);
      if (this.name === "articles" && key === id) {
        request.addEventListener(
          "success",
          (event) => {
            event.stopImmediatePropagation();
            control.releaseArticleLoad = () => {
              IDBObjectStore.prototype.get = original;
              request.dispatchEvent(new Event("success"));
            };
          },
          { once: true },
        );
      }
      return request;
    };
  }, targetId);
}

async function releaseArticleLoad(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { releaseArticleLoad?: unknown }).releaseArticleLoad ===
      "function",
  );
  await page.evaluate(() =>
    (window as unknown as { releaseArticleLoad: () => void }).releaseArticleLoad(),
  );
}

/** Record every text a status region takes on, from now on. */
async function recordAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __announced: string[] };
    w.__announced = [];
    new MutationObserver(() => {
      for (const region of document.querySelectorAll('[role="status"]')) {
        const text = region.textContent ?? "";
        const seen = (region as unknown as { __lastText?: string }).__lastText ?? "";
        if (text !== seen && text.startsWith("Opening")) w.__announced.push(text);
        (region as unknown as { __lastText?: string }).__lastText = text;
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

function announced(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __announced: string[] }).__announced);
}

/** Open `fromId`, then navigate to `toId` with its read held. `toId` is never
 * `fromId`'s next chapter: that one is prepared ahead (and kept) from the
 * last pages, and would open without a read — or a loading card. */
async function openThenHold(page: Page, fromId: string, toId: string): Promise<void> {
  await page.goto(`${BASE}/#/article/${fromId}`);
  await waitForPaginationSettled(page);
  // A slow first open shows a card of its own, and keeps it up for its
  // minimum time after the pages settle. Let it go first, or the assertions
  // can find that card just before it is removed (issue #280).
  await expect(page.locator(".reader-loading-card")).toHaveCount(0);
  await holdArticleLoad(page, toId);
  await recordAnnouncements(page);
  await page.evaluate((id) => {
    window.location.hash = `#/article/${id}`;
  }, toId);
}

interface CardRecord {
  cards: Set<Element>;
  screens: Set<string>;
  tops: Set<number>;
}

/** Record every loading card element drawn from now on, the screens it was
 * seen on, and its height on the page. */
async function recordCards(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: CardRecord = { cards: new Set(), screens: new Set(), tops: new Set() };
    (window as unknown as { __cards: CardRecord }).__cards = seen;
    const record = () => {
      const card = document.querySelector(".reader-loading-card");
      if (!card) return;
      seen.cards.add(card);
      seen.screens.add(document.querySelector(".reader-cover") ? "page" : "loading screen");
      seen.tops.add(Math.round(card.getBoundingClientRect().top));
    };
    record();
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true });
  });
}

/** Once the open is done: one card element throughout, which never moved. */
async function expectOneCard(page: Page, screens: string[]): Promise<void> {
  await waitForPaginationSettled(page);
  await expect(page.locator(".reader-loading-card")).toHaveCount(0);
  const seen = await page.evaluate(() => {
    const { cards, screens, tops } = (window as unknown as { __cards: CardRecord }).__cards;
    return { cards: cards.size, screens: [...screens], tops: tops.size };
  });
  // Every screen was seen, so the handover really was observed.
  expect(seen).toEqual({ cards: 1, screens, tops: 1 });
}

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedChapterBook(page);
  await page.setViewportSize({ width: 360, height: 640 });
});

test("a book chapter's card names the chapter, and the open is announced once", async ({
  page,
}) => {
  const [, second, third] = CHAPTER_BOOK_CHAPTERS;
  await openThenHold(page, third!.id, second!.id);

  const card = page.locator(".reader-loading-card");
  await expect(card).toBeVisible();
  await expect(card.locator(".reader-loading-label")).toHaveText(
    "Opening Chapter 2: The Bell Founders",
  );
  // The card itself is decorative; the open is announced by a status region.
  await expect(card).toHaveAttribute("aria-hidden", "true");

  await releaseArticleLoad(page);
  await expect(
    page.getByRole("heading", { level: 1, name: second!.provenance.title }),
  ).toBeVisible();
  await waitForPaginationSettled(page);
  await expect(card).toHaveCount(0);
  await expect(page.locator(".reader-cover")).toHaveCount(0);
  expect(await announced(page)).toEqual(["Opening Chapter 2"]);
});

test("a plain article keeps 'Opening article…'", async ({ page }) => {
  const article = longProseArticle();
  await seedRows(page, { articles: [article] });
  await openThenHold(page, CHAPTER_BOOK_CHAPTERS[0]!.id, article.id);

  await expect(page.locator(".reader-loading-label")).toHaveText("Opening article…");
  await releaseArticleLoad(page);
  await waitForPaginationSettled(page);
  await expect(page.locator(".reader-loading-card")).toHaveCount(0);
  expect(await announced(page)).toEqual(["Opening article…"]);
});

test("the leaves turn in the theme's ink", async ({ page }) => {
  const [, second, third] = CHAPTER_BOOK_CHAPTERS;
  await openThenHold(page, third!.id, second!.id);
  const leaf = page.locator(".reader-loading-leaf").first();
  await expect(leaf).toBeVisible();
  const style = await leaf.evaluate((el) => {
    const s = getComputedStyle(el);
    return { animation: s.animationName, color: s.borderTopColor };
  });
  expect(style.animation).toBe("reader-leaf-turn");
  const ink = await page.evaluate(
    () => getComputedStyle(document.querySelector(".reader-loading-book")!).color,
  );
  expect(style.color).toBe(ink);
  await releaseArticleLoad(page);
});

// Issue #280 — the loading screen and the page are separate trees. The card
// used to be drawn in each, so every handover replaced it: it faded in from
// nothing again, at another height.
test("the card is one element, in one place, from the loading screen to the page", async ({
  page,
}) => {
  const [, second, third] = CHAPTER_BOOK_CHAPTERS;
  await openThenHold(page, third!.id, second!.id);
  await expect(page.locator(".reader-loading-card")).toBeVisible();
  await recordCards(page);
  await releaseArticleLoad(page);
  await expectOneCard(page, ["loading screen", "page"]);
});

test("the card stays the same element when another open starts under it", async ({ page }) => {
  const [first, second, third] = CHAPTER_BOOK_CHAPTERS;
  await openThenHold(page, first!.id, third!.id);
  await expect(page.locator(".reader-loading-card")).toBeVisible();
  await recordCards(page);
  // The moment the page takes over with the card still up, open another chapter.
  await page.evaluate((id) => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector(".reader-cover")) return;
      observer.disconnect();
      window.location.hash = `#/article/${id}`;
    }).observe(document.body, { childList: true, subtree: true });
  }, second!.id);
  await releaseArticleLoad(page);
  await expect(
    page.getByRole("heading", { level: 1, name: second!.provenance.title }),
  ).toBeVisible();
  await expectOneCard(page, ["loading screen", "page"]);
});

test("under reduced motion the pages stay still and only a gentle fade remains", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const [, second, third] = CHAPTER_BOOK_CHAPTERS;
  await openThenHold(page, third!.id, second!.id);
  await expect(page.locator(".reader-loading-card")).toBeVisible();
  const motion = await page.evaluate(() => {
    const book = document.querySelector(".reader-loading-book")!;
    const leaves = Array.from(document.querySelectorAll(".reader-loading-leaf"));
    return {
      book: getComputedStyle(book).animationName,
      leaves: leaves.map((el) => getComputedStyle(el).animationName),
      transforms: leaves.map((el) => getComputedStyle(el).transform),
      // Every running animation on the card animates opacity only.
      properties: document
        .getAnimations()
        .filter((a) => (a.effect as KeyframeEffect | null)?.target?.closest(".reader-loading-card"))
        .flatMap((a) =>
          (a.effect as KeyframeEffect)
            .getKeyframes()
            .flatMap((k) =>
              Object.keys(k).filter(
                (p) => !["offset", "easing", "composite", "computedOffset"].includes(p),
              ),
            ),
        ),
    };
  });
  expect(motion.book).toBe("reader-loading-breathe");
  expect(motion.leaves).toEqual(["none", "none", "none"]);
  expect(motion.transforms).toEqual(["none", "none", "none"]);
  expect(new Set(motion.properties)).toEqual(new Set(["opacity"]));
  await releaseArticleLoad(page);
  await waitForPaginationSettled(page);
  await expect(page.locator(".reader-loading-card")).toHaveCount(0);
});
