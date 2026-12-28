import { test, expect, type Page } from "@playwright/test";
import { longProseArticle } from "../../fixtures/longProse";
import type { PageFragment } from "../../../src/pagination/types";
import { articleGraphemeIndex, deriveQuoteSelector } from "../../../src/content/normalizeText";
import { windowGlobalEnd, windowGlobalStart } from "../../../src/pagination/blockWindow";
import {
  ArticleNoteSchema,
  HighlightRecordSchema,
  LocationRecordSchema,
} from "../../../src/content/schema";
import { validateWorkStructure } from "../../../src/content/structure";
import { prepareFreshPage, readRow, seedRows } from "../portability/_portability";
import {
  markPaginationEpoch,
  publishedSpan,
  readPagination,
  readPublishedPages,
  waitForPaginationSettled,
  waitForRepagination,
  waitForTurnAcknowledged,
} from "./_harness";
import { BASE } from "../_base";
import { installFakeSpeech } from "../readaloud/_speech";
import { playAndAwaitProbe } from "../readaloud/_harness";

const article = longProseArticle();
const index = articleGraphemeIndex(article);

type Dev = NonNullable<Awaited<ReturnType<typeof readPagination>>>;
type WindowedDev = Dev & { scope: NonNullable<Dev["scope"]> };

/** The long-work surface is always windowed; a publication without source
 * bounds here is a contract break, not a shape to work around. */
function windowed(dev: Dev): WindowedDev {
  if (!dev.scope) {
    throw new Error(
      "long-work: publication has no measurement scope — the windowed surface was expected",
    );
  }
  return dev as WindowedDev;
}

async function scope(page: Page): Promise<WindowedDev> {
  const dev = await readPagination(page);
  if (!dev) throw new Error("long-work: no DEV pagination publication — surface not mounted?");
  return windowed(dev);
}

