// src/reader/useScrollSave.ts
// First custom React hook in the codebase (STACK.md sanctions hooks over
// Redux/Zustand). Captures the reader's scroll position as a grapheme offset
// over normalizeText(article) (D-05) and persists it via locationStore,
// debounced (~1200ms per 02-RESEARCH Open Question #2) with a bfcache-safe
// dual flush on visibilitychange-hidden + pagehide (Pitfall 4).
//
// Mirror of SettingsContext's persistence discipline (Plan 02-02):
//   - debounced save (prevents a write storm during continuous scroll)
//   - dual-event flush (visibilitychange-hidden is the primary session-end
//     signal; pagehide is the navigation/closure safety net)
//   - the deprecated bfcache-breaking session-end events are FORBIDDEN here
//     (Pitfall 4 — never registered; verified by acceptance-criteria grep)
//   - save failures are routed via the optional onStorageError callback so
//     ArticleView can surface them through the STATE-05 path — reading is
//     NEVER interrupted (T-02-10 mitigation)
//   - Issue #102: every LANDED write follows up with the ONE
//     invalidateLibrarySnapshot() broadcast (the librarySnapshotBus call),
//     so the shell's Read destination re-derives live — in-reader progress
//     and finishes roll the header link without a page reload. The write
//     LANDS first (the .then side); a failed write broadcasts nothing.
//     Issue #204: a write that changed only its location row publishes
//     that row (publishLocationSaved) so the snapshot hooks patch in place
//     instead of reloading the whole library.
//
// Offset computation: walks the rendered block elements in document order,
// finds the topmost visible block (the last whose top edge has scrolled past
// the header line), and reports its starting grapheme offset. This is the
// inverse of findScrollTarget and reuses the SAME per-block rules via
// normalizeElText so the saved offset round-trips with the restored target.
//
// Side-effect hook — returns a stable external-save scheduler (below).
// Mounted by ArticleView with the rendered <article> element.
import { useCallback, useEffect, useRef } from "react";
import type { CanonicalArticle } from "../content/types";
import type { LocationRecord } from "../content/schema";
import { computeTopVisibleOffset, notesRegionTop, queryBlocks } from "./restoreLocation";
import { atScrollBottom, endPinOffset, mainTextEndInView } from "./readingPosition";
import { graphemeLength } from "../content/normalizeText";
import { saveLocation } from "../persistence/locationStore";
import { classifyStorageError } from "../persistence/errors";
// Issue #102 — the write-followup broadcast. The bus module is the
// zero-dependency split (librarySnapshotBus.ts) precisely so a reader-side
// seam can fire the ONE invalidation without importing the snapshot graph
// (the stores, the folds, the grapheme pass) onto the reader's import chain.
import {
  invalidateLibrarySnapshot,
  publishLocationSaved,
} from "../ingestion/library/librarySnapshotBus";
import { isSameText, textStamp } from "../content/sameText";

/** Debounce window for location writes (02-RESEARCH Open Question #2). */
const SAVE_DEBOUNCE_MS = 1200;

/**
 * Phase 18 Plan 18-03 (Pitfall 2 closure — D18-06/UI-SPEC §Auto-Resolved
 * #8): the external offset-source scheduler this hook now RETURNS. The
 * paginated path (ArticleView's handleAnchorChange, fed per page turn by
 * PaginatedSurface's onAnchorChange) shares the scroll path's discipline
 * EXACTLY — same SAVE_DEBOUNCE_MS debounce, same pendingRef stash, same
 * visibilitychange-hidden + pagehide dual flush, same LocationRecord shape
 * {schemaVersion, articleId, revision, graphemeOffset, savedAt}. The
 * saveLocation call-site FAMILY stays singular (this file — rg saveLocation
 * src/ shows calls only here); no Dexie schema/version change (Pitfall 9).
 */
export type ScheduleLocationSave = (graphemeOffset: number) => void;

/**
 * 260908-oht: the hook's return — the debounced external scheduler plus the
 * IMMEDIATE flush-now seam (saveLocationNow). saveLocationNow exists because
 * the unmount cleanup CANCELS pending debounces and nulls pendingRef: a
 * merely-scheduled save is LOST when the caller navigates away (the "Mark
 * read and close" button). Both share the single LocationRecord shape +
 * the flush()-owned saveLocation call site.
 */
export interface UseScrollSaveReturn {
  scheduleLocationSave: ScheduleLocationSave;
  saveLocationNow: ScheduleLocationSave;
}

