// src/reader/sectionSpy.ts
// Shared scroll-spy detection (Phase 18, Plan 18-01 — extracted verbatim
// from SectionAnnouncer.tsx L48-113 so D18-12's TOC aria-current shares ONE
// implementation with the announcer, not a fork).
//
// The heading selector is a PARAMETER — the whole point of the extraction:
//   - SectionAnnouncer pins "h2, h3, h4" (the paginator / skip-link set —
//     its `Section: {text}.` announce contract stays byte-stable).
//   - TocPanel (Plan 18-02) passes "h2, h3, h4, h5, h6" and maps the current
//     heading element's data-block-index to its aria-current entry.
//
// Detection mechanics (carried over from the 02-03 original; issue #215
// moved the sentinel from a fixed 48px to the reading line):
//   - Primary trigger: IntersectionObserver with a sentinel rootMargin band
//     just under the header. Pitfall 6 (02-RESEARCH): IO alone is flaky — it
//     batches callbacks and percentage-based rootMargin misbehaves across
//     engines.
//   - Fallback trigger: passive rAF-throttled window scroll listener. Both
//     triggers feed the same detect() function.
//   - The rule: the most-recently-passed heading — the LAST heading whose
//     viewport-relative top has crossed the reading line + 8 (the sentinel
//     line just under the sticky chrome; issue #215 — readingLinePx, the
//     line a Contents jump lands its heading on) — is "current".
//   - Notify on CHANGE only, debounced ~250ms, so a scroll within the same
//     section (or a fast scroll past several headings) cannot flood the
//     consumer (Pitfall 6 anti-flood). Change is tracked by heading
//     IDENTITY — its data-block-index — not its text (issue #181): two
//     identically named sections are two sections, and entering the 2nd
//     must notify. A selector match without a block identity (the synthetic
//     "Page N begins" h2) falls back to its text.
//   - FULL cleanup: observer disconnect, scroll listener removal, pending
//     rAF cancel, debounce timer clear — nothing fires after unmount.
import { useEffect, useRef } from "react";
import { readingLinePx } from "./restoreLocation";

/** Options for {@link useSectionSpy}. */
export interface UseSectionSpyOptions {
  /**
   * The rendered <article>-root element. Null until the article mounts; the
   * effect re-runs when it transitions to non-null (e.g. on article swap).
   */
  articleEl: HTMLElement | null;
  /**
   * Heading selector to spy on (e.g. "h2, h3, h4"). PARAMETERIZED — never
   * hardcoded in this shared module.
   */
  selector: string;
  /**
   * Plan 18-04 (Rule 2 — D18-12's page-turn half was unreachable with the
   * scroll-only rule): the reading geometry. "scrolling" (DEFAULT) keeps the
   * original most-recently-passed-sentinel rule —
   * SectionAnnouncer passes nothing and its contract is untouched. On a
   * PINNED paginated surface nothing ever scrolls past the sentinel
   * (page fragments sit below the pinned header), so "paginated" derives
   * the current heading from the page instead: the FIRST connected heading
   * on the visible .page-fragment (the section the reader opened onto); a
   * fragment with no headings derives the section CONTAINING the page —
   * the last heading (article order) strictly before the fragment's first
   * block — so sequential turns keep "the section continuing across the
   * page break" AND jumps/restores onto a mid-section page report the
   * containing section instead of whatever was last current (the
   * reopen-restore bug: page 1's heading stayed current). Fragment swaps
   * are detected by a childList MutationObserver — page turns fire no
   * window scroll and IntersectionObserver removal callbacks are not
   * guaranteed for elements that were outside the sentinel band.
   */
  mode?: "scrolling" | "paginated";
  /**
   * Invoked (debounced) when the current heading CHANGES, receiving the
   * current heading ELEMENT — not just text — so consumers can map
   * data-block-index → their own entry model (the TOC's aria-current), plus
   * the detect-time trimmed text (so the announcer rebuilds its exact
   * `Section: {text}.` string from the value the detection measured on).
   */
  onCurrent: (heading: HTMLHeadingElement, text: string) => void;
  /**
   * OPTIONAL — invoked (same debounce, on change only) when NO heading is
   * current any more: scrolling above the first heading, or a paginated
   * page that no heading contains (the opening page). Without it the
   * consumer keeps the last section it was told about — the TOC's
   * aria-current stayed on page 1's "Alpha section" after switching to
   * scrolling at the top of the article (nightly WebKit toc-navigation:665;
   * the switch only looked right when it beat the 250ms debounce). Omitted
   * by SectionAnnouncer, whose `Section: {text}.` contract has no "none"
   * announcement, so its behavior is unchanged.
   */
  onNone?: () => void;
}

/**
 * Set by the reader on the element a Contents jump lands on (ArticleView's
 * handleTocJump). In paginated reading the spy treats it as the current
 * section while it is on the visible page (see detectPaginated).
 */
