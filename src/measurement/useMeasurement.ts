// src/measurement/useMeasurement.ts
// React binding for the staleness-safe measurement pipeline. Exact role-
// match to src/reader/useScrollSave.ts (the project's first custom hook):
//   - called unconditionally (rules of hooks); no-ops during article loading
//   - ref-stable closures via refs (articleRef / settingsRef)
//   - registers + tears down its engine + coalescer in a single effect
//   - cleanup on article swap / unmount cancels in-flight work
//
// PAGE-06 (last-valid-view retention): the `trustedView` state IS the last
// valid view. It is replaced ONLY by a MeasurementResult that survived the
// font gate (D3-06) AND the epoch commit guard (PAGE-07) inside the engine.
// While a measurement is in-flight, the previously-committed view stays
// mounted — no blank flash.
//
// D3-04 (invisible by default): the hook writes NOTHING to the `.status`
// live region. Measurement is infrastructure; the reader-visible payoff
// (paginated mode) lands in Phase 4. In scrolling mode the engine runs
// but its visible effect is the reflow the scrolling view already does
// via applyTheme (Phase 2's live-apply).
//
// Returns `{trustedView, diagnostics}` so Phase 4's paginated mode can:
//   - render from `trustedView` via PaginatedSurface
//   - subscribe to the SAME DiagnosticBus instance for PAGE-09 fallback
//     surfacing (Plan 04-05's banner)
//
// CRITICAL (T-04 threading contract): the hook owns exactly ONE
// DiagnosticBus instance (diagnosticsRef L77-80). It exposes that instance
// via the return value so ArticleView, PaginatedSurface, and Plan 04-05's
// fallback banner ALL subscribe to the same bus. Constructing a second
// `new DiagnosticBus()` anywhere downstream would split emissions from
// subscribers — measurement-error/dom-fallback events would silently
// never arrive at the banner.

import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ReaderSettings } from "../content/schema";
import type { CanonicalArticle } from "../content/types";
import { useSettings } from "../settings/SettingsContext";
import { DiagnosticBus } from "./diagnostics";
import { TriggerCoalescer, readConstraints } from "./triggers";
import { createMeasurementEngine } from "./createEngine";
import { measurementInputsSettled, whenMeasurementInputsReady } from "./measurementInputs";
import type { MeasurementResult } from "./types";
import type { BlockWindow } from "../pagination/blockWindow";
import { sameWindow } from "../pagination/blockWindow";
import { isSameText } from "../content/sameText";

/**
 * Issue #205 — a view measured ahead of time (the next chapter, prepared
 * offscreen while the reader finished this one) seeds the hook when it
 * measured exactly this article's text and this scope. It is still checked
 * against the live constraints on mount; a mismatch measures as usual.
 */
function usableSeed(
  seed: MeasurementResult | null | undefined,
  article: CanonicalArticle | null,
  blockWindow: BlockWindow | undefined,
): MeasurementResult | null {
  if (!seed || !article || !seed.scope) return null;
  if (seed.scope.articleId !== article.id || !isSameText(seed.scope, article)) return null;
  if (blockWindow !== undefined && !sameWindow(seed.scope, blockWindow)) return null;
  return seed;
}

/**
 * useMeasurement(article, articleElRef) — mount the trust pipeline.
 *
 * @param article The canonical article, or null during loading (the hook
 *   no-ops; ArticleView must call hooks unconditionally).
 * @param articleElRef Ref to the rendered <article> DOM node (the callback-
 *   ref + state seam from ArticleView L73–85 — same ref useScrollSave +
 *   SectionAnnouncer consume).
 * @param retryEpoch Explicit reader retry; changes request fresh measurement
 *   even if the initial pass never committed a trusted view.
 * @returns `{trustedView, diagnostics}` — the trusted view (last committed
 *   MeasurementResult, or null before the first commit / during loading) AND
 *   the SINGLE DiagnosticBus instance owned by this hook. Consumers MUST NOT
 *   construct a second DiagnosticBus (T-04 threading contract).
 */
