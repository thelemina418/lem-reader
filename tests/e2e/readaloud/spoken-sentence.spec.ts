// tests/e2e/readaloud/spoken-sentence.spec.ts
// Issue #197 e2e leg — the Spoken sentence and the marker looks in a REAL
// browser (CONTEXT.md "Spoken word", "Spoken sentence"). The speech fake is
// the shared controllable harness (_speech.ts); playback events are
// test-driven.
//
// What is pinned here:
//   1. Defaults leave today's look unchanged: the spoken word only, with the
//      theme's --spoken-highlight fill and an accent underline — no sentence.
//   2. Turning on "Show the spoken sentence" draws the sentence band
//      (mark.spoken-sentence) under the moving word with a word-level voice.
//   3. A sentence-level voice shows the sentence band only — whatever the
//      setting says.
//   4. The word's Style setting reaches the mark (Underline drops the fill,
//      the underline stays).
import { test, expect, type Page } from "@playwright/test";
import { chunkArticleForSpeech } from "../../../src/readaloud/chunks";
import { FOLLOW_LABELS } from "../../../src/reader/ReadAloudBar";
import { expandSettingsGroup, openSettingsPanel } from "../settings";
import { READALOUD_ARTICLE, openArticle, playAndAwaitProbe, pressReadAloudEntry } from "./_harness";

const CHUNKS = chunkArticleForSpeech(READALOUD_ARTICLE);
/** The first spoken sentence with room for a moving word (the article opens
 * on a one-word sentence). */
const SENTENCE_INDEX = CHUNKS.findIndex((c) => c.text.trim().split(/\s+/).length >= 4);
const FIRST_CHUNK = CHUNKS[SENTENCE_INDEX]!;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Finish the live utterances until the target sentence is live, then
 * start it (the queue only moves forward, one utterance at a time). */
async function speakTargetSentence(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((want) => {
          const w = window as unknown as {
            __speechAdvance: () => string | null;
            __speechLiveText: () => string | null;
          };
          const live = w.__speechLiveText();
          if (live === want) return "live";
          if (live !== null) w.__speechAdvance();
          return live === null ? "none" : "advanced";
        }, FIRST_CHUNK.text),
      { timeout: 15_000, intervals: [50] },
    )
    .toBe("live");
  await fire(page, "start");
}

/** Fire an event on the live playback utterance. */
async function fire(page: Page, event: "start" | "boundary", charIndex = 0): Promise<void> {
  await page.evaluate(
    ({ event, charIndex }) =>
      (window as unknown as { __speechFire: (e: string, ci?: number) => void }).__speechFire(
        event,
        charIndex,
      ),
    { event, charIndex },
  );
}

/** The text the spoken marks cover, in document order. */
async function markedText(page: Page, selector: string): Promise<string> {
  return page.evaluate(
    (sel) => [...document.querySelectorAll(sel)].map((m) => m.textContent ?? "").join(""),
    selector,
  );
}

/** The UTF-16 index of the second word in the target sentence. */
const SECOND_WORD = FIRST_CHUNK.text.search(/\s\S/) + 1;

test.describe("Issue #197 — spoken sentence + marker looks", () => {
  test.setTimeout(90_000);

  test("defaults: the spoken word only, in the theme's fill under an accent underline", async ({
    page,
  }) => {
    await openArticle(page, "word");
    await playAndAwaitProbe(page);
    await speakTargetSentence(page);
    await fire(page, "boundary", SECOND_WORD);

    const word = page.locator("mark.spoken-word");
    await expect(word).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator("mark.spoken-sentence")).toHaveCount(0);
    const look = await word.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--spoken-highlight)";
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const expected = getComputedStyle(probe);
      const result = {
        bg: getComputedStyle(el).backgroundColor,
        themeBg: expected.backgroundColor,
        line: getComputedStyle(el).textDecorationLine,
        underline: getComputedStyle(el).textDecorationColor,
        accent: expected.color,
        inSentence: el.classList.contains("in-sentence"),
      };
      probe.remove();
      return result;
    });
    expect(look.bg).toBe(look.themeBg);
    expect(look.line).toContain("underline");
    expect(look.underline).toBe(look.accent);
    expect(look.inSentence).toBe(false);
  });

  test("Show the spoken sentence: the band sits under the moving word", async ({ page }) => {
    await openArticle(page, "word");
    const settings = await openSettingsPanel(page);
    await expandSettingsGroup(page, "Read-aloud");
    const show = settings.getByRole("checkbox", { name: "Show the spoken sentence" });
    await expect(show).not.toBeChecked();
    await show.check();
    // Style reaches the mark: Underline drops the word's own fill.
    await settings
      .getByRole("group", { name: "Spoken word style" })
      .getByRole("radio", { name: "Underline", exact: true })
      .check();
    await page.keyboard.press("Escape");

    await playAndAwaitProbe(page);
    await speakTargetSentence(page);
    await fire(page, "boundary", SECOND_WORD);

    const word = page.locator("mark.spoken-word.in-sentence");
    await expect(word).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator("mark.spoken-sentence").first()).toBeVisible();
    // Word + band together cover exactly the sentence being spoken.
    expect(squash(await markedText(page, "mark.spoken-word, mark.spoken-sentence"))).toBe(
      squash(FIRST_CHUNK.text),
    );
    const firstWordText = squash(await word.innerText());

    // The word moves; the band stays on the same sentence.
    const third = FIRST_CHUNK.text.slice(SECOND_WORD).search(/\s\S/) + SECOND_WORD + 1;
    await fire(page, "boundary", third);
    await expect.poll(async () => squash(await word.innerText())).not.toBe(firstWordText);
    expect(squash(await markedText(page, "mark.spoken-word, mark.spoken-sentence"))).toBe(
      squash(FIRST_CHUNK.text),
    );

    // Underline style: no fill of its own — the sentence band shows beneath
    // it; the underline stays (WCAG 1.4.1).
    const look = await word.evaluate((el) => {
      const sentence = document.querySelector("mark.spoken-sentence")!;
      return {
        bg: getComputedStyle(el).backgroundColor,
        band: getComputedStyle(sentence).backgroundColor,
        line: getComputedStyle(el).textDecorationLine,
      };
    });
    expect(look.bg).toBe(look.band);
    expect(look.line).toContain("underline");
  });

  test("a sentence-level voice shows the sentence band only", async ({ page }) => {
    await openArticle(page, "sentence");
    const bar = page.locator(".readaloud-bar");
    await pressReadAloudEntry(page);
    await expect(bar.getByText(FOLLOW_LABELS.sentence)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(200);
    await speakTargetSentence(page);

    await expect(page.locator("mark.spoken-sentence").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("mark.spoken-word")).toHaveCount(0);
    expect(squash(await markedText(page, "mark.spoken-sentence"))).toBe(squash(FIRST_CHUNK.text));
    const hidden = await page.evaluate(() =>
      [...document.querySelectorAll("mark.spoken-sentence")].every(
        (m) => m.getAttribute("aria-hidden") === "true" && !m.hasAttribute("tabindex"),
      ),
    );
    expect(hidden).toBe(true);
  });
});