interface UseScrollSaveOptions {
  /**
   * Invoked when a save fails (STATE-05). When provided, ArticleView wires
   * this to the SettingsContext storage-failure surface so the StorageBanner
   * surfaces location-save failures too (D2-13/T-02-10 mitigation). Optional
   * so the hook stays unit-testable without the provider.
   */
  onStorageError?: (reason: "unavailable" | "corrupt" | "unupgradeable") => void;
  /** A scoped scrolling body's bottom is this canonical boundary, not the
   * whole work's completion pin. Explicit saves remain caller-owned. */
  readingEndOffset?: number;
  /**
   * Spec #66 / issue #57 — the Footnote excursion's hold. While it returns a
   * number, every SCHEDULED save (scroll, page commit, listened progress)
   * persists that offset — the reference the reader followed — instead of
   * where the reader is in the notes. saveLocationNow is held too (review
   * S2); callers that leave the excursion on purpose end it first.
   */
  heldOffset?: () => number | null;
  /**
   * Issue #257 — while it returns true, a window scroll saves nothing: the
   * scroll is a Reading mode switch's own (the surface change, the landing),
   * not the reader's. Scheduled saves from other sources are unaffected.
   */
  holdScrollSave?: () => boolean;
}

/**
 * useScrollSave(article, articleElRef, options?) — schedules a debounced
 * location save on every scroll and flushes pending on
 * visibilitychange-hidden + pagehide. Returns `{ scheduleLocationSave,
 * saveLocationNow }` (both stable): the debounced scheduler so the
 * paginated path (page turns, which fire NO window scroll — the 18-03
 * Pitfall 2 gap) can feed precise per-turn offsets through the SAME
 * debounced save + dual flush, and the synchronous flush-now seam (above).
 * Latest-wins semantics: a scheduled save replaces any pending one
 * (the debounce timer resets), so an initial page-1 commit followed by a
 * restore turn persists only the restored offset.
 *
 * @param article The canonical article (id + revision + lang Drive the key
 *   and the Intl.Segmenter locale; the saved offset is into
 *   normalizeText(article)). Pass `null` during loading — the hook no-ops
 *   (ArticleView must call hooks unconditionally, so the nullable type lets
 *   it call useScrollSave even before the article is ready).
 * @param articleElRef Ref to the rendered <article> element. Used to query
 *   the block elements for offset computation on each scroll.
 * @param options Optional overrides (onStorageError for STATE-05 surfacing).
 */