export function useMeasurement(
  article: CanonicalArticle | null,
  articleElRef: RefObject<HTMLElement | null>,
  blockWindow?: BlockWindow,
  diagnosticBus?: DiagnosticBus,
  retryEpoch = 0,
  preparedView?: MeasurementResult | null,
): { trustedView: MeasurementResult | null; diagnostics: DiagnosticBus } {
  const { settings } = useSettings();
  const [trustedView, setTrustedView] = useState<MeasurementResult | null>(() =>
    usableSeed(preparedView, article, blockWindow),
  );
  const trustedViewRef = useRef(trustedView);
  trustedViewRef.current = trustedView;
  // The seed actually adopted (null once the hook has measured on its own).
  const seededRef = useRef(trustedView);

  // Cross-article trust boundary: a committed measurement is valid only for
  // the article it measured. ArticleView persists across in-app navigation,
  // so without this reset the NEW article's paginated surface mounts against
  // the PREVIOUS article's committed view — paginateDocument's scope guard
  // then rejects the cross-scope reuse (long-work plan §"scope-aware") and
  // emits dom-fallback, flipping the reader to scrolling instead of letting
  // this article's own measurement commit (ArticleView renders the designed
  // paginatedPending placeholder for exactly that not-settled window).
  // Adjusting state during render (React: "adjusting state when props
  // change") guarantees no render ever couples a foreign measurement with a
  // new article. Identity resets ONLY on article CHANGE: same-article
  // re-measurements (window flips, element re-snapshots, typography
  // triggers) keep the last valid view (PAGE-06 — never discard it).
  const measuredArticleRef = useRef<CanonicalArticle | null>(article);
  if (measuredArticleRef.current !== article) {
    measuredArticleRef.current = article;
    const seed = usableSeed(preparedView, article, blockWindow);
    seededRef.current = seed;
    setTrustedView(seed);
  }

  // Refs so effect closures stay stable without re-running on every settings
  // change (mirrors useScrollSave L77–80 + SettingsContext pendingRef pattern).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const retryEpochRef = useRef(retryEpoch);
  retryEpochRef.current = retryEpoch;

  // The coalescer lives in a ref so the settings-change effect can signal
  // it without recreating it (the article-mount effect owns construction
  // + teardown; the settings effect only calls notifySettingsChange).
  const coalescerRef = useRef<TriggerCoalescer | null>(null);

  // Issue #204 — the inputs the mount effect's immediate scope measurement
  // already used. The settings effect below also runs on that first commit;
  // without this record it queued a second, identical pass 400 ms later
  // whose new trusted view re-ran pagination and dropped the overflow
  // guard's corrections just as the reader started turning. Consumed (and
  // cleared) by the settings effect's next run, so it only ever suppresses
  // the redundant first-commit notification.
  const measuredWithRef = useRef<{ settings: typeof settings; retryEpoch: number } | null>(null);

  // One diagnostic bus per mount — Phase 4 will surface recent(); Phase 3
  // only emits into it. Created once (lazy init via useRef).
  const diagnosticsRef = useRef<DiagnosticBus | null>(null);
  if (diagnosticsRef.current === null) {
    diagnosticsRef.current = diagnosticBus ?? new DiagnosticBus();
  }

  // Mount: construct engine + coalescer; tear down on article swap / unmount.
  useEffect(() => {
    if (!article) return; // loading — no measurement
    const articleEl = articleElRef.current;
    if (!articleEl) return; // article element not mounted yet
    const diagnostics = diagnosticsRef.current!;
    const engine = createMeasurementEngine({
      article,
      blockWindow,
      articleEl,
      diagnostics,
      getReaderSettings: () => settingsRef.current,
    });
    const unsubTrusted = engine.onTrusted((result) => {
      // Issue #204 — a pass that measured exactly what the committed view
      // already holds (a font `loadingdone` or image `load` that moved
      // nothing) keeps the committed object: a new identity would re-run
      // pagination and discard the overflow guard's live corrections.
      seededRef.current = null;
      setTrustedView((current) => (sameMeasurement(current, result) ? current : result));
      // Debug hook for the PAGE-07 e2e (stale-drop.spec.ts) and the perf
      // harness, which measures a `--mode perf` build. Compiled out of the
      // production build.
      if (import.meta.env.DEV || import.meta.env.MODE === "perf") {
        (window as unknown as Record<string, unknown>).__lemLastTrustedConstraints =
          result.constraints;
      }
    });
    const coalescer = new TriggerCoalescer({
      articleEl,
      getSettings: () => settingsRef.current,
      onTrigger: (constraints) => {
        // Fire-and-forget — the engine's commit guard drops stale results.
        void engine.run(constraints);
      },
    });
    coalescerRef.current = coalescer;
    // A scope change is a reader's navigation request. Its projection is
    // mounted now; do not make Next/Previous wait for the resize/settings
    // debounce merely because the scope owns a fresh coalescer. Whole-
    // document resize and typography invalidations keep their burst policy.
    let inputsWait = false;
    if (blockWindow !== undefined) {
      // Issue #205 — prepare the scope before its first pass: fonts ready and
      // every image in the projection decoded, so no late `loadingdone` or
      // image `load` re-measures (and re-paginates) after page 1 shows.
      // Already-settled inputs (the common case, and jsdom) measure now,
      // synchronously; otherwise the bounded wait runs first.
      const seed = seededRef.current;
      if (
        seed !== null &&
        trustedViewRef.current === seed &&
        sameWindow(seed.scope!, blockWindow) &&
        sameConstraints(seed.constraints, readConstraints(articleEl, settingsRef.current))
      ) {
        // Issue #205 — prepared ahead with these very inputs: nothing to
        // measure. The coalescer adopts the width so its first resize
        // delivery is not mistaken for a change.
        coalescer.adoptMeasuredWidth();
      } else if (measurementInputsSettled(articleEl)) {
        coalescer.measureScopeNow();
      } else {
        inputsWait = true;
        coalescer.holdForScope();
        void whenMeasurementInputsReady(articleEl).then(() => {
          if (inputsWait) coalescer.measureScopeNow();
        });
      }
      measuredWithRef.current = {
        settings: settingsRef.current,
        retryEpoch: retryEpochRef.current,
      };
    } else {
      measuredWithRef.current = null;
    }
    // DEV-only hook for PAGE-09 banner tests (T-04-17): expose the
    // DiagnosticBus on window so tests can inject dom-fallback /
    // measurement-error events directly. This decouples the banner surface
    // test (PAGE-09 — banner copy + lifecycle + T-04-15 persistence) from
    // the measurement engine's cross-engine consistency (PAGE-04 — the
    // atomic-oversize guard fires on chromium/webkit but not firefox at the
    // test viewport). Gated behind import.meta.env.DEV — stripped from the
    // production build (mirrors __lemPagination + __lemLastTrustedConstraints).
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__lemDiagnosticBus = diagnostics;
    }
    return () => {
      inputsWait = false;
      coalescerRef.current = null;
      unsubTrusted();
      coalescer.disconnect();
      engine.cancel();
    };
    // article + the articleEl snapshot drive (re)mount. settings changes
    // and explicit retries are observed by the dedicated effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article, articleElRef.current, blockWindow]);

  // Typography changes and explicit retry share the coalescer's fresh
  // constraints snapshot. Retry must run even before a trusted view exists;
  // retain the last valid view/window and let the engine drop stale work.
  const seenRef = useRef<{ settings: typeof settings; retryEpoch: number } | null>(null);
  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = { settings, retryEpoch };
    const measuredWith = measuredWithRef.current;
    measuredWithRef.current = null;
    if (measuredWith?.settings === settings && measuredWith.retryEpoch === retryEpoch) return;
    // Opening Highlights and notes, say, is a settings change too, and measuring
    // a whole reading for it is felt.
    if (seen?.retryEpoch === retryEpoch && onlyChromeChanged(seen.settings, settings)) return;
    coalescerRef.current?.notifySettingsChange();
  }, [settings, retryEpoch]);

  return { trustedView, diagnostics: diagnosticsRef.current! };
}

