// tests/e2e/annotations/_fixtures.ts
// Phase 5 Plan 05-05 — shared e2e helpers for the annotation corpus matrix.
//
// Reuses (IMPORTS) the 6-fixture corpus + TypographyVariant type from the
// existing pagination matrix — does NOT fork the FIXTURES list (Plan 04-02
// precedent confirmed the corpus is the single source of truth for cross-
// phase e2e). The selection path goes through the 1:1 [data-block-index]
// ↔ article.blocks mapping (Plan 04-06) so capture works in BOTH reading
// modes against the same D-05 grapheme substrate.
//
// Coverage: every helper is mode-agnostic — it queries the VISIBLE reading
// surface (the live `.page-fragment` in paginated mode, the live
// `.article-body` in scrolling mode) and NEVER the always-mounted hidden
// `.article-body-measurement` (Plan 04-08 — user-select:none so a reader
// never accidentally selects invisible text; D5-08).
//
// Harness copied from tests/e2e/pagination/mode-switch-anchor.spec.ts:
//   - PIXEL_SVG image-stub (figure load does not race selection capture)
//   - IndexedDB deleteDatabase wipe (deterministic first-run state)
//   - hash-route navigation + h1-visible sentinel
import type { Page, Locator } from "@playwright/test";
import { expect } from "@playwright/test";

// REUSE — the corpus is the single source of truth (Plan 04-02 precedent).
// TypographyVariant is shared across the calibration + pagination + annotation
// harnesses via this import.
import { FIXTURES } from "../pagination/fixtures-matrix";
import type { TypographyVariant } from "../calibration/fixtures-matrix";
import { BASE } from "../_base";
export { BASE };

export { FIXTURES };
export type { TypographyVariant };

/** 1×1 SVG image stub so figure loads don't race selection/pagination. */
export const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

/**
 * Issue #163 harness hygiene — the settings mirror SURVIVES any Dexie wipe
 * (Pitfall 1: localStorage outlives IndexedDB). A test that toggles "Open
 * after adding" (or any preference) would otherwise leak the mirrored
 * value into every later test on this worker. ONE home for the clear (the
 * wipeDatabase + prepareFreshPage helpers share it) so the contract can't
 * drift: every wipe starts from the first-run baseline (schema defaults).
 * Best-effort by contract — a blocked mirror only changes the preference
 * baseline.
 */
export async function clearSettingsMirror(page: Page): Promise<void> {
  await page.evaluate(() => {
    try {
      localStorage.removeItem("lem-settings-mirror-v1");
    } catch {
      /* best-effort */
    }
  });
}

/**
 * Wipe the IndexedDB stores so each test starts from a deterministic
 * first-run state (mirrors the pagination harness discipline). Call from
 * test.beforeEach.
 */
export async function wipeDatabase(page: Page): Promise<void> {
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
  await page.goto(`${BASE}/`);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("lem-reader");
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
  await clearSettingsMirror(page);
}

/**
 * Issue #174 honest-failure harness (call BEFORE the test's first app
 * navigation): install, on every subsequent navigation, a one-shot sabotage
 * around `IDBObjectStore.prototype.delete` that ABORTS the surrounding
 * transaction once armed. Everything above the final IDB write runs
 * UNMODIFIED — the real Dexie transaction rejects, the real deleteHighlight
 * seam rethrows, and the honest-failure surfaces (rollback, StorageBanner
 * routing, the inline copy / page announcement) are driven end-to-end.
 * Armed per-shot from the live page via failNextHighlightDelete. The app's
 * own writes never call .delete() during seeding (puts/clears), so the
 * wrapper is inert until armed. The abort is queued as a MICROTASK: a
 * single-request transaction auto-commits before a setTimeout task can run,
 * but a microtask abort lands first and errors the request exactly as a
 * real storage failure would (AbortError — the same reject path a
 * QuotaExceededError takes).
 */
export async function installHighlightDeleteSabotage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.delete;
    let armed = false;
    (window as unknown as Record<string, unknown>).__failNextHighlightDelete = () => {
      armed = true;
    };
    IDBObjectStore.prototype.delete = function (...keys: unknown[]) {
      const request = original.apply(this, keys as [IDBValidKey]);
      if (armed && this.name === "highlights") {
        armed = false;
        const tx = this.transaction;
        void Promise.resolve().then(() => {
          try {
            tx.abort();
          } catch {
            /* already settled — nothing to sabotage */
          }
        });
      }
      return request;
    };
  });
}

/** Arm the installed sabotage: the NEXT IndexedDB delete aborts its transaction (once). */
export async function failNextHighlightDelete(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __failNextHighlightDelete?: () => void }).__failNextHighlightDelete?.();
  });
}

