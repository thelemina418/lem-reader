// src/reader/ProgressHairline.tsx
// Issue #168: the reader's viewport placement IS the progress ribbon
// (GLOSSARY "Progress ribbon") — its thickness, color, and visibility are
// device settings applied through CSS custom properties (applyTheme →
// --ribbon-height / --ribbon-fill), so this component stays presentational.
// Library rows keep the thin inline hairline.
// READ-05 + A11Y-08: a 2px-tall, full-width scroll-progress hairline mounted
// immediately under the persistent header. Decorative-only — `aria-hidden`
// because structural progress is conveyed to assistive tech via the
// SectionAnnouncer's polite live region (NOT this element).
//
// The fill width is driven by `transform: scaleX({progress})` with
// `transform-origin: left`. The earlier `inline-start` value is NOT in the
// transform-origin grammar (its keywords are left|center|right|top|bottom —
// no logical-keyword variants), so browsers ignored it and fell back to the
// initial `50% 50%` (center), making the fill expand from the middle. LTR
// English content uses the physical `left` keyword so scaleX grows from the
// inline-start edge; a `[dir="rtl"]` override to `right` is deferred
// (UI-SPEC content is LTR English). CSS eases updates under no-preference;
// reduced motion keeps the progress line immediate.
//
// Two update patterns, two motion contracts (the 260928 stepped-glide tune):
// continuous updates (scroll tracking) keep the hot-start 200ms ease-out so
// the fill never trails a sustained scroll, while discrete stepped updates
// (paginated page turns — deltas of a third to half the track in few-page
// articles) get a calmer 400ms from-rest glide. The old single curve was an
// extreme ease-out: on a large step it covered most of the distance in the
// first frames — a teleport-then-creep the reader read as jumpy.
//
// Mirrors src/a11y/SkipLink.tsx minimal-component pattern: header comment
// citing the locked decisions, single responsibility, verbatim UI-SPEC class
// hook. Reader call sites opt into viewport placement; Library cards reuse
// the same ratio presentation in normal flow.
interface ProgressHairlineProps {
  /**
   * Position progress as a ratio in [0, 1]. 0 = at the start of the article;
   * 1 = at the end. Ratio-only since POLISH-02 (Phase 13 Plan 02): scrolling
   * mode passes window.scrollY / (scrollHeight - viewportHeight); paginated
   * mode passes paginatedProgressRatio(article, fragment) — the offset-
   * anchored D-05 position, replacing the old N/M division that read 100%
   * on a one-page open. The inline-style write happens on every position
   * change so the fill tracks like a native scrollbar.
   */
  progress?: number;
  /** Fixed reader chrome or a card-local track in normal document flow. */
  placement?: "inline" | "viewport";
  /**
   * Declares the stepped update pattern: this caller's ratio advances in
   * discrete jumps (paginated page turns), not a continuous stream (scroll).
   * Stepped fills take the slower from-rest glide; continuous fills keep
   * tight scroll tracking. Purely presentational — no behavioral change.
   */
  stepped?: boolean;
}

export function ProgressHairline({
  progress,
  placement = "inline",
  stepped = false,
}: ProgressHairlineProps) {
  // Clamp the ratio to [0, 1] defensively — a position edge case (e.g. an
  // article shorter than the viewport, or a stale paginated offset) could
  // otherwise produce a negative or >1 ratio that flips or over-extends
  // the fill. paginatedProgressRatio clamps upstream too; this is the
  // presentational last line of defense.
  const ratio = Math.max(0, Math.min(1, progress ?? 0));
  return (
    <div
      className={`progress-hairline progress-hairline-${placement}${
        stepped ? " progress-hairline-stepped" : ""
      }`}
      aria-hidden="true"
    >
      <div
        className="progress-hairline-fill"
        style={{
          transform: `scaleX(${ratio})`,
          transformOrigin: "left",
        }}
      />
    </div>
  );
}