async function open(page: Page, viewport = { width: 360, height: 700 }) {
  await page.setViewportSize(viewport);
  await page.goto(`${BASE}/#/article/${article.id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: article.provenance.title }),
  ).toBeVisible();
  await waitForPaginationSettled(page);
}

/** Record, at the next key press itself, the page on screen and the turn count.
 * A read before the press can go stale: one resize lays out twice (the new
 * height at once, the new width once re-measured). */
async function recordPageAtKeyPress(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __lemPagination: { pages: PageFragment[]; currentPageIdx: number; turnSeq: number };
      __atKeyPress?: { fragment: PageFragment; turnSeq: number; lastPage: boolean };
    };
    window.addEventListener(
      "keydown",
      () => {
        const { pages, currentPageIdx, turnSeq } = w.__lemPagination;
        w.__atKeyPress = {
          fragment: pages[currentPageIdx]!,
          turnSeq,
          lastPage: currentPageIdx === pages.length - 1,
        };
      },
      { capture: true, once: true },
    );
  });
}

/** A Next turn combined with a reflow completed, and once layout is quiet the
 * page shows the first text the reader hadn't seen at the key press. The page
 * HEAD need not move: a page that grew can start where it did and now show
 * that text too (PAGE-05, issue #298). */
async function expectTurnReached(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __lemPagination?: { publicationSeq?: number; status?: string; overflowSettled?: boolean };
        __quiet?: { seq: number | undefined; since: number };
      };
      const dev = w.__lemPagination;
      const now = performance.now();
      if (!w.__quiet || w.__quiet.seq !== dev?.publicationSeq)
        w.__quiet = { seq: dev?.publicationSeq, since: now };
      return dev?.status === "ok" && dev.overflowSettled === true && now - w.__quiet.since > 1000;
    },
    undefined,
    { timeout: 15_000 },
  );
  const { pressed, now } = await page.evaluate(() => {
    const w = window as unknown as {
      __lemPagination: {
        pages: PageFragment[];
        currentPageIdx: number;
        turnSeq: number;
        turnDirection: string | null;
      };
      __atKeyPress: { fragment: PageFragment; turnSeq: number };
    };
    const { pages, currentPageIdx, turnSeq, turnDirection } = w.__lemPagination;
    return {
      pressed: w.__atKeyPress,
      now: { fragment: pages[currentPageIdx]!, turnSeq, turnDirection },
    };
  });
  expect(now.turnSeq).toBeGreaterThan(pressed.turnSeq);
  expect(now.turnDirection).toBe("next");
  const unseen = publishedSpan(article, [pressed.fragment]).end;
  const shown = publishedSpan(article, [now.fragment]);
  expect(shown.start, "the turn skipped text").toBeLessThanOrEqual(unseen);
  expect(shown.end, "the turn was lost").toBeGreaterThan(unseen);
}

test.beforeEach(async ({ page }) => {
  await prepareFreshPage(page);
  await seedRows(page, { articles: [article] });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  console.log(
    "long-work diagnostics",
    await page.evaluate(() => {
      const w = window as unknown as {
        __lemDiagnosticBus?: { recent: () => unknown[] };
        __lemPagination?: {
          status: string;
          reason: string;
          scope: unknown;
          pagesLength: number;
          currentPageIdx: number;
        };
      };
      const dev = w.__lemPagination;
      return {
        events: w.__lemDiagnosticBus?.recent().slice(-10),
        status: dev?.status,
        reason: dev?.reason,
        scope: dev?.scope,
        pages: dev?.pagesLength,
        page: dev?.currentPageIdx,
        mode: document
          .querySelector("[aria-label='Paginated reading']")
          ?.getAttribute("aria-pressed"),
        banner: !!document.querySelector(".pagination-fallback-banner"),
        fragmentFirstText: document
          .querySelector(".page-fragment p, .page-fragment h2")
          ?.textContent?.slice(0, 60),
        indicator: document.querySelector(".page-indicator")?.textContent,
      };
    }),
  );
});

test("long prose measures a bounded window and normal page controls cross it in both directions", async ({
  page,
}) => {
  // ── The turn contract this walk pins (issue #254) ─────────────────────────
  //
  // Each turn is judged by TWO independent observables, both from the shared
  // readiness harness (_harness.ts):
  //
  //   1. ACKNOWLEDGMENT — a directed waitForTurnAcknowledged requires BOTH a
  //      newer settled publication and a newer completed-manual-turn receipt
  //      in the requested direction. Reflow can move the page head WITHOUT
  //      a turn; its publication alone cannot acknowledge one. Receipts are
  //      completed by the live overflow check or settled window handoff.
  //      The no-op/reflow regression below rejects a disabled input path
  //      during a page-head-moving reflow, then accepts a real turn + reflow.
  //   2. CANONICAL MOVEMENT — the reader's anchor (anchorOffset, the
  //      article-global D-05 coordinate incl. the end-pin rule) must move
  //      FORWARD for Next and BACKWARD for Previous. Page numbers may wobble
  //      when a correction re-anchors within the same passage; the anchor is
  //      the page's passage. A directional regression fails here; no-op
  //      rejection belongs to the independent turn receipt above.
  //
  // MUTATION PROTOCOL (run 2026-11-04 on this branch; restore immediately —
  // the final tree carries no mutation):
  //   - RED: in src/reader/PaginatedSurface.tsx commitTurn, force
  //     `const moved = false;` (disables the shared turn path: chevrons,
  //     keyboard bundle, imperative handle). The walk's FIRST
  //     waitForTurnAcknowledged times out at its budget — no publication,
  //     no anchor movement. With the OLD >= page-index poll this mutation
  //     passed silently: the already-settled publication satisfied the poll
  //     immediately.
  //   - GREEN: restore `moved`; the walk passes again (acknowledgment +
  //     strict canonical advance per turn).
  //   - REFLOW GREEN: the "font, viewport, and mode changes preserve a
  //     distant passage" cell — a controlled legitimate reflow through the
  //     SAME helpers — stays green with and without the mutation's source
  //     restored (direction-less waits accept reflow without a turn receipt).
  //   - REVIEW REGRESSION: "a no-op turn cannot borrow a reflow publication"
  //     went red before turn receipts: a reflow alone satisfied a directed
  //     wait. With receipts it rejects disabled keys, then accepts a real
  //     turn plus viewport reflow. No production mutation is retained.
  await open(page);
  const first = await scope(page);
  expect(first.scope.startBlock).toBe(0);
  expect(first.scope.endBlock).toBeLessThan(article.blocks.length);
  expect(
    await page.locator(".article-body-measurement [data-block-index]").count(),
  ).toBeLessThanOrEqual(32);
  await expect(page.locator(".page-indicator")).toHaveText(/^\d+%$/);
  const next = page.getByRole("button", { name: "Next page", exact: true });
  // Issue #213 — how full each page is: its content's bottom over the page
  // height. Page 1 carries the article-start chrome, so it is not compared.
  const fill = () =>
    page.locator(".page-fragment").evaluate((fragment) => {
      const top = fragment.getBoundingClientRect().top;
      const bottom = fragment.lastElementChild?.getBoundingClientRect().bottom ?? top;
      return (
        (bottom - top) / (document.querySelector(".page-viewport") as HTMLElement).clientHeight
      );
    });
  const interiorFills: number[] = [];
  for (let i = 0; i < 80; i++) {
    const before = await scope(page);
    const overflow = await page
      .locator(".page-fragment")
      .evaluate(
        (fragment) =>
          fragment.scrollHeight -
          (document.querySelector(".page-viewport") as HTMLElement).clientHeight,
      );
    expect(overflow).toBeLessThanOrEqual(2);
    if (before.currentPageIdx === before.pagesLength - 1) break;
    if (before.currentPageIdx > 0) interiorFills.push(await fill());
    // Turn via the shared keyboard path (PageTurnControls' window bundle →
    // the SAME imperative turn the chevrons use). Two earlier activation
    // strategies stalled here: pointer clicks lost to layout commits
    // landing between down and up, and synthetic Enter on a focused button
    // — WebKit does not run a button's default activation from an
    // untrusted keydown, so the activation silently never fired. The
    // bundle listener receives synthetic keys reliably in every engine.
    await page.keyboard.press("ArrowRight");
    // WITHIN-WINDOW: acknowledged + the canonical passage advanced.
    const after = await waitForTurnAcknowledged(page, before, "next");
    expect(after.anchorOffset).toBeGreaterThan(before.anchorOffset!);
  }
  const atBoundary = await scope(page);
  expect(atBoundary.currentPageIdx).toBe(atBoundary.pagesLength - 1);
  // ADR 0024 — the page before a window edge is as full as the pages
  // inside the window: the edge never ends a page early.
  expect(interiorFills.length).toBeGreaterThan(0);
  expect(await fill()).toBeGreaterThanOrEqual(Math.min(...interiorFills) - 0.05);
  await expect(page.getByRole("button", { name: "Mark read and close" })).toHaveCount(0);
  await expect(next).toHaveAttribute("aria-disabled", "false");
  // WINDOW BOUNDARY — pointer modality: the chevron crosses to the next
  // continuation. Canonical movement holds in the original coordinate (the
  // next window starts strictly after this window's last page anchor), and
  // the source bounds prove the crossing without consulting page numbers.
  const beforeCross = await scope(page);
  const firstSpan = publishedSpan(article, await readPublishedPages(page));
  await next.click();
  const afterCross = await waitForTurnAcknowledged(page, beforeCross, "next");
  // Issue #213 — the edge is invisible: the next window's first page starts
  // exactly where the first window's last published page ended (its last
  // laid-out page flowed on into this window), never at the source tile edge.
  expect(windowed(afterCross).scope.startBlock).toBeLessThanOrEqual(first.scope.endBlock);
  expect(publishedSpan(article, await readPublishedPages(page)).start).toBe(firstSpan.end);
  expect(afterCross.anchorOffset).toBeGreaterThan(beforeCross.anchorOffset!);
  const second = await scope(page);
  expect(second.currentPageIdx).toBe(0);
  await page.keyboard.press("ArrowLeft");
  const afterBack = await waitForTurnAcknowledged(page, second, "previous");
  // WINDOW BOUNDARY — keyboard modality: Previous crosses BACK to the first
  // window's final page; the canonical anchor moves backward and the source
  // bounds return to the work's origin.
  expect(afterBack.anchorOffset).toBeLessThan(second.anchorOffset!);
  expect(windowed(afterBack).scope.startBlock).toBe(0);
  expect(afterBack.currentPageIdx).toBe(afterBack.pagesLength - 1);
  await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
});

test("a held key across a window edge hands focus to a fresh boundary", async ({ page }) => {
  // Issue #213 — a window that lays out as ONE page joins the next window
  // (its only page is its last page), so tiny pages no longer exist at
  // window edges; the held-key crossing below starts from the first
  // window's last published page instead.
  await open(page, { width: 1280, height: 1600 });
  for (let i = 0; i < 80; i++) {
    const before = await scope(page);
    if (before.currentPageIdx === before.pagesLength - 1) break;
    await page.keyboard.press("PageDown");
    await waitForTurnAcknowledged(page, before, "next");
  }
  const atEdge = await scope(page);
  expect(atEdge.currentPageIdx).toBe(atEdge.pagesLength - 1);
  const edge = publishedSpan(article, await readPublishedPages(page)).end;
  const previousBoundary = await page.locator(".page-start-heading").elementHandle();
  await page.locator(".page-start-heading").focus();
  // A held key: the repeat keydown must arrive while the first crossing is
  // still PENDING and must not cancel its focus handoff (issue #24). Two
  // separate keyboard.press calls are two protocol round-trips, so on a
  // fast engine the crossing could settle in between, and the second press
  // was then a legitimate second turn. Dispatching both keydowns in ONE
  // task pins the pending case deterministically: the first turn sets the
  // pending crossing synchronously before the second is dispatched. The
  // window keyboard bundle receives synthetic keys in every engine (see the
  // walk cell above).
  await page.evaluate(() => {
    const target = document.activeElement ?? document.body;
    for (const repeat of [false, true]) {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "PageDown", repeat, bubbles: true, cancelable: true }),
      );
    }
  });
  await expect
    .poll(async () => {
      const pages = await readPublishedPages(page);
      return pages.length > 0 ? publishedSpan(article, pages).start : -1;
    })
    .toBe(edge);
  await waitForPaginationSettled(page);
  expect((await scope(page)).currentPageIdx).toBe(0);
  await expect(page.locator(".page-start-heading")).toBeFocused();
  expect(await previousBoundary!.evaluate((node) => node.isConnected)).toBe(false);
  await expect(page.getByRole("button", { name: "Mark read and close" })).toHaveCount(0);
});

test.describe("swipe turn on a long work", () => {
  // The swipe gesture is a TOUCH gesture: the cell runs in a touch-capable
  // context (desktop Firefox exposes no Touch constructor without it). The
  // dispatch is synthetic either way — the handler reads only coordinates.
  test.use({ hasTouch: true });

  test("a swipe turn crosses a window boundary on the shared turn path with the keyboard handoff", async ({
    page,
  }) => {
    // AC (#241) — swipe navigation is part of the long-work release bar. The
    // swipe gesture shares the imperative turn path (PageTurnControls
    // handleTurn → surfaceRef), so the boundary crossing contract is the one
    // the walk cell pins: acknowledgment + strict canonical advance, and the
    // D4-07 boundary-heading handoff the keyboard turn uses (a moved turn
    // off a control lands focus on the fresh page-start heading).
    await open(page);
    const first = await scope(page);
    const swipe = (fromX: number, toX: number) =>
      page.evaluate(
        ({ fromX, toX }) => {
          const el = document.querySelector("article.paginated-surface");
          if (!el) throw new Error("long-work: no paginated article element for the swipe gesture");
          // The handler reads ONLY start/end coordinates + the touch-list
          // arity (PageTurnControls' T-04-11 discipline). Engine reality
          // differs on constructibility: Chromium/Firefox construct real
          // Touch/TouchEvent; GTK WebKit throws "Illegal constructor", so
          // the same input contract is expressed as a bubbling Event
          // carrying touches/changedTouches.
          const touchAt = (x: number): Touch => {
            try {
              return new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 });
            } catch {
              return { identifier: 1, target: el, clientX: x, clientY: 300 } as unknown as Touch;
            }
          };
          const dispatch = (type: string, touch: Touch) => {
            try {
              el.dispatchEvent(
                new TouchEvent(type, {
                  touches: [touch],
                  changedTouches: [touch],
                  bubbles: true,
                }),
              );
            } catch {
              const event = new Event(type, { bubbles: true });
              Object.assign(event, { touches: [touch], changedTouches: [touch] });
              el.dispatchEvent(event);
            }
          };
          dispatch("touchstart", touchAt(fromX));
          dispatch("touchend", touchAt(toX));
        },
        { fromX, toX },
      );
    // Swipe through the first window to its final page (right-to-left = next).
    for (let i = 0; i < 80; i++) {
      const before = await scope(page);
      if (before.currentPageIdx === before.pagesLength - 1) break;
      await swipe(320, 120);
      const after = await waitForTurnAcknowledged(page, before, "next");
      expect(after.anchorOffset).toBeGreaterThan(before.anchorOffset!);
    }
    const atBoundary = await scope(page);
    expect(atBoundary.currentPageIdx).toBe(atBoundary.pagesLength - 1);
    // The boundary swipe crosses to the next continuation exactly as the
    // chevron crossing does: new window starts where the previous window's
    // published pages end (issue #213),
    // canonical anchor advanced, and the shared D4-07 handoff lands focus on
    // the fresh boundary exactly as a keyboard turn does.
    const beforeCross = await scope(page);
    const firstSpan = publishedSpan(article, await readPublishedPages(page));
    await swipe(320, 120);
    const afterCross = await waitForTurnAcknowledged(page, beforeCross, "next");
    expect(windowed(afterCross).scope.startBlock).toBeLessThanOrEqual(first.scope.endBlock);
    expect(publishedSpan(article, await readPublishedPages(page)).start).toBe(firstSpan.end);
    expect(afterCross.anchorOffset).toBeGreaterThan(beforeCross.anchorOffset!);
    await expect(page.locator(".page-start-heading")).toBeFocused();
    await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
  });
});

test("a late-work saved passage and highlight restore without reidentifying or measuring the whole work", async ({
  page,
}) => {
  const offset = index.blockStartOffsets[500]!;
  const position = { start: offset, end: offset + 12 };
  const highlight = HighlightRecordSchema.parse({
    schemaVersion: 1,
    id: "windowed-saved-highlight",
    articleId: article.id,
    revision: article.revision,
    position,
    quote: deriveQuoteSelector(article, position),
    createdAt: "2026-01-01T00:00:00Z",
  });
  const location = LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId: article.id,
    revision: article.revision,
    graphemeOffset: offset,
    savedAt: "2026-01-01T00:00:00Z",
  });
  await seedRows(page, { highlights: [highlight], locations: [location] });
  await open(page);
  await expect(page.locator('mark[data-highlight-id="windowed-saved-highlight"]')).toBeVisible();
  await waitForPaginationSettled(page);
  const restored = await scope(page);
  expect(restored.scope.startBlock).toBeLessThanOrEqual(500);
  expect(restored.scope.endBlock).toBeGreaterThan(500);
  expect(
    await page.locator(".article-body-measurement [data-block-index]").count(),
  ).toBeLessThanOrEqual(32);
  await page.reload();
  await expect(page.locator('mark[data-highlight-id="windowed-saved-highlight"]')).toBeVisible();
  await waitForPaginationSettled(page);
  await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
});

test("a pre-windowing saved work keeps its identity, note, and highlight through windowed reading (no reimport)", async ({
  page,
}) => {
  // AC (#241) — already-saved long works benefit without reimport: the
  // saved article row (its ID, revision, canonical blocks, and provenance)
  // must survive a windowed reading session byte-identical, while the saved
  // position, highlight, and article note all keep working. The one allowed
  // difference is the DESIGNED lazy structure snapshot (#236): derived
  // once, persisted revision-guarded, never a content or identity change.
  const savedRevision = 7;
  const savedArticle = { ...article, revision: savedRevision };
  const offset = index.blockStartOffsets[500]!;
  const position = { start: offset, end: offset + 12 };
  const highlight = HighlightRecordSchema.parse({
    schemaVersion: 1,
    id: "identity-saved-highlight",
    articleId: article.id,
    revision: savedRevision,
    position,
    quote: deriveQuoteSelector(article, position),
    createdAt: "2026-01-01T00:00:00Z",
  });
  const location = LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId: article.id,
    revision: savedRevision,
    graphemeOffset: offset,
    savedAt: "2026-01-01T00:00:00Z",
  });
  const note = ArticleNoteSchema.parse({
    schemaVersion: 1,
    id: "identity-saved-note",
    articleId: article.id,
    text: "Saved before windowing — must survive unchanged.",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  await seedRows(page, {
    articles: [savedArticle],
    highlights: [highlight],
    locations: [location],
    articleNotes: [note],
  });
  await open(page);
  await waitForPaginationSettled(page);
  // Restoration is a programmatic jump AFTER the initial window settles:
  // wait until the saved passage's window has actually committed before
  // reading the pre-turn state (a turn taken during the pending restore is
  // SUPPOSED to be superseded — issue #238's competing-jump contract).
  await expect(page.locator('mark[data-highlight-id="identity-saved-highlight"]')).toBeVisible();
  await waitForPaginationSettled(page);
  // The saved note is present in the reader's annotation drawer.
  await page.getByRole("button", { name: /Highlights and notes/ }).click();
  await expect(page.locator('[data-article-note-id="identity-saved-note"]')).toContainText(
    "must survive unchanged",
  );
  await page.keyboard.press("Escape");
  // The close is async (native <dialog> state + focus restore); a turn key
  // pressed while the drawer still owns focus bails on the dialog guard.
  await expect(page.locator("dialog.annotations-drawer")).not.toBeVisible();
  // Read FORWARD until the turn actually crosses a WINDOW boundary (the
  // restored page may sit anywhere in its window), then cold-reload: the
  // exact turned position must come back, and the seeded rows must be
  // intact. Asserting the crossing keeps the record's "across a window
  // boundary" claim true rather than incidental.
  const beforeWalk = await scope(page);
  let afterTurn = await scope(page);
  for (let i = 0; i < 40 && afterTurn.scope.startBlock === beforeWalk.scope.startBlock; i++) {
    await page.keyboard.press("ArrowRight");
    afterTurn = windowed(await waitForTurnAcknowledged(page, afterTurn, "next"));
  }
  expect(afterTurn.scope.startBlock).not.toBe(beforeWalk.scope.startBlock);
  // Wait for the actual saved record, not a guessed debounce duration:
  // an observer-driven remeasurement can refresh the latest-wins timer
  // after the urgent scope turn has already completed.
  await expect
    .poll(
      async () => (await readRow(page, "location", [article.id, savedRevision]))?.graphemeOffset,
    )
    .toBe(afterTurn.anchorOffset);
  await page.reload();
  await waitForPaginationSettled(page);
  // The restore (loadLocation → jumpToOffset → the saved passage's window
  // build) can commit after the initial window's own settle: poll for the
  // restored anchor itself, never an intermediate publication.
  await expect
    .poll(async () => (await scope(page)).anchorOffset, { timeout: 30_000 })
    .toBe(afterTurn.anchorOffset);
  const reread = await scope(page);
  // Windows are block-based (not layout-based), so the reloaded window is
  // the SAME window the turn landed in — exact equality is the contract.
  expect(reread.scope.startBlock).toBe(afterTurn.scope.startBlock);
  expect(reread.scope.endBlock).toBe(afterTurn.scope.endBlock);
  // ── Identity evidence: the saved article row is unchanged ──
  const stored = await readRow(page, "articles", article.id);
  expect(stored).not.toBeNull();
  expect(stored!.revision).toBe(savedRevision); // a reimport would replace these
  expect((stored!.provenance as { originalHtmlHash?: string } | undefined)?.originalHtmlHash).toBe(
    article.provenance.originalHtmlHash,
  );
  expect(JSON.stringify(stored!.blocks)).toBe(JSON.stringify(article.blocks));
  // The designed lazy structure snapshot may appear; if present it is a
  // valid derived snapshot over the SAME revision, never a content change.
  if (stored!.structure !== undefined) {
    expect(validateWorkStructure(savedArticle, stored!.structure)).not.toBeNull();
  }
  const storedHighlight = await readRow(page, "highlights", highlight.id);
  expect(storedHighlight).toEqual(highlight as unknown as Record<string, unknown>);
  const storedNote = await readRow(page, "articleNotes", note.id);
  expect(storedNote).toEqual(note);
  const storedLocation = await readRow(page, "location", [article.id, savedRevision]);
  expect(storedLocation).not.toBeNull();
  expect(storedLocation!.revision).toBe(savedRevision);
});

test("speech follows across a layout window without restarting playback", async ({ page }) => {
  await installFakeSpeech(page, "word");
  await page.reload();
  await seedRows(page, {
    locations: [
      LocationRecordSchema.parse({
        schemaVersion: 1,
        articleId: article.id,
        revision: article.revision,
        graphemeOffset: index.blockStartOffsets[10]! + 650,
        savedAt: "2026-01-01T00:00:00Z",
      }),
    ],
  });
  await open(page);
  // The restored window's measured source ends at a source tile edge; the
  // passage starting there is in the NEXT window (issue #213: that window
  // begins at or before it, where this window's published pages end).
  const restored = await scope(page);
  const nextStart = restored.scope.endBlock;
  await playAndAwaitProbe(page);
  const reached = await page.evaluate((label) => {
    const w = window as unknown as {
      __speechSpoken: { text: string; volume: number; done: boolean; cancelled: boolean }[];
      __speechFire: (event: string) => void;
    };
    // Each terminal event queues the next utterance synchronously. Walk the
    // real queue, then start that utterance; no timer or synthetic offsets.
    for (let i = 0; i < 400; i++) {
      const live = [...w.__speechSpoken]
        .reverse()
        .find((r) => r.volume === 1 && !r.done && !r.cancelled);
      if (!live) return false;
      if (live.text.startsWith(label)) {
        w.__speechFire("start");
        return true;
      }
      w.__speechFire("end");
    }
    return false;
  }, `Passage ${nextStart}.`);
  expect(reached).toBe(true);
  await expect
    .poll(async () => {
      const { startBlock } = (await scope(page)).scope;
      return startBlock > restored.scope.startBlock && startBlock <= nextStart;
    })
    .toBe(true);
  await waitForPaginationSettled(page);
  await expect(page.locator("mark.spoken-word")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __speechSpoken: { volume: number; cancelled: boolean }[] }
        ).__speechSpoken.filter((r) => r.volume === 1 && r.cancelled).length,
    ),
  ).toBe(0);
});

test("a no-op turn cannot borrow a reflow publication as its acknowledgment", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Table of contents" }).click();
  await page.getByRole("link", { name: "Stage 320", exact: true }).click();
  await expect(page.locator('.page-fragment [data-block-index="320"]')).toBeVisible();
  await waitForPaginationSettled(page);
  // A real reflow can move the committed page head while preserving the
  // passage. Disable only the input path: neither key may claim that move.
  await page.evaluate(() => {
    const block = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", block, true);
    (window as unknown as { __restoreTurnKeys: () => void }).__restoreTurnKeys = () =>
      window.removeEventListener("keydown", block, true);
  });
  let shifted = false;
  for (const width of [390, 420, 500, 600]) {
    const before = await scope(page);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await markPaginationEpoch(page);
    await page.setViewportSize({ width, height: 800 });
    await waitForRepagination(page);
    const after = await scope(page);
    expect(after.publicationSeq).toBeGreaterThan(before.publicationSeq!);
    expect(after.turnSeq).toBe(before.turnSeq);
    if (after.anchorOffset === before.anchorOffset) continue;
    shifted = true;
    const direction = after.anchorOffset! > before.anchorOffset! ? "next" : "previous";
    // This bounded negative assertion is the regression: the old helper
    // resolved immediately on the reflow-only page-head movement.
    await expect(waitForTurnAcknowledged(page, before, direction, 250)).rejects.toThrow(/Timeout/);
    break;
  }
  expect(shifted, "fixture must exercise a reflow that moves the page head").toBe(true);
  await page.evaluate(() =>
    (window as unknown as { __restoreTurnKeys: () => void }).__restoreTurnKeys(),
  );
  await recordPageAtKeyPress(page);
  await page.keyboard.press("ArrowRight");
  await page.setViewportSize({ width: 430, height: 810 });
  await expectTurnReached(page);
});

test("a turn into the next window survives a resize that lands while it loads (#298)", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Table of contents" }).click();
  await page.getByRole("link", { name: "Stage 320", exact: true }).click();
  await expect(page.locator('.page-fragment [data-block-index="320"]')).toBeVisible();
  await waitForPaginationSettled(page);
  await recordPageAtKeyPress(page);
  // Hold measurement: each new height still lays the loaded window out again,
  // while the new widths and the next window wait for the release.
  await page.evaluate(() => {
    const ready = document.fonts.ready;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    Object.defineProperty(document.fonts, "ready", {
      configurable: true,
      get: () => gate.then(() => ready),
    });
    (window as unknown as { __releaseMeasurement: () => void }).__releaseMeasurement = () => {
      Reflect.deleteProperty(document.fonts, "ready");
      release();
    };
  });
  await markPaginationEpoch(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await waitForRepagination(page);
  await markPaginationEpoch(page);
  await page.keyboard.press("ArrowRight");
  await page.setViewportSize({ width: 430, height: 810 });
  await waitForRepagination(page);
  const pressed = await page.evaluate(
    () => (window as unknown as { __atKeyPress: { lastPage: boolean } }).__atKeyPress,
  );
  expect(pressed.lastPage, "Next must have to load the next window").toBe(true);
  await page.evaluate(() =>
    (window as unknown as { __releaseMeasurement: () => void }).__releaseMeasurement(),
  );
  await expectTurnReached(page);
  // The page may have grown to include that text without its head moving.
  // Shrinking it again must follow the text, not fall back to the old head.
  await markPaginationEpoch(page);
  await page.setViewportSize({ width: 340, height: 560 });
  await waitForRepagination(page);
  await expectTurnReached(page);
});

test("font, viewport, and mode changes preserve a distant passage", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Table of contents" }).click();
  await page.getByRole("link", { name: "Stage 320", exact: true }).click();
  await expect(page.locator('.page-fragment [data-block-index="320"]')).toBeVisible();
  await waitForPaginationSettled(page);
  // CONTROLLED LEGITIMATE REFLOW (issue #254): the acknowledgment contract
  // must stay green for a reflow — the reflow publishes a NEW acknowledged
  // publication (a strictly greater sequence than this pre-reflow read)
  // while the canonical passage is PRESERVED (PAGE-06/D4-11): page numbers
  // and page boundaries may move; the window keeps covering the passage.
  // This is the reflow-green leg of the mutation protocol documented in the
  // walk cell above.
  const beforeReflow = await scope(page);
  await markPaginationEpoch(page);
  // Hold the font gate, not a guessed sleep: the visible DOM may reflow
  // before replacement measurements exist. That must not become a fallback.
  await page.evaluate(() => {
    const ready = document.fonts.ready;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const w = window as unknown as {
      __measurementWaiting?: boolean;
      __releaseMeasurement?: () => void;
    };
    Object.defineProperty(document.fonts, "ready", {
      configurable: true,
      get() {
        w.__measurementWaiting = true;
        return gate.then(() => ready);
      },
    });
    w.__releaseMeasurement = () => {
      Reflect.deleteProperty(document.fonts, "ready");
      release();
    };
  });
  await page.getByRole("button", { name: "Reading settings" }).click();
  const slider = page.getByRole("slider", { name: "Text size" });
  await slider.focus();
  await slider.press("End");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForFunction(
    () => (window as unknown as { __measurementWaiting: boolean }).__measurementWaiting,
  );
  await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __releaseMeasurement: () => void }).__releaseMeasurement(),
  );
  await waitForRepagination(page);
  // The reflow's own acknowledgment + canonical preservation (issue #254):
  // a NEW publication committed, and the passage's source window is
  // unchanged — asserted on the scope's bounds and the anchor coordinate,
  // never on a page number.
  const afterReflow = await scope(page);
  expect(afterReflow.publicationSeq).toBeGreaterThan(beforeReflow.publicationSeq!);
  expect(afterReflow.scope.startBlock).toBe(beforeReflow.scope.startBlock);
  expect(afterReflow.scope.endBlock).toBe(beforeReflow.scope.endBlock);
  // The canonical anchor still names a passage INSIDE the same source
  // window (the anchor is the page's start offset; page boundaries moved,
  // the window bounds did not). The window range uses the SHARED coordinate
  // definitions (windowGlobalStart/End — REUSE, never a fork of the
  // arithmetic).
  const windowStart = windowGlobalStart(article, afterReflow.scope);
  const windowEnd = windowGlobalEnd(article, afterReflow.scope);
  expect(afterReflow.anchorOffset).toBeGreaterThanOrEqual(windowStart);
  expect(afterReflow.anchorOffset).toBeLessThan(windowEnd);
  // A heading can share its page with the tail of the PRECEDING paragraph.
  // Mode restoration preserves that page's passage, not an assumed heading.
  const firstBlock = await page
    .locator(".page-fragment [data-block-index]")
    .first()
    .getAttribute("data-block-index");
  await page.getByRole("button", { name: "Paginated reading", pressed: true }).click();
  await expect(
    page.getByRole("button", { name: "Paginated reading", pressed: false }),
  ).toBeVisible();
  await expect(
    page.locator(`.article-body:not(.paginated-surface) [data-block-index="${firstBlock}"]`),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Paginated reading", pressed: false }).click();
  await expect(page.locator('.page-fragment [data-block-index="320"]')).toBeVisible();
  await waitForPaginationSettled(page);
  expect((await scope(page)).scope.startBlock).toBeGreaterThan(0);
  await expect(page.locator(".pagination-fallback-banner")).toHaveCount(0);
});

test("TOC jumps load a distant window and only the true work end offers completion", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Table of contents" }).click();
  await page.getByRole("link", { name: "Stage 639", exact: true }).click();
  await expect(page.locator('.page-fragment [data-block-index="639"]')).toBeVisible();
  await expect
    .poll(async () => page.evaluate(() => document.activeElement?.textContent))
    .toBe("Stage 639");
  await waitForPaginationSettled(page);
  await expect(page.getByRole("button", { name: "Mark read and close" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page", exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
