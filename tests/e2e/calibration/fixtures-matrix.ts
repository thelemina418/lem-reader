// tests/e2e/calibration/fixtures-matrix.ts
// The typography matrix the calibration harness iterates. PAGE-08 evidence
// must cover the drift drivers (RESEARCH §Common Pitfalls 5 + 6):
//   - Pitfall 5: Pretext README warns `system-ui` (the head of our `sans`
//     FONT_STACK) is unsafe for layout() on macOS. Sans MUST be measured.
//   - Pitfall 6: Pretext `prepare()` accepts letterSpacing (px) but NOT
//     wordSpacing; the spacious preset writes wordSpacing 0.05em.
//     Spacious MUST be measured.
//
// Coverage mandate: EVERY font × spacing cell (3 fonts × 3 spacings = 9
// baseline cells) is represented. The full matrix (3 × 5 × 3 × 9 = 405
// variants) is available as TYPOGRAPHY_MATRIX; the CI-friendly SAMPLED_MATRIX
// retains full font × spacing coverage but samples size × measure for speed
// (RESEARCH §Calibration Matrix L591 — "planner MAY sample a representative
// subset if too slow for CI, but MUST cover every font × spacing combination").
//
// Each variant is a valid ReaderSettings-shaped patch (closed sets from
// src/settings/tokens.ts). The harness merges these with a default settings
// object before applying them to a fixture.

import { defaultHighlightSlots } from "../../../src/content/schema";
import type { ReaderSettings } from "../../../src/content/schema";

type FontKey = ReaderSettings["font"];
type SizeStep = ReaderSettings["size"];
type MeasureStep = ReaderSettings["measure"];
type SpacingKey = ReaderSettings["spacing"];

/**
 * The calibration corpus: the six regression fixtures the committed
 * calibration/fingerprint.json was measured on (D3-10, 2026-08-05).
 *
 * Named explicitly rather than taken from the former `src/fixtures` `fixtures`
 * alias (retired in #34): it meant "the public starter library" since the Getting Started guide
 * (f934c9fb, 2026-09-07), and the harness silently shrank to that one
 * onboarding article, 432 samples instead of 2592. fingerprint.compare.ts
 * refuses a fresh run whose fixture coverage differs from the baseline's, so
 * changing this list means regenerating the baseline (owner-approved,
 * `npm run calibrate:rebaseline`).
 */
export const CALIBRATION_FIXTURE_IDS = [
  "essay-long-form",
  "technical-post",
  "figure-heavy",
  "footnote-academic",
  "list-reference",
  "unsupported-case",
] as const;

export interface TypographyVariant {
  font: FontKey;
  size: SizeStep;
  measure: MeasureStep;
  spacing: SpacingKey;
}

const FONTS: readonly FontKey[] = ["serif", "sans", "dyslexic"];
const SIZES_FULL: readonly SizeStep[] = [16, 18, 20, 22, 24];
// Issue #18 (D22-01): the uniform-6 ladder extends upward to 88 — the
// measure axis follows MEASURE_STEPS / the ReaderSettingsSchema union
// (MeasureStep derives from the schema type; a non-step value like 72
// would not compile).
const MEASURES_FULL: readonly MeasureStep[] = [40, 46, 52, 58, 64, 70, 76, 82, 88];
const SPACINGS: readonly SpacingKey[] = ["compact", "comfortable", "spacious"];

// CI-friendly sampled steps (RESEARCH Open Question A2 — full matrix may be
// too slow for CI; sampled steps retain representativeness).
const SIZES_SAMPLED: readonly SizeStep[] = [18, 22];
// Issue #18 (D22-01): sample a narrow step (46) and the new maximum (88) —
// the widest practical spread across the extended range (40 remains the
// floor and 64 the default; both stay covered by the full-matrix axis and
// the fixture baseline cells).
const MEASURES_SAMPLED: readonly MeasureStep[] = [46, 88];

/** Cartesian product helper. */
function cartesian<F, S, T, U>(
  fs: readonly F[],
  ss: readonly S[],
  ts: readonly T[],
  us: readonly U[],
): Array<[F, S, T, U]> {
  const out: Array<[F, S, T, U]> = [];
  for (const f of fs)
    for (const s of ss) for (const t of ts) for (const u of us) out.push([f, s, t, u]);
  return out;
}

/**
 * The full typography matrix: 3 fonts × 5 sizes × 3 spacings × 9 measures
 * = 405 variants. Used for the comprehensive (slow) calibration run.
 */
export const TYPOGRAPHY_MATRIX: readonly TypographyVariant[] = cartesian(
  FONTS,
  SIZES_FULL,
  SPACINGS,
  MEASURES_FULL,
).map(([font, size, spacing, measure]) => ({
  font,
  size,
  spacing,
  measure,
}));

/**
 * CI-friendly sampled matrix: 3 fonts × 2 sizes × 3 spacings × 2 measures
 * = 36 variants. Retains full font × spacing coverage (Pitfalls 5 + 6
 * mandate). The harness defaults to this; set LEM_FULL_CALIBRATION=1 in
 * the env to use TYPOGRAPHY_MATRIX instead.
 */
export const SAMPLED_MATRIX: readonly TypographyVariant[] = cartesian(
  FONTS,
  SIZES_SAMPLED,
  SPACINGS,
  MEASURES_SAMPLED,
).map(([font, size, spacing, measure]) => ({
  font,
  size,
  spacing,
  measure,
}));

/**
 * The active matrix for the harness run. Override via LEM_FULL_CALIBRATION=1
 * to use the full 405-variant matrix.
 */
export const ACTIVE_MATRIX: readonly TypographyVariant[] = process.env.LEM_FULL_CALIBRATION
  ? TYPOGRAPHY_MATRIX
  : SAMPLED_MATRIX;

/**
 * Default ReaderSettings the harness merges each variant into (theme is
 * orthogonal to measurement — calibration does not vary it).
 */
export const DEFAULT_CALIBRATION_SETTINGS: ReaderSettings = {
  librarySort: "recently-added", // issue #115 — the additive preference
  openAfterAdd: true,
  showMarginNotes: true, // issue #127
  highlightSlots: defaultHighlightSlots(),
  defaultHighlightSlotId: "slot-1",
  showReadAloud: true,
  speechNoticeDismissed: false, // issue #163 — the remembered add-dialog checkbox
  schemaVersion: 1,
  font: "serif",
  size: 18,
  measure: 64,
  spacing: "comfortable",
  theme: "paper",
  appearance: "light",
  rate: 1,
  readingMode: "paginated",
};

/** Merge a variant patch into the default settings. */
export function settingsForVariant(v: TypographyVariant): ReaderSettings {
  return { ...DEFAULT_CALIBRATION_SETTINGS, ...v };
}

/** A stable variant key for fingerprint row labeling (e.g. "serif-18-comfortable-58"). */
export function variantKey(v: TypographyVariant): string {
  return `${v.font}-${v.size}-${v.spacing}-${v.measure}`;
}