export function useScrollSave(
  article: CanonicalArticle | null,
  articleElRef: React.RefObject<HTMLElement | null>,
  options?: UseScrollSaveOptions,
): UseScrollSaveReturn {
  // Stash the latest options + article in refs so the listener closures stay
  // stable across re-renders without re-registering (mirrors the pendingRef
  // pattern in SettingsContext). The article ref lets computeOffset read the
  // current article without capturing it in a closure that would go stale.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const articleRef = useRef(article);
  articleRef.current = article;

  const saveTimer = useRef<number | null>(null);
  const pendingRef = useRef<LocationRecord | null>(null);

  /**
   * Compute the grapheme offset of the topmost visible block. Delegates to the
   * shared `computeTopVisibleOffset` helper (exported from restoreLocation.ts)
   * so save/restore + the Phase 4 Plan 04-04 D4-10 mode-switch anchor all share
   * ONE implementation — never fork the block-walk accumulation.
   */
  function computeOffset(): number {
    const article = articleRef.current;
    if (!article) return 0;
    const articleEl = articleElRef.current;
    if (!articleEl) return 0;
    const blocks = queryBlocks(articleEl);
    // The "topmost visible block" is the last block whose top has crossed
    // the reading line (computeTopVisibleOffset's default — issue #215: the
    // line under the sticky chrome a Contents jump lands on, shared with
    // the section spy).
    return computeTopVisibleOffset(article, blocks);
  }

  /**
   * Flush the pending write immediately (called by the debounce timer AND by
   * the visibilitychange-hidden / pagehide listeners). STATE-05: failures
   * route through onStorageError so the caller can surface them — never
   * throws to the reader (T-02-10 mitigation).
   *
   * Issue #102 — after the write LANDS, fire the ONE
   * invalidateLibrarySnapshot() broadcast: the shell's Read destination
   * (AppInner's deferred snapshot + deriveResumeTargets) must roll live on
   * in-reader progress — appearing, rolling, or hiding without a page
   * reload. This flush is the singular saveLocation call-site family (the
   * debounce timer, the dual-event flush, and saveLocationNow all pass
   * through here), so one broadcast per landed write covers every path the
   * back-navigation actually uses. Success-only: a failed write changed no
   * persisted data, so the snapshot stays truthful (STATE-05 routes the
   * failure instead). The coalesce discipline holds — the debounce windows
   * writes to one flush each, so consumers re-derive at most once per
   * landed write. ACPT-04: the earliest possible write is SAVE_DEBOUNCE_MS
   * after the article mount (the initial paginated commit schedules, the
   * debounce lands it) — past the first-trusted-commit window the budget
   * measures, and the gate was re-run green with this broadcast live.
   * Stale-while-revalidate belongs to the consumer hook
   * (useDeferredLibrarySnapshot never clears the settled snapshot), so the
   * broadcast causes no flash/collapse. Issue #204: the broadcast is the
   * position channel (publishLocationSaved — an in-place patch of the
   * location folds) unless the write may also have recorded a completion.
   */
  function flush() {
    const loc = pendingRef.current;
    if (!loc) return;
    pendingRef.current = null;
    // Spec #66 — the end-pin lets the save carry completion into the notes
    // (a notes position is not itself a completion signal).
    const current = articleRef.current;
    const sameArticle =
      current !== null && current.id === loc.articleId && isSameText(loc, current);
    const mainTextEnd = sameArticle ? endPinOffset(current) : undefined;
    // …and the whole length lets it read a pre-#66 finish (the legacy end
    // pin, fromLegacyEndPin) as the finish it was.
    const textEnd = sameArticle ? graphemeLength(current) : undefined;
    saveLocation(loc, { mainTextEnd, textEnd })
      .then(({ saved, completionMayHaveChanged }) => {
        // Two failure domains, kept separate: the .catch below routes WRITE
        // failures to STATE-05 — the broadcast is not a write, so a throwing
        // subscriber must never surface as a storage failure (the write
        // landed; the calm fallback is simply a stale snapshot, the exact
        // pre-#102 behavior).
        //
        // Issue #204 — a save that wrote only its location row publishes
        // that row, and the snapshot hooks patch their location folds in
        // place: a full invalidation re-read and re-validated every article
        // with its full content, twice (shell + reader), ~1.2 s after every
        // chapter open. A save that may also have recorded a completion
        // (the main-text → notes carry-over) keeps the full reload.
        try {
          if (completionMayHaveChanged) invalidateLibrarySnapshot();
          else publishLocationSaved(saved);
        } catch {
          // deliberately swallowed — see the failure-domain note above
        }
      })
      .catch((e) => {
        const reason = classifyStorageError(e);
        optionsRef.current?.onStorageError?.(reason);
      });
  }

  /**
   * Schedule a debounced save. The latest record is stashed in pendingRef so
   * the dual-event flush can persist it immediately on tab-hide without
   * waiting for the debounce window.
   */
  function scheduleSave(loc: LocationRecord) {
    pendingRef.current = loc;
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
    }
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      flush();
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * Phase 18 Plan 18-03 (Pitfall 2 closure): schedule a save for an
   * externally-computed offset (the paginated per-turn anchor). Stable
   * identity across renders (empty deps — the captured scheduleSave only
   * touches refs, so the first-render closure stays correct forever, the
   * same discipline as the listeners below). No-ops while the article is
   * null (loading state).
   */
  const scheduleSaveAtOffset = useCallback<ScheduleLocationSave>(
    (graphemeOffset: number) => {
      const currentArticle = articleRef.current;
      if (!currentArticle) return;
      const held = optionsRef.current?.heldOffset?.() ?? null;
      scheduleSave({
        schemaVersion: 1,
        articleId: currentArticle.id,
        ...textStamp(currentArticle),
        graphemeOffset: held ?? graphemeOffset,
        savedAt: new Date().toISOString(),
      });
    },
    // scheduleSave reads/writes refs only (saveTimer, pendingRef) — a
    // first-render capture remains valid for the hook's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * 260908-oht: persist the offset SYNCHRONOUSLY (the "Mark read and
   * close" seam). Builds the same LocationRecord shape, stashes it in
   * pendingRef, clears any pending debounce timer (latest-wins — no
   * redundant second write), then calls flush() IMMEDIATELY. Mandatory,
   * not an optimization: the unmount cleanup cancels pending debounces and
   * nulls pendingRef, so a merely-scheduled save is lost when the caller
   * navigates away. The saveLocation call-site family stays singular
   * (flush owns it); failure routing through onStorageError is unchanged.
   */
  const saveLocationNow = useCallback<ScheduleLocationSave>((graphemeOffset: number) => {
    const currentArticle = articleRef.current;
    if (!currentArticle) return;
    // Spec #66 review S2 — the excursion's hold covers immediate saves too
    // (story 14: closing mid-excursion resumes at the reference). A caller
    // that deliberately leaves the excursion (Mark read, a chapter
    // departure) ends it before saving.
    const held = optionsRef.current?.heldOffset?.() ?? null;
    pendingRef.current = {
      schemaVersion: 1,
      articleId: currentArticle.id,
      ...textStamp(currentArticle),
      graphemeOffset: held ?? graphemeOffset,
      savedAt: new Date().toISOString(),
    };
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    flush();
  }, []);

  // Scroll listener — register on mount, cleanup on unmount. Re-registers
  // only if the article identity changes (article swap). No-ops while article
  // is null (loading state) — the hook is safe to call unconditionally.
  useEffect(() => {
    if (!article) return; // loading state — no scroll listener
    const onScroll = () => {
      // Issue #70 — no reading surface mounted (the Correction view replaces
      // it): window scrolls are not reading progress, so nothing is saved
      // until a reading surface is back.
      if (!articleElRef.current) return;
      if (optionsRef.current?.holdScrollSave?.()) return;
      // 260908-oht scroll-bottom pin: at (or within BOTTOM_EPSILON_PX of)
      // the document bottom, persist the ONE end-pin (endPinOffset — Issue
      // #2's readingPosition module) so a fully-read article crosses the
      // FINISHED_THRESHOLD — the top-block START offset computeOffset()
      // reports there stays below 0.98 whenever the final block exceeds
      // 2% of the article.
      const currentArticle = articleRef.current;
      if (
        currentArticle !== null &&
        atScrollBottom({
          scrollY: window.scrollY,
          viewportHeight: window.innerHeight,
          scrollHeight: document.documentElement.scrollHeight,
        })
      ) {
        scheduleSaveAtOffset(
          Math.min(endPinOffset(currentArticle), optionsRef.current?.readingEndOffset ?? Infinity),
        );
        return;
      }
      const offset = computeOffset();
      // Issue #58 — a footnoted article finishes at the end of its MAIN
      // TEXT: once the notes region comes into view while the top of the
      // viewport is still in the main text, persist the end-pin (the notes
      // are reference material — the reader never has to walk them). A top
      // offset already inside the notes saves as itself (it restores into
      // its note; it never finishes the article — spec #66).
      const articleEl = articleElRef.current;
      if (
        currentArticle !== null &&
        articleEl !== null &&
        offset < endPinOffset(currentArticle) &&
        mainTextEndInView({
          notesTop: notesRegionTop(articleEl),
          viewportHeight: window.innerHeight,
        })
      ) {
        scheduleSaveAtOffset(
          Math.min(endPinOffset(currentArticle), optionsRef.current?.readingEndOffset ?? Infinity),
        );
        return;
      }
      scheduleSaveAtOffset(offset);
    };
    // Passive scroll listener — we never preventDefault; just observe.
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
    };
    // article is captured by closure; re-register only if identity changes
    // (which happens on article swap). scheduleSaveAtOffset/computeOffset/
    // flush are stable closures that read the latest refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article]);

  // Dual-event flush (Pitfall 4 — bfcache-safe). Register BOTH:
  //   - visibilitychange (primary; treat document.visibilityState === "hidden"
  //     as flush)
  //   - pagehide (navigation/closure safety net)
  // The deprecated bfcache-breaking session-end events are FORBIDDEN here
  // (unreliable on mobile; break bfcache — 02-RESEARCH anti-pattern). The
  // flush() function reads pendingRef.current so the listener closures stay
  // stable across re-renders without re-registering.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onPageHide = () => flush();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
    // Flush reads pendingRef.current, which always reflects the latest scroll.
    // No re-registration needed on article change beyond closure refresh.
  }, [article]);

  // Cleanup the pending debounce timer on unmount so it cannot fire after the
  // component is gone (no setState-after-unmount, no leaked write).
  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      pendingRef.current = null;
    };
  }, []);

  return { scheduleLocationSave: scheduleSaveAtOffset, saveLocationNow };
}
