// tests/e2e/readaloud/read-aloud.spec.ts
// Issue #40 e2e leg — the minimal speakable read-aloud path in a REAL
// browser. speechSynthesis is engine-owned and voice-dependent (spike 0009
// F3: never trust the platform), so the spec installs a CONTROLLABLE fake
// via addInitScript and drives its events programmatically — deterministic
// across chromium/firefox/webkit and CI machines with no voices at all.
//
// What is pinned here:
//   1. Anatomy + honesty: the fixed transport bar mounts with real buttons;
//      the primary button's NAME carries the state ("Read aloud" idle →
//      "Pause" playing → "Play" paused, never color); idle the bar is the
//      ONE quiet entry (issue #90 — no Stop/follow/rate shell); exactly one
//      polite transport status region carries each announcement; play never
//      moves focus.
//   2. Word-capable voice: the silent probe resolves "Highlights each
//      word"; boundary charIndexes surface as canonical location saves (raw
//      IndexedDB location row — the flush discipline, not rendered UI);
//      leaving and reopening RESTORES the listened position (the
//      restoration marker's announce copy).
//   3. Sentence-only voice: probe resolves "Highlights each sentence"
//      without stalling (the acceptance criterion's non-word voice path).
//   4. Dead voice: nothing fires — the bounded probe degrades to
//      "Shows progress only" and a silently-dropped queue fails HONESTLY
//      ("Speech didn't start.") instead of faking playback.
//   5. Finishing by ear: playing from a near-end saved position through the
//      final chunk persists the ONE end-pin (offset = total) — the same
//      location truth the Finished check reads.
//
// Harness cloned from mark-read-and-close.spec.ts (REUSE-DO-NOT-FORK):
// image stub + goto BASE + library h1 wait + raw IndexedDB clear-rows.
import { test, expect, type Page } from "@playwright/test";
import { normalizeText, graphemeClusters } from "../../../src/content/normalizeText";
// REUSE-DO-NOT-FORK: the shared controllable-fake speechSynthesis harness
// (_speech.ts) + the shared open-article entry (_harness.ts).
// Shared plumbing (BASE/clear/tab-walk/openArticle) + the LIVE follow labels
// (one rename site — ReadAloudBar's own map).
import {
  BASE,
  openArticle,
  READALOUD_ARTICLE as ARTICLE,
  READALOUD_ARTICLE_HREF as ARTICLE_HREF,
  pressReadAloudEntry,
  readAloudEntry,
  tabWalkFrom,
} from "./_harness";
import { FOLLOW_LABELS } from "../../../src/reader/ReadAloudBar";
import { gotoThenReload } from "../_navigation";

const TOTAL = graphemeClusters(normalizeText(ARTICLE), ARTICLE.lang).length;

async function readLocationRow(page: Page): Promise<{ graphemeOffset: number } | null> {
  return page.evaluate(async (articleId) => {
    return new Promise((resolve) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("location")) {
          resolve(null);
          return;
        }
        const tx = db.transaction("location", "readonly");
        const getAll = tx.objectStore("location").getAll();
        getAll.onsuccess = () => {
          const rows = (
            getAll.result as Array<{ articleId: string; graphemeOffset: number }>
          ).filter((r) => r.articleId === articleId);
          resolve(rows[rows.length - 1] ?? null);
        };
        getAll.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  }, ARTICLE.id);
}

/** Programmatic primary-button activation — a click() that does NOT focus
 * the button, so the test can observe that the APP never moves focus on
 * play (a real pointer click focuses the pressed button by default). */
async function pressPrimaryWithoutFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    // Mid-session the primary is the bar's Pause/Play; idle it is the band's
    // Read aloud tool (the reader-band critique moved the entry off the page).
    const btn = (document.querySelector(".readaloud-cluster .readaloud-btn") ??
      document.querySelector(".reader-bar .readaloud-trigger")) as HTMLButtonElement | null;
    btn?.click();
  });
}

test.beforeEach(async ({ page }) => {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: "<svg/>" }),
  );
});