/**
 * Issue #177 honest-failure harness (the installHighlightDeleteSabotage
 * twin, aimed at NOTE WRITES): install, on every subsequent navigation, a
 * one-shot sabotage around `IDBObjectStore.prototype.put` that aborts the
 * surrounding transaction once armed — but ONLY for the `notes` object
 * store (highlight/reading-position/settings puts run unmodified, so
 * creating the highlight itself still works). Everything above the final
 * IDB write runs UNMODIFIED: the real Dexie put rejects, the real
 * commitNoteSave seam classifies the failure, and the editor's honest
 * keep-open + Retry surfaces are driven end-to-end. Armed per-shot from the
 * live page via failNextNoteSave. The abort queues as a MICROTASK (the
 * delete sabotage's reasoning — a single-request transaction auto-commits
 * before a setTimeout task can run).
 */
export async function installNoteSaveSabotage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.put;
    let armed = false;
    (window as unknown as Record<string, unknown>).__failNextNoteSave = () => {
      armed = true;
    };
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      const request = original.call(this, value, key);
      if (armed && this.name === "notes") {
        armed = false;
        const tx = this.transaction;
        void Promise.resolve().then(() => {
          try {
            tx.abort();
          } catch {
            /* already settled — nothing to sabotage */
          }
        });
      }
      return request;
    };
  });
}

/**
 * Keep a store busy with a real transaction, so the app's own reads and writes
 * of it queue behind that one, as on a slow device. Hold one store at a time.
 * Returns the function that lets them through.
 */
export async function holdStore(
  page: Page,
  name: "highlights" | "location",
): Promise<() => Promise<void>> {
  await page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lem-reader");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const store = db.transaction(name, "readwrite").objectStore(name);
    let held = true;
    (window as unknown as Record<string, unknown>).__releaseHeldStore = () => {
      held = false;
    };
    await new Promise<void>((resolve) => {
      // A transaction stays open for as long as it has another request.
      const keepOpen = () => {
        store.count().onsuccess = () => {
          resolve();
          if (held) keepOpen();
          else db.close();
        };
      };
      keepOpen();
    });
  }, name);
  return () =>
    page.evaluate(() => {
      (window as unknown as { __releaseHeldStore: () => void }).__releaseHeldStore();
    });
}

/** Issue #309 — hold up highlight saves. */
export const holdHighlightSaves = (page: Page) => holdStore(page, "highlights");

/** Arm the installed sabotage: the NEXT IndexedDB put on the notes store aborts its transaction (once). */
export async function failNextNoteSave(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __failNextNoteSave?: () => void }).__failNextNoteSave?.();
  });
}

/**
 * Count the persisted note rows for a highlight id (the delete-confirm
 * spec's Dexie-proof probe) — the persistence truth the save-reliability
 * cells assert against.
 */
export async function noteRowCountFor(page: Page, highlightId: string): Promise<number> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lem-reader");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction("notes", "readonly");
      const req = tx.objectStore("notes").index("highlightId").count(IDBKeyRange.only(id));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }, highlightId);
}

/**
 * Issue #178 — count the persisted recovery-draft rows for a highlight id
 * (the noteDrafts store's primary key IS the highlightId). The persistence
 * truth behind the recovery cells: a draft exists while a note edit is
 * pending, and is gone after a landed save or a confirmed deletion.
 */
export async function noteDraftRowCountFor(page: Page, highlightId: string): Promise<number> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lem-reader");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction("noteDrafts", "readonly");
      const req = tx.objectStore("noteDrafts").count(IDBKeyRange.only(id));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }, highlightId);
}

/**
 * Issue #178 — read the persisted recovery-draft text for a highlight id
 * (null when absent). Lets the interruption cells verify WHICH writing the
 * draft holds.
 */
export async function noteDraftTextFor(page: Page, highlightId: string): Promise<string | null> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("lem-reader");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction("noteDrafts", "readonly");
      const req = tx.objectStore("noteDrafts").get(IDBKeyRange.only(id));
      req.onsuccess = () => resolve((req.result as { text: string } | null)?.text ?? null);
      req.onerror = () => reject(req.error);
    });
  }, highlightId);
}

/** The two reading modes the corpus matrix iterates. */
export type ReadingMode = "paginated" | "scrolling";

/**
 * Open a fixture article and wait for the reading surface to be mounted +
 * the visible blocks to be selectable.
 *
 * In paginated mode we additionally wait for the pagination engine's DEV
 * hook (`window.__lemPagination`) so subsequent page turns + highlight
 * rendering are stable (mirrors the pagination specs' waitForPagination).
 */