/** Device settings that can't move a line of the reading. */
const CHROME_SETTINGS: ReadonlySet<string> = new Set<keyof ReaderSettings>([
  "appearance",
  "highlightsAndNotesDocked",
  "highlightsAndNotesCompact",
]);

function onlyChromeChanged(a: ReaderSettings, b: ReaderSettings): boolean {
  if (a === b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ReaderSettings>;
  return [...keys].every((key) => a[key] === b[key] || CHROME_SETTINGS.has(key));
}

/**
 * Issue #204 — two results describe the same trusted view when everything
 * but their `computedAt` stamp is equal (constraints, scope, every block's
 * measurement and line boxes). Plain-data structural comparison: results are
 * Zod-shaped JSON values (no functions, dates, or cycles).
 */
export function sameMeasurement(a: MeasurementResult | null, b: MeasurementResult): boolean {
  if (a === null) return false;
  if (a === b) return true;
  return (
    a.schemaVersion === b.schemaVersion &&
    deepEqual(a.constraints, b.constraints) &&
    deepEqual(a.scope, b.scope) &&
    deepEqual(a.blocks, b.blocks)
  );
}

function sameConstraints(a: MeasurementResult["constraints"], b: MeasurementResult["constraints"]) {
  return deepEqual(a, b);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
      return false;
  }
  return true;
}