export const JUMP_DESTINATION_ATTRIBUTE = "data-jump-destination";

/** Debounce window for the on-change notify (Pitfall 6 — anti-flood). */
const NOTIFY_DEBOUNCE_MS = 250;

/**
 * The change-tracking key for a heading (issue #181): its block identity
 * when it has one — the paginated fragment's heading and the measurement
 * clone's share it, so a fragment swap onto the same heading is no change —
 * else its text. Never "" for a non-empty text (that is the none state).
 */
function headingKey(heading: HTMLHeadingElement, text: string): string {
  const idx = heading.dataset.blockIndex;
  return idx !== undefined && idx !== "" ? `block:${idx}` : `text:${text}`;
}

/**
 * Watch the article's headings and notify (debounced, on change only) with
 * the most-recently-passed heading element. See the module header for the
 * full detection contract.
 */
export function useSectionSpy({
  articleEl,
  selector,
  mode = "scrolling",
  onCurrent,
  onNone,
}: UseSectionSpyOptions): void {
  // Ref-tracked current section key so we notify only on CHANGE (Pitfall 6
  // — non-flooding). Refs are stable across renders so the callbacks always
  // see the latest value without re-registering. Persists across article
  // swaps exactly like the original component-level ref did.
  const currentRef = useRef<string>("");
  // Latest-callback ref: keeps the observer/observer-cleanup lifecycle tied
  // to [articleEl, selector] ONLY (the original effect's dependency shape),
  // so consumers may pass an inline arrow without re-registering observers
  // on every render.
  const onCurrentRef = useRef(onCurrent);
  onCurrentRef.current = onCurrent;
  const onNoneRef = useRef(onNone);
  onNoneRef.current = onNone;

  useEffect(() => {
    if (!articleEl) return;

    // Debounce timer — cleared on cleanup so it cannot fire after unmount.
    let timer: number | null = null;

    /**
     * Shared notify: debounced, on CHANGE only (Pitfall 6 anti-flood) —
     * identical for both geometries so consumers cannot tell the rules
     * apart by timing.
     */
    const notify = (current: HTMLHeadingElement) => {
      const text = current.textContent?.trim() ?? "";
      if (!text) return;
      const key = headingKey(current, text);
      if (key === currentRef.current) return;
      currentRef.current = key;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        timer = null;
        onCurrentRef.current(current, text);
      }, NOTIFY_DEBOUNCE_MS);
    };

    /**
     * "No heading is current" — only for consumers that asked (onNone), so
     * the announcer's change tracking is untouched. currentRef "" is the
     * none state (heading keys are non-empty by the notify guard), so a
     * later return to the same heading notifies again.
     */
    const notifyNone = () => {
      if (!onNoneRef.current || currentRef.current === "") return;
      currentRef.current = "";
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        timer = null;
        onNoneRef.current?.();
      }, NOTIFY_DEBOUNCE_MS);
    };

    if (mode === "paginated") {
      // ── PAGINATED geometry (Plan 18-04) ────────────────────────────────
      // The pinned surface never scrolls: the sentinel rule cannot fire, and
      // an effect-time heading SNAPSHOT goes stale on every page turn (the
      // fragment's headings are swapped for new, never-observed elements).
      // Rule: the FIRST connected heading on the visible .page-fragment is
      // the section the reader opened onto; a fragment with NO headings
      // derives the section that CONTAINS the page — the last heading
      // (article order) strictly before the fragment's first block (the
      // restore/jump half below). The hidden .article-body-measurement clone
      // is never INSIDE a fragment, so the fragment-scoped query cannot see
      // it (Pitfall 7 discipline by construction).
      const detectPaginated = () => {
        const fragment = articleEl.querySelector(".page-fragment");
        if (!fragment) return;
        // A Contents jump's landing (JUMP_DESTINATION_ATTRIBUTE) is the
        // reader's place on the page it landed on, even when an earlier
        // section starts higher up the same page: the reader chose it. It
        // lives on the visible fragment's element, so it leaves with the
        // page — a turn (or a repagination) returns to the rule below.
        const jumped = fragment.querySelector<HTMLHeadingElement>(
          `[${JUMP_DESTINATION_ATTRIBUTE}]`,
        );
        if (jumped?.isConnected && jumped.matches(selector)) {
          notify(jumped);
          return;
        }
        const first = Array.from(fragment.querySelectorAll<HTMLHeadingElement>(selector)).find(
          (h) => h.isConnected,
        );
        if (first) {
          notify(first);
          return;
        }
        // No heading on the visible fragment: notify with the section that
        // CONTAINS the page — the LAST heading (article order, by
        // data-block-index) strictly before the fragment's first block.
        // "Keep whatever was last current" cannot serve JUMPS: a
        // reopen-restore (or drawer navigate-back, or a follower turn)
        // lands on a mid-section page whose previous current belongs to an
        // UNRELATED page — the reopen-restore bug had page 1's first
        // chapter stay current after the restore turn. Containment gives
        // the sequential-turn case the same answer the keep-previous rule
        // intended (the section continuing across the page break) and the
        // jump case the correct one. In paginated mode the only connected
        // full-body heading set is the hidden .article-body-measurement
        // clone — read for IDENTITY ONLY (data-block-index + text); it is
        // never focused, never a destination (destination resolution stays
        // with the consumers, which strip the clone).
        const firstBlock = fragment.querySelector<HTMLElement>("[data-block-index]");
        const firstBlockIdx = Number(firstBlock?.dataset.blockIndex);
        if (!firstBlock || !Number.isFinite(firstBlockIdx)) return;
        let containing: HTMLHeadingElement | null = null;
        let containingIdx = -1;
        for (const heading of Array.from(
          articleEl.querySelectorAll<HTMLHeadingElement>(selector),
        )) {
          if (!heading.isConnected) continue;
          const idx = Number(heading.dataset.blockIndex);
          // Selector matches without a block identity (the synthetic
          // "Page N begins" h2 carries no data-block-index) never qualify.
          if (!Number.isFinite(idx) || idx >= firstBlockIdx) continue;
          if (idx > containingIdx) {
            containingIdx = idx;
            containing = heading;
          }
        }
        if (containing) notify(containing);
        else notifyNone();
      };
      detectPaginated();
      // Fragment swaps are childList mutations under the article (one
      // .page-fragment is mounted at a time). The observer re-runs detection
      // on every swap — IO cannot (removal callbacks only fire for elements
      // that were intersecting the band).
      // A jump's landing is marked after the swap settles, so the marking
      // re-runs detection too.
      const mo = new MutationObserver(detectPaginated);
      mo.observe(articleEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [JUMP_DESTINATION_ATTRIBUTE],
      });
      return () => {
        mo.disconnect();
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      };
    }

    // ── SCROLLING geometry — the ORIGINAL rule (the SectionAnnouncer
    // contract; section-announce.spec.ts must stay green). Issue #215 moved
    // only the sentinel line: the reading line under the sticky chrome
    // instead of a fixed 48px. Snapshot at effect setup, IO + rAF-throttled scroll
    // fallback, most-recently-passed-heading sentinel. Issue #181 changed
    // only the change KEY (identity, not text): the announcer's
    // `Section: {text}.` string for a 2nd identically named section is the
    // same string, so its live region does not change. ───────────────────
    const headings = Array.from(articleEl.querySelectorAll<HTMLHeadingElement>(selector));
    if (headings.length === 0) return;

    /**
     * Shared detection logic: find the most-recently-passed heading (the
     * last heading whose top has scrolled past the sentinel line under the
     * header). If it differs from the last-notified heading, schedule a
     * debounced notify.
     */
    const detect = () => {
      // Issue #215: read per pass — the line follows the chrome (Full-page
      // reading, the ribbon's thickness and placement) without a re-setup.
      const line = readingLinePx(headings[0]) + 8;
      const passed = headings.filter((h) => h.getBoundingClientRect().top < line);
      const current = passed.length > 0 ? passed[passed.length - 1] : null;
      const text = current?.textContent?.trim() ?? "";
      if (!current) {
        notifyNone();
        return;
      }
      // Pitfall 6: only notify when the section actually changes. A scroll
      // within the same section produces no notify.
      if (text && headingKey(current, text) !== currentRef.current) {
        currentRef.current = headingKey(current, text);
        if (timer !== null) {
          window.clearTimeout(timer);
        }
        timer = window.setTimeout(() => {
          timer = null;
          // text is non-empty only when current exists.
          if (current) onCurrentRef.current(current, text);
        }, NOTIFY_DEBOUNCE_MS);
      }
    };

    // Primary trigger: IntersectionObserver. rootMargin places a sentinel
    // band just under the header (negative top) with a narrow bottom margin
    // so only headings near the top of the viewport are considered "current".
    const obs = new IntersectionObserver(detect, {
      rootMargin: `-${readingLinePx(headings[0])}px 0px -60% 0px`,
      threshold: [0],
    });
    headings.forEach((h) => obs.observe(h));

    // Fallback trigger: passive scroll listener. IntersectionObserver batches
    // callbacks and may miss fast scroll positions; the scroll listener
    // guarantees detection runs on every scroll frame (rAF-throttled to
    // avoid jank). Both triggers call the same `detect` function.
    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return; // already scheduled
      rafId = requestAnimationFrame(() => {
        rafId = null;
        detect();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      obs.disconnect();
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
  }, [articleEl, selector, mode]);
}
