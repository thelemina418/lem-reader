// src/reader/PageIndicator.tsx
// D4-08 + READ-05: the page indicator shown alongside the progress hairline
// in paginated mode. Issue #206 — it shows one progress measure (CONTEXT.md
// "Progress measure"; src/reader/progressMeasure.ts owns which apply, the
// text, and the names) and is a real <button> that steps to the next
// applicable measure on press. The choice is the per-device
// `progressMeasure` setting, so the host passes the stored choice in and
// writes the new one through onMeasureChange.
//
// The button's accessible name says what it shows and what the next press
// does ("Chapter 3 of 12. Show book progress."). It is not a live region:
// the polite "Page N of M." turn announcement stays PageTurnControls' job
// (A11Y-08), unchanged. When only one measure applies there is nothing to
// press, and the indicator stays the decorative aria-hidden span it always
// was.
//
// Mirrors ProgressHairline.tsx presentational discipline: no state of its
// own, the verbatim .page-indicator class hook (e2e specs read its text).
import type { ProgressMeasure } from "../content/schema";
import {
  applicableMeasures,
  effectiveMeasure,
  indicatorAccessibleName,
  measureText,
  nextMeasure,
  type ProgressMeasureContext,
} from "./progressMeasure";

interface PageIndicatorProps {
  /** What the open text offers (pages, chapter place, progress). */
  context: ProgressMeasureContext;
  /** The stored choice (undefined reads as page in chapter). */
  measure?: ProgressMeasure;
  /** Called with the next measure on press. Absent: never a button. */
  onMeasureChange?: (measure: ProgressMeasure) => void;
}

export function PageIndicator({ context, measure, onMeasureChange }: PageIndicatorProps) {
  // Defensive: never render "0 of 0" or "N of 0" — the parent (PaginatedSurface)
  // already short-circuits when pages is null, but be total-tolerant here too.
  if (context.pageTotal <= 0) return null;
  const shown = effectiveMeasure(measure, context);
  const text = measureText(shown, context);
  if (onMeasureChange === undefined || applicableMeasures(context).length < 2) {
    return (
      <span className="page-indicator" aria-hidden="true" data-measure={shown}>
        {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="page-indicator page-indicator-button"
      data-measure={shown}
      aria-label={indicatorAccessibleName(shown, context)}
      onClick={() => onMeasureChange(nextMeasure(shown, context))}
    >
      {text}
    </button>
  );
}