test.describe("Issue #40 — the read-aloud minimal speakable path", () => {
  test.setTimeout(90_000);

  test("transport bar anatomy: real buttons, name flip, one polite region, no focus movement", async ({
    page,
  }) => {
    await openArticle(page, "word");
    const bar = page.locator(".readaloud-bar");

    // Stopped (idle): no bar at all — the ONE entry is the band's Read aloud
    // tool (issue #90, finished by the reader-band critique); no Stop shell,
    // no follow text, no speed select.
    const entry = readAloudEntry(page);
    await expect(entry).toBeEnabled();
    await expect(entry).toHaveAttribute("aria-pressed", "false");
    await expect(bar).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await expect(bar.getByText(FOLLOW_LABELS["progress-only"])).toHaveCount(0);
    await expect(bar.getByRole("combobox", { name: "Read-aloud speed" })).toHaveCount(0);

    // Focus stays put on play (the app never moves focus; the click is
    // delivered programmatically so button-focus cannot mask a steal).
    // The h1 (tabindex -1) is visually hidden in paginated reading (issue
    // #212 — the reader bar carries the title), so focus it directly.
    await page.getByRole("heading", { name: ARTICLE.provenance.title }).focus();
    const focusedBefore = await page.evaluate(() => document.activeElement?.tagName ?? null);
    await pressPrimaryWithoutFocus(page);
    await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible();
    const focusedAfter = await page.evaluate(() => document.activeElement?.tagName ?? null);
    expect(focusedBefore).toBe("H1");
    expect(focusedAfter).toBe("H1");

    // The ONE transport status region announced the start (exactly one
    // polite region carries the transport copy).
    await expect(page.getByRole("status").filter({ hasText: "Reading aloud." })).toHaveCount(1);

    // Pause flips the NAME back; the pause announcement lands; Stop (now
    // meaningful) stops and announces through the same region — and the
    // bar collapses back to the idle entry.
    await bar.getByRole("button", { name: "Pause" }).click();
    await expect(bar.getByRole("button", { name: "Play" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Read aloud paused." })).toHaveCount(1);
    await bar.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Read aloud stopped." })).toHaveCount(
      1,
    );
    await expect(readAloudEntry(page)).toHaveAttribute("aria-pressed", "false");

    // Keyboard-reachable end to end with visible focus (issue #90's
    // acceptance): real Tab presses reach the idle entry from the header,
    // the Tab-originated focus carries the global :focus-visible ring, and
    // Enter on it starts the session — no pointer anywhere. WebKit's
    // sequential navigation skips buttons (the a11y.spec.ts 09-06 engine
    // divergence), so the Tab WALK runs on chromium + firefox; on webkit
    // the claim degrades to focusability + Enter activation.
    const entrySel = ".reader-bar .readaloud-trigger";
    if (test.info().project.name !== "webkit") {
      expect(
        await tabWalkFrom(page, ".details-trigger", entrySel, 20),
        "Tab must reach the idle read-aloud entry",
      ).toBe(true);
      const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el ? getComputedStyle(el).outlineStyle : "none";
      });
      expect(ring, "Tab-originated focus shows the visible focus ring").not.toBe("none");
    } else {
      await page.locator(entrySel).first().focus();
      await expect(page.locator(entrySel)).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 10_000 });
  });

  test("word-capable voice: probe resolves 'word', listening persists and restores", async ({
    page,
  }) => {
    await openArticle(page, "word");
    const bar = page.locator(".readaloud-bar");
    await expect(readAloudEntry(page)).toBeAttached();

    // Let the first pagination commit settle BEFORE pressing Play: the
    // commit persists offset 0 through the same latest-wins save the
    // listened position uses — a real reader presses Play after the page
    // renders, and the listened offset must land after that write.
    await expect(page.locator(".page-indicator", { hasText: /^1 of \d+$/ })).toBeVisible({
      timeout: 15_000,
    });
    await pressPrimaryWithoutFocus(page);

    // Probe: silent (volume 0); the word boundary resolves the follow level.
    await expect(bar.getByText(FOLLOW_LABELS.word)).toBeVisible({
      timeout: 10_000,
    });

    // The probe settled; playback chunk 1 is live. Drive word boundaries —
    // the listened position persists through the SHARED location-save
    // discipline (the raw IndexedDB row — not rendered UI).
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const w = window as unknown as {
        __speechFire: (event: string, charIndex?: number) => void;
      };
      w.__speechFire("boundary", 0);
      w.__speechFire("boundary", 8);
    });
    await expect
      .poll(async () => (await readLocationRow(page))?.graphemeOffset, {
        timeout: 15_000,
        message: "expected the listened position to persist as a location row",
      })
      .toBeGreaterThan(0);

    // Leave and reopen (goto + reload — the openView remount discipline:
    // same-document hash goto alone does not route under webkit). The stub
    // re-installs on the reloaded document; the app boots straight onto the
    // article and restores the listened position (the restoration marker's
    // announce copy — the same restore pipeline every reader gets).
    await page.goto(`${BASE}/`);
    await gotoThenReload(page, `${BASE}/${ARTICLE_HREF}`);
    await expect(page.getByText("Returned to where you left off.")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("sentence-only voice: probe resolves 'sentence' without stalling", async ({ page }) => {
    await openArticle(page, "sentence");
    const bar = page.locator(".readaloud-bar");
    await pressReadAloudEntry(page);

    // The probe's sentence boundary (then its end) resolves the level well
    // inside the bounded probe budget; playback utterances follow.
    await expect(bar.getByText(FOLLOW_LABELS.sentence)).toBeVisible({
      timeout: 10_000,
    });

    // Wait out the post-cancel settle, then drive the first playback chunk
    // to its end — the queue advances (no stall).
    await page.waitForTimeout(200);
    const spokenAfterFirst = await page.evaluate(
      () => (window as unknown as { __speechSpoken: unknown[] }).__speechSpoken.length,
    );
    expect(spokenAfterFirst).toBeGreaterThanOrEqual(2); // probe + chunk 1
    await page.evaluate(() => {
      const w = window as unknown as {
        __speechFire: (event: string, charIndex?: number) => void;
      };
      w.__speechFire("end");
    });
    await page.waitForTimeout(100);
    const spokenAfterAdvance = await page.evaluate(
      () => (window as unknown as { __speechSpoken: unknown[] }).__speechSpoken.length,
    );
    expect(spokenAfterAdvance).toBe(spokenAfterFirst + 1); // chunk 2 queued
    await bar.getByRole("button", { name: "Stop" }).click();
  });

  test("dead voice: bounded probe degrades to 'progress only', then fails honestly with the bar kept open", async ({
    page,
  }) => {
    await openArticle(page, "dead");
    const bar = page.locator(".readaloud-bar");
    await pressReadAloudEntry(page);

    // The probe times out (2s) → progress-only; the dropped playback queue
    // trips the first-event stall watchdog → the honest refusal, never a
    // fake "playing" state.
    await expect(bar.getByText(FOLLOW_LABELS["progress-only"])).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole("status").filter({ hasText: "Speech didn't start." })).toBeVisible({
      timeout: 30_000,
    });
    // Issue #167 — the failure is RECOVERABLE, not a silent collapse: the
    // transport stays open with Retry (the primary), the VISIBLE calm
    // explanation, and voice selection; the playback-only controls retire.
    await expect(bar.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(bar.locator(".readaloud-failure")).toBeVisible();
    await expect(bar.getByRole("button", { name: "Voice" })).toBeVisible();
    await expect(bar.locator(".readaloud-seek")).toHaveCount(0);
    // Detailed retry + position-preservation flows: read-aloud-failure.spec.ts.
  });

  test("finishing by ear marks the article finished (the end-pin persists)", async ({ page }) => {
    // A saved position near the end: Play starts from the chunk containing
    // it; speaking the remaining chunks to the last end persists the ONE
    // end-pin (offset = total) — the Finished check's own truth.
    await openArticle(page, "word", { seedOffset: Math.floor(TOTAL * 0.995) });
    const bar = page.locator(".readaloud-bar");
    await expect(readAloudEntry(page)).toBeAttached();
    // The band tool mounts with the article; wait for the restored page to
    // paint (the near-end seed lands on the last page) before pressing.
    await expect(page.locator(".page-fragment").first()).toBeVisible();
    await pressPrimaryWithoutFocus(page);
    await expect(
      bar.getByText(
        new RegExp([FOLLOW_LABELS.word, FOLLOW_LABELS.sentence, FOLLOW_LABELS.passage].join("|")),
      ),
    ).toBeVisible({
      timeout: 10_000,
    });

    // Drive every playback utterance to its end until the queue exhausts.
    await expect
      .poll(
        async () => {
          await drainPlayback(page);
          return (await readLocationRow(page))?.graphemeOffset;
        },
        {
          timeout: 30_000,
          message: "expected the end-pin offset (total) after finishing by ear",
        },
      )
      .toBe(TOTAL);

    // The transport returned to rest with the finished announcement.
    await expect(
      page.getByRole("status").filter({ hasText: "Read aloud finished." }),
    ).toBeVisible();
    await expect(readAloudEntry(page)).toHaveAttribute("aria-pressed", "false");
  });
});

// ── helpers ──────────────────────────────────────────────────────────────────

/** Fire end on the CURRENT playback utterance until the queue exhausts or
 * nothing live remains (bounded — a safety loop, never the mechanism). */
async function drainPlayback(page: Page): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const advanced = await page.evaluate(() => {
      const w = window as unknown as {
        __speechSpoken: { volume: number; done: boolean; cancelled: boolean }[];
        __speechFire: (event: string, charIndex?: number) => void;
      };
      const live = [...w.__speechSpoken]
        .reverse()
        .find((u) => !u.done && !u.cancelled && u.volume === 1);
      if (!live) return false;
      w.__speechFire("end");
      return true;
    });
    if (!advanced) break;
    await page.waitForTimeout(40);
  }
}