export async function openArticle(page: Page, fixtureId: string): Promise<void> {
  await page.goto(`${BASE}/#/article/${fixtureId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Wait for a visible (selectable) block to mount in EITHER mode.
  await page.waitForFunction(
    () => {
      // The visible reading surface — NOT the always-mounted hidden
      // measurement body (Plan 04-08). In paginated mode this is the live
      // .page-fragment; in scrolling mode the live .article-body.
      const visible =
        document.querySelector(".page-fragment [data-block-index]") ??
        document.querySelector(".article-body:not(.article-body-measurement) [data-block-index]");
      return !!visible;
    },
    undefined,
    { timeout: 10_000 },
  );
  // In paginated mode, also wait for the engine to commit so the toolbar +
  // capture path don't race an in-flight repagination (mirrors
  // mode-switch-anchor.spec.ts waitForPagination).
  await page.waitForFunction(
    () => (window as unknown as Record<string, unknown>).__lemPagination !== undefined,
    undefined,
    { timeout: 10_000 },
  );
  await waitForReadingSurface(page);
}

/** Wait for fonts, the active DOM surface, and its deferred overflow check.
 * (Exported for the epub-intake open helpers — the mode-aware post-open
 * settle, one home: fonts + live surface + the paginated overflow flag.) */
export async function waitForReadingSurface(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const scrolling = (await modeToggle(page).getAttribute("aria-pressed")) === "false";
  // Issue #185 round 6 review: the <article> element carries
  // `article-body` in BOTH modes (paginated adds `paginated-surface`), so
  // the scrolling locator must exclude the paginated surface — otherwise
  // the wait can pass on a still-paginated view whose page-fragment blocks
  // are visible descendants of the same element.
  await expect(
    page.locator(
      scrolling
        ? ".article-body:not(.article-body-measurement):not(.paginated-surface)"
        : ".page-fragment",
    ),
  ).toBeVisible();
  if (!scrolling) {
    await page.waitForFunction(
      () =>
        (window as unknown as { __lemPagination?: { overflowSettled?: boolean } }).__lemPagination
          ?.overflowSettled === true,
    );
    // Issue #205: the page is mounted under a cover (page turns hidden) until
    // the chapter is prepared; the reader is usable once the cover lifts.
    await expect(page.locator(".reader-cover")).toHaveCount(0, { timeout: 15_000 });
  }
}

/**
 * Apply `document.body.style.zoom` from a settled paginated surface and wait
 * for the reader to finish laying out at that zoom, before any interaction.
 *
 * A zoom change repaginates asynchronously, a few hundred ms later. That pass
 * either commits new pages or, when content can no longer be divided at the
 * zoomed geometry, publishes a terminal fallback, and the session flips to
 * scrolling. That unmounts the paginated surface and every mark in it.
 * Interacting before it lands races that swap: focus restored to a mark is
 * lost when the mark is replaced. Body zoom is engine-variable, so this waits
 * for whichever outcome the engine produces: any publication NEWER than the
 * pre-zoom one that is either settled "ok" or "fallback". It never assumes
 * which, and never sleeps. An engine that ignores the zoom entirely publishes
 * nothing and times out, which is a visible signal rather than a silent pass.
 */
export async function zoomBodyAndSettle(page: Page, zoom: string): Promise<void> {
  const before = await page.evaluate(
    () =>
      (window as unknown as { __lemPagination?: { publicationSeq?: number } }).__lemPagination
        ?.publicationSeq,
  );
  if (typeof before !== "number") {
    throw new Error(
      "zoomBodyAndSettle: no pre-zoom publicationSeq — call it on a settled paginated surface (after openArticle)",
    );
  }
  await page.evaluate((z) => {
    document.body.style.zoom = z;
  }, zoom);
  const outcome = await (
    await page.waitForFunction((seq) => {
      const dev = (window as unknown as Record<string, unknown>).__lemPagination as
        { publicationSeq?: number; status?: string; overflowSettled?: boolean } | undefined;
      if (!dev || typeof dev.publicationSeq !== "number" || dev.publicationSeq <= seq) return false;
      if (dev.status === "fallback") return "fallback";
      return dev.status === "ok" && dev.overflowSettled === true ? "ok" : false;
    }, before)
  ).jsonValue();
  if (outcome === "fallback") {
    // The fallback publication precedes the session flip; wait for the
    // scrolling body that replaces the paginated surface.
    await expect(
      page.locator(".article-body:not(.article-body-measurement):not(.paginated-surface)"),
    ).toBeVisible();
  }
}

/**
 * Query the visible reading surface (the live .page-fragment in paginated
 * mode, the live .article-body in scrolling mode). Excludes the always-
 * mounted hidden measurement body (Plan 04-08).
 */
export function visibleReadingSurface(page: Page): Locator {
  // .page-fragment is only mounted in paginated mode; .article-body (NOT
  // .article-body-measurement) is the scrolling surface. Both can be
  // queried; first-match wins per mode.
  return page.locator(".page-fragment, .article-body:not(.article-body-measurement)").first();
}

/**
 * Resolve the visible block element with a given data-block-index. Returns
 * a Playwright Locator for the visible (selectable) block — used by the
 * selection helpers + assert helpers so they all share the 1:1 mapping.
 *
 * Filters out the always-mounted hidden measurement body's matching block
 * (Plan 04-08 — it carries the same data-block-index for measurement but is
 * user-select:none + aria-hidden, never the selection target). Uses the
 * CSS Selectors Level 4 `:not(.ancestor *)` form so a block is matched
 * only when it is NOT a descendant of `.article-body-measurement`.
 */
export function visibleBlock(page: Page, blockIndex: number): Locator {
  return page
    .locator(
      `[data-block-index="${blockIndex}"]:not(.article-body-measurement [data-block-index="${blockIndex}"])`,
    )
    .first();
}

/**
 * Select a grapheme range inside a visible block via a synthetic DOM Range.
 *
 * Sets window.getSelection() to a Range spanning
 * [startOffset, endOffset) inside the block. The block's text may be split
 * across multiple text nodes by inline marks (link/code/strong/em per D-04),
 * so we walk the text nodes, resolve (startNode, startOffsetInNode) +
 * (endNode, endOffsetInNode) separately, then build a cross-node Range
 * (the DOM Range API supports this natively).
 *
 * The cross-engine selection path (Pitfall 2: never use Selection.toString()
 * — it varies by engine; we drive the Range directly).
 *
 * Returns true if the selection was set; false if the block/offsets were
 * out of range (the caller treats that as a test setup failure, not a
 * silent skip).
 */
export async function selectRangeInBlock(
  page: Page,
  blockIndex: number,
  startOffset: number,
  endOffset: number,
): Promise<boolean> {
  return page.evaluate(
    ({ blockIndex, startOffset, endOffset }) => {
      // Find the visible block. The hidden measurement body is excluded.
      const candidates = Array.from(
        document.querySelectorAll(`[data-block-index="${blockIndex}"]`),
      );
      const visibleBlock = candidates.find((el) => {
        const measurement = el.closest(".article-body-measurement");
        return measurement === null;
      });
      if (!visibleBlock) return false;
      // Walk text nodes, accumulating length to find the start + end anchors.
      const walker = document.createTreeWalker(visibleBlock, NodeFilter.SHOW_TEXT);
      const texts: { node: Text; start: number; end: number }[] = [];
      let cursor = 0;
      let n = walker.nextNode() as Text | null;
      while (n) {
        const len = n.nodeValue?.length ?? 0;
        texts.push({ node: n, start: cursor, end: cursor + len });
        cursor += len;
        n = walker.nextNode() as Text | null;
      }
      if (texts.length === 0) return false;
      const totalLen = texts[texts.length - 1]!.end;
      if (endOffset > totalLen || startOffset >= endOffset) return false;
      // Resolve the start anchor.
      const startHit = texts.find((t) => startOffset >= t.start && startOffset < t.end);
      const startAnchor = (startHit ?? texts[0])!;
      const startLocal = startHit ? startOffset - startHit.start : 0;
      // Resolve the end anchor.
      const endHit = texts.find((t) => endOffset > t.start && endOffset <= t.end);
      const endAnchor = (endHit ?? texts[texts.length - 1])!;
      const endLocal = endHit ? endOffset - endHit.start : endAnchor.end - endAnchor.start;
      if (endLocal <= 0) return false;
      try {
        const range = document.createRange();
        range.setStart(startAnchor.node, startLocal);
        range.setEnd(endAnchor.node, endLocal);
        const sel = window.getSelection();
        if (!sel) return false;
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      } catch {
        return false;
      }
    },
    { blockIndex, startOffset, endOffset },
  );
}

/**
 * Find the first visible block index whose total text length is >= minChars,
 * EXCLUDING the given indices (so successive calls pick disjoint blocks).
 */
export async function findFirstBlockWithTextAsync(
  page: Page,
  exclude: number[],
  minChars = 24,
): Promise<number> {
  return page.evaluate(
    ({ exclude, min }) => {
      const blocks = Array.from(
        document.querySelectorAll(
          "[data-block-index]:not(.article-body-measurement [data-block-index])",
        ),
      );
      for (const el of blocks) {
        const block = el!;
        const idx = Number(block.getAttribute("data-block-index"));
        if (
          !exclude.includes(idx) &&
          !Number.isNaN(idx) &&
          (block.textContent?.length ?? 0) >= min
        ) {
          return idx;
        }
      }
      return -1;
    },
    { exclude, min: minChars },
  );
}

/**
 * Find the first visible block index whose total text length is >= minChars.
 * Used by specs that need a known-good capture target without hard-coding a
 * block index that may vary across fixtures or paginated page fragments.
 */
export async function findFirstBlockWithText(page: Page, minChars = 24): Promise<number> {
  return findFirstBlockWithTextAsync(page, [], minChars);
}

/**
 * Drive a real Shift+arrow keyboard selection inside a block (the A11Y-01
 * keyboard-capture path). Focuses the block, then extends the selection via
 * Shift+Right arrow N times. Used by keyboard-shortcuts.spec.ts to prove
 * H/N work on a keyboard-driven selection (not only a mouse one).
 */
export async function selectViaKeyboard(
  page: Page,
  blockIndex: number,
  arrowPresses: number,
): Promise<void> {
  const block = visibleBlock(page, blockIndex);
  await block.focus();
  // Move the caret to the start of the block's first text node.
  await block.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode() as Text | null;
    if (!first) return;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(first, 0);
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  for (let i = 0; i < arrowPresses; i++) {
    await page.keyboard.press("Shift+ArrowRight");
  }
  // The selectionchange listener in ArticleView is rAF-throttled; settle so
  // the toolbar mounts before the caller asserts on it.
  await page.waitForTimeout(150);
}

/** A window too narrow to dock Highlights and notes beside the text (ADR
 *  0025), so its button opens the modal sheet. For specs about the sheet. */
export const SHEET_VIEWPORT = { width: 1000, height: 720 };

/**
 * The drawer-trigger button in the slim header (D5-09). aria-label is
 * "Highlights and notes" (or "Highlights and notes, N" when N>0).
 */
export function drawerTrigger(page: Page): Locator {
  return page.getByRole("button", { name: /^Highlights and notes/ });
}

/**
 * The mode-toggle button (M shortcut target). Its name is the stable
 * "Paginated reading"; the mode rides aria-pressed (true = paginated).
 */
export function modeToggle(page: Page): Locator {
  return page.getByRole("button", { name: "Paginated reading" });
}

/** Switch reading mode via the M shortcut + wait for the swap to commit.
 *
 * Issue #185 round 5: the deliberate 400ms settings-save debounce (app
 * behavior, unchanged) used to be covered by a guessed 400ms sleep — a
 * starved runner could race past it and lose the mode on reload. The swap
 * is now observed in the persisted record itself: the poll returns the
 * moment the debounced write lands the new readingMode in Dexie (quiet:
 * ~400ms, same as before; contended: as long as the write actually takes,
 * bounded at 10s). Specs that test the debounce's TIMING as their subject
 * keep their own fixed waits — this helper only navigates. */
export async function switchMode(page: Page): Promise<void> {
  const before = await modeToggle(page).getAttribute("aria-pressed");
  await page.keyboard.press("m");
  await expect(modeToggle(page)).not.toHaveAttribute("aria-pressed", before ?? "");
  const after = await modeToggle(page).getAttribute("aria-pressed");
  const targetMode = after === "false" ? "scrolling" : "paginated";
  await expect
    .poll(
      () =>
        page.evaluate(async (want) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open("lem-reader");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            const row = await new Promise<unknown>((resolve, reject) => {
              const tx = db.transaction("settings", "readonly");
              const getReq = tx.objectStore("settings").get("reader-prefs");
              getReq.onsuccess = () => resolve(getReq.result);
              getReq.onerror = () => reject(getReq.error);
            });
            const value = (row as { value?: { readingMode?: string } } | undefined)?.value;
            return value?.readingMode === want;
          } finally {
            db.close();
          }
        }, targetMode),
      {
        timeout: 10_000,
        message: `readingMode "${targetMode}" never reached the settings store — the debounced save did not land`,
      },
    )
    .toBe(true);
  await waitForReadingSurface(page);
}

/**
 * Assert the inline highlight `<mark>` rendered for a given highlight id.
 * Optionally checks the .has-note modifier, the .unresolved modifier, and
 * that the aria-label contains a substring (the excerpt).
 */
export async function assertHighlightMark(
  page: Page,
  opts: {
    highlightId?: string;
    excerptSubstring?: string;
    hasNote?: boolean;
    unresolved?: boolean;
  } = {},
): Promise<void> {
  const base = opts.highlightId
    ? page.locator(`mark.highlight[data-highlight-id="${opts.highlightId}"]`)
    : page.locator("mark.highlight");
  await expect(base.first()).toBeVisible();
  if (opts.hasNote) {
    await expect(base.first()).toHaveClass(/has-note/);
  }
  if (opts.unresolved) {
    await expect(base.first()).toHaveClass(/unresolved/);
  }
  if (opts.excerptSubstring) {
    await expect(base.first()).toContainText(opts.excerptSubstring, {
      ignoreCase: true,
    });
  }
}

/**
 * The annotation announce lives in a visually-hidden role=status region in
 * ArticleView (D5-12 / A11Y-08). Concise copy: "Highlight saved." /
 * "Note saved." / "Highlight deleted." / "{N} highlight(s) couldn't be
 * relocated."
 *
 * Returns the current text (may be empty before an announce fires). The
 * caller wraps in expect() with toContainText for the assertion.
 */
export function announcementRegion(page: Page): Locator {
  // The annotation announce region is visually-hidden + role=status + is a
  // sibling of the article-body inside <main>. The settings/progress status
  // regions live elsewhere; the annotation one is rendered by ArticleView
  // specifically. We scope to role=status inside main + the visually-hidden
  // class so we don't collide with the loading/error status card.
  return page.locator("main [role='status'].visually-hidden").first();
}

/**
 * Seed a HighlightRecord directly into Dexie BEFORE opening the article,
 * so the eager batch-resolve on open surfaces it as ambiguous / orphan /
 * confident per the record's quote selector. This is the cleanest path
 * to seed the ANNO-07 cases without any production-only DEV hook — the
 * records are written via the same Dexie table the app reads from.
 *
 * Pass a `quote.exact` that:
 *   - is NOT present in the article → resolveQuoteSelector returns "orphan"
 *   - is present MULTIPLE times → returns "ambiguous" (when prefix/suffix
 *     can't disambiguate)
 *   - is present exactly once → returns "confident" (the same-revision
 *     common case)
 *
 * The position is a nearness hint; for ambiguous/orphan the renderer uses
 * it as the best-effort vicinity (D5-04).
 */
export async function seedHighlightRecord(
  page: Page,
  record: {
    id: string;
    articleId: string;
    revision: number;
    position: { start: number; end: number };
    quote: { prefix: string; exact: string; suffix: string };
    createdAt?: string;
  },
): Promise<void> {
  await page.evaluate(async (rec) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("highlights", "readwrite");
    const store = tx.objectStore("highlights");
    store.put({
      schemaVersion: 1,
      id: rec.id,
      articleId: rec.articleId,
      revision: rec.revision,
      position: rec.position,
      quote: rec.quote,
      createdAt: rec.createdAt ?? new Date().toISOString(),
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, record);
}

/**
 * Seed a NoteRecord directly into Dexie BEFORE opening the article.
 * Pair with seedHighlightRecord so the eager batch-resolve attaches the
 * note to the resolved highlight (1:1 via highlightId).
 */
export async function seedNoteRecord(
  page: Page,
  record: { id: string; highlightId: string; text: string; updatedAt?: string },
): Promise<void> {
  await page.evaluate(async (rec) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("notes", "readwrite");
    const store = tx.objectStore("notes");
    store.put({
      schemaVersion: 1,
      id: rec.id,
      highlightId: rec.highlightId,
      text: rec.text,
      updatedAt: rec.updatedAt ?? new Date().toISOString(),
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, record);
}

/**
 * Count the highlights persisted in Dexie for an article (verifies the
 * STATE-03 reload path + cascade-delete). Reads all rows and filters by
 * articleId — the highlights store's indexes are `id` + the compound
 * `[articleId+revision]` (db.ts L89), so a standalone articleId index is
 * not available; a full scan is the simplest cross-engine-safe path.
 */
export async function countHighlightsInDexie(page: Page, articleId: string): Promise<number> {
  return page.evaluate(async (aid) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("lem-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return new Promise<number>((resolve, reject) => {
      const tx = db.transaction("highlights", "readonly");
      const store = tx.objectStore("highlights");
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = req.result as Array<{ articleId: string }>;
        resolve(rows.filter((r) => r.articleId === aid).length);
      };
      req.onerror = () => reject(req.error);
    });
  }, articleId);
}

// ── Plan 13-06 repair (post-merge follow-up): the walk-pages helpers ─────────
// The 13-04 Option A page-1 budget (viewport − firstPageReservedPx, the
// article-top metadata spot's sanctioned seat) legitimately shrinks page 1's
// content capacity — page 1 of a default-viewport essay now carries a single
// long paragraph, not the pre-13-04 multi-block spread. Specs that need a
// SECOND disjoint block, a rarer block kind, or two consecutive text blocks
// WALK PAGES until the wanted geometry is on the visible fragment (the
// technical-post walk-pages precedent in capture-highlight.spec.ts,
// promoted here per D13-09) instead of assuming page-1 content distribution.

/**
 * Resolve the total page count from the DEV-only window.__lemPagination
 * hook. Returns 0 when the hook is not yet populated (the caller treats
 * 0 as "no pages yet").
 */
export async function totalPages(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __lemPagination?: { pagesLength: number } }).__lemPagination
        ?.pagesLength ?? 0,
  );
}

/**
 * Resolve the current 0-based page index from window.__lemPagination.
 * Returns 0 when the hook is not yet populated.
 */
export async function currentPageIdx(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __lemPagination?: { currentPageIdx: number } }).__lemPagination
        ?.currentPageIdx ?? 0,
  );
}

/**
 * Navigate to the given 0-based page index in paginated mode via the same
 * PageDown / PageUp keyboard bundle the reader uses. Synchronizes consecutive
 * presses by observing the committed page index before the next press.
 */
export async function turnToPage(
  page: import("@playwright/test").Page,
  target: number,
): Promise<void> {
  let cur = await currentPageIdx(page);
  while (cur < target) {
    await page.keyboard.press("PageDown");
    await expect
      .poll(() => currentPageIdx(page))
      .toBe(Math.min(cur + 1, (await totalPages(page)) - 1));
    await waitForReadingSurface(page);
    cur = await currentPageIdx(page);
    // Defensive — stop if the engine reached the last page without matching.
    if (cur + 1 >= (await totalPages(page)) && cur < target) break;
  }
  while (cur > target) {
    await page.keyboard.press("PageUp");
    await expect.poll(() => currentPageIdx(page)).toBe(cur - 1);
    await waitForReadingSurface(page);
    cur = await currentPageIdx(page);
  }
}

/**
 * Find the first visible block index with >= minChars text that is NOT in
 * `exclude`, WALKING PAGES forward from the current one until a page's
 * visible fragment carries a match (the D13-09 walk-pages precedent —
 * under the Option A page-1 budget, disjoint/rarer blocks legitimately
 * live on later pages). Returns the block index and the 0-based page it
 * was found on so callers can turn back to assert marks rendered there;
 * { blockIndex: -1, pageIndex: -1 } when no page carries a match.
 */
export async function findDisjointBlockWalkingPages(
  page: import("@playwright/test").Page,
  exclude: number[],
  minChars = 24,
): Promise<{ blockIndex: number; pageIndex: number }> {
  const total = await totalPages(page);
  const start = await currentPageIdx(page);
  for (let target = start; target < total; target++) {
    await turnToPage(page, target);
    const idx = await page.evaluate(
      ({ exclude, min }) => {
        const blocks = Array.from(
          document.querySelectorAll(
            "[data-block-index]:not(.article-body-measurement [data-block-index])",
          ),
        );
        for (const el of blocks) {
          const i = Number(el!.getAttribute("data-block-index"));
          if (!exclude.includes(i) && !Number.isNaN(i) && (el!.textContent?.length ?? 0) >= min) {
            return i;
          }
        }
        return -1;
      },
      { exclude, min: minChars },
    );
    if (idx !== -1) return { blockIndex: idx, pageIndex: target };
  }
  return { blockIndex: -1, pageIndex: -1 };
}

// ── Phase 19 (Plan 19-05): cross-block span selection helper ──────────────────
// The Task 2 durability/atomicity cells need the same cross-block Range the
// eligibility matrix drives. Homed HERE (the shared harness) so the five
// strengthened specs import one implementation instead of forking five
// copies (the REUSE-DO-NOT-FORK discipline; selectRangeInBlock's two-block
// generalization). Endpoint offsets are CHARACTER offsets into the endpoint
// scope's concatenated text nodes; `li` narrows the scope to the block's
// li[li] descendant in document order (nested items included). Both scopes
// scrollIntoView FIRST — the toolbar is position:fixed off the selection's
// viewport rect, so an off-screen selection mounts an unclickable toolbar.

/** One endpoint of a cross-block span selection. */
export interface BlockPoint {
  /** The top-level block index (data-block-index). */
  blockIndex: number;
  /** CHARACTER offset into the scope's concatenated text-node text. */
  offset: number;
  /** Optional: narrow the scope to blockEl.querySelectorAll("li")[li]. */
  li?: number;
}

/**
 * Select a cross-block span via a native selection between two block
 * points (forward anchor→focus order). Returns false when an endpoint
 * could not be placed (callers treat that as setup failure, never a skip).
 */
export async function selectRangeBetweenBlocks(
  page: import("@playwright/test").Page,
  a: BlockPoint,
  b: BlockPoint,
): Promise<boolean> {
  return page.evaluate(
    ({ a, b }) => {
      const scopeFor = (ep: { blockIndex: number; li?: number }): HTMLElement | null => {
        const candidates = Array.from(
          document.querySelectorAll(`[data-block-index="${ep.blockIndex}"]`),
        );
        const blockEl = candidates.find(
          (c) => (c as HTMLElement).closest(".article-body-measurement") === null,
        );
        if (!blockEl) return null;
        if (ep.li !== undefined) {
          const li = blockEl.querySelectorAll("li")[ep.li];
          if (!li) return null;
          return li as HTMLElement;
        }
        return blockEl as HTMLElement;
      };
      const resolvePoint = (
        scope: HTMLElement,
        ep: { offset: number },
      ): { node: Text; offset: number } | null => {
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        const texts: { node: Text; start: number; end: number }[] = [];
        let cursor = 0;
        let n = walker.nextNode() as Text | null;
        while (n) {
          const len = n.nodeValue?.length ?? 0;
          texts.push({ node: n, start: cursor, end: cursor + len });
          cursor += len;
          n = walker.nextNode() as Text | null;
        }
        if (texts.length === 0) return null;
        const hit =
          texts.find((t) => ep.offset >= t.start && ep.offset < t.end) ?? texts[texts.length - 1]!;
        const local = Math.max(0, Math.min(ep.offset - hit.start, hit.end - hit.start));
        return { node: hit.node, offset: local };
      };
      const scopeA = scopeFor(a);
      const scopeB = scopeFor(b);
      if (!scopeA || !scopeB) return false;
      // Keep the position:fixed toolbar clickable for mid-article spans.
      scopeA.scrollIntoView({ block: "center" });
      scopeB.scrollIntoView({ block: "center" });
      const pa = resolvePoint(scopeA, a);
      const pb = resolvePoint(scopeB, b);
      if (!pa || !pb) return false;
      const sel = window.getSelection();
      if (!sel) return false;
      sel.setBaseAndExtent(pa.node, pa.offset, pb.node, pb.offset);
      return sel.rangeCount > 0 && !sel.isCollapsed;
    },
    { a, b },
  );
}

/**
 * Read the textContent of every visible mark sharing a highlight id, in
 * document order (the span-extent snapshot the durability cells compare
 * before/after a relayout or a note edit). Excludes nothing — marks render
 * only on visible surfaces (the measurement body is fed highlights: []).
 */
export async function markTextsForHighlight(
  page: import("@playwright/test").Page,
  highlightId: string,
): Promise<string[]> {
  return page.evaluate(
    (id) =>
      Array.from(document.querySelectorAll(`mark.highlight[data-highlight-id="${id}"]`)).map(
        (m) => m.textContent ?? "",
      ),
    highlightId,
  );
}

/**
 * Find two consecutive VISIBLE text blocks and span a selection across them
 * (start at block A's first text char, end 4 chars into block B). Promoted
 * here from span-capture.spec.ts (the D13-09 promotion precedent) so the
 * span-selection setup has ONE home — issue #194's copy spec reuses it for
 * the multi-block paragraph-break cells. Returns the two block indices, or
 * null when the mounted surface carries no consecutive text pair.
 */
export async function spanSelectionAcrossConsecutiveBlocks(
  page: Page,
): Promise<{ aIdx: number; bIdx: number } | null> {
  return page.evaluate(() => {
    const blocks = Array.from(
      document.querySelectorAll(
        ".page-fragment [data-block-index], .article-body:not(.article-body-measurement) [data-block-index]",
      ),
    ).filter((el) => !el.closest(".article-body-measurement"));
    for (let i = 0; i + 1 < blocks.length; i++) {
      const a = blocks[i]!;
      const b = blocks[i + 1]!;
      if ((a.textContent?.length ?? 0) < 4) continue;
      if ((b.textContent?.length ?? 0) < 4) continue;
      const aWalker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      const aNode = aWalker.nextNode() as Text | null;
      const bWalker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      const bNode = bWalker.nextNode() as Text | null;
      if (!aNode || !bNode) continue;
      try {
        const range = document.createRange();
        range.setStart(aNode, 0);
        range.setEnd(bNode, Math.min(4, bNode.nodeValue!.length));
        const sel = window.getSelection();
        if (!sel) return null;
        sel.removeAllRanges();
        sel.addRange(range);
        return {
          aIdx: Number(a.getAttribute("data-block-index")),
          bIdx: Number(b.getAttribute("data-block-index")),
        };
      } catch {
        continue;
      }
    }
    return null;
  });
}

// The compact and expanded annotation views share one native dialog.
export function highlightControls(page: Page): Locator {
  return page.locator("dialog.annotation-panel[open]");
}

/**
 * Pointer-activate a highlight's lightweight controls (click the first
 * visible mark) and wait for the surface to mount. Returns the controls
 * locator.
 */
export async function openHighlightControls(page: Page): Promise<Locator> {
  const mark = page.locator("mark.highlight").first();
  await expect(mark).toBeVisible();
  const controls = highlightControls(page);
  if (!(await controls.isVisible())) await mark.click();
  await expect(controls).toBeVisible();
  return controls;
}

/**
 * Focus or expand the note editor from the annotation panel (the
 * pointer path: mark click → controls → the Add/Edit note action). The
 * button's name depends on note presence; both spellings route here.
 */
export async function openNoteEditorViaControls(page: Page): Promise<void> {
  const controls = await openHighlightControls(page);
  const textarea = noteTextarea(page);
  // A recovered draft (issue #178) loads asynchronously and expands the note
  // after the controls open, which replaces the Add note action. Retry the
  // check-then-click as a unit so that expansion cannot strand the click.
  // Keep each attempt short: the recovered marker lasts only until the
  // restored text saves (800 ms debounce), and callers assert on it.
  await expect(async () => {
    if (await textarea.isVisible()) {
      await textarea.focus();
      return;
    }
    await controls.getByRole("button", { name: "Add note" }).click({ timeout: 200 });
    await expect(textarea).toBeVisible({ timeout: 500 });
  }).toPass({ intervals: [0] });
  await expect(page.locator("dialog#highlight-popover")).toBeVisible();
}

/**
 * The panel footer's icon action (2026-11-25 rework: Copy and Delete are
 * direct icon buttons, no menu). `keyboard` focuses it instead of hovering
 * so callers can activate with Enter/Space.
 */
export async function annotationAction(
  page: Page,
  name: "Copy" | "Delete",
  keyboard = false,
): Promise<Locator> {
  const item = highlightControls(page).getByRole("button", {
    name: `${name} highlight`,
    exact: true,
  });
  await expect(item).toBeVisible();
  if (keyboard) {
    await item.focus();
    await expect(item).toBeFocused();
  }
  return item;
}

/** The note editor's accessible textbox. */
export function noteTextarea(page: Page): Locator {
  return page.getByRole("textbox", { name: "Note", exact: true });
}

/**
 * Sequential focus navigation that reaches buttons on every engine. macOS
 * WebKit follows Safari's default ("Press Tab to highlight each item" off):
 * plain Tab skips buttons and only Option+Tab walks them, so the reference
 * Mac lane presses Alt+Tab there. Every other engine/platform uses plain Tab.
 */
export async function pressTab(page: Page, options: { shift?: boolean } = {}): Promise<void> {
  const macWebKit =
    page.context().browser()?.browserType().name() === "webkit" && process.platform === "darwin";
  await page.keyboard.press(`${options.shift ? "Shift+" : ""}${macWebKit ? "Alt+" : ""}Tab`);
}
