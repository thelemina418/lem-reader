// src/settings/tokens.ts
// Token maps for the four typography knobs (font family, size step, measure
// step, spacing preset). These are the closed sets that ReaderSettingsSchema
// enumerates — single source of truth for applyTheme + the SettingsPanel
// controls. The `serif` string MUST byte-match `--font-body` in app.css so
// the live-apply preview and the CSS default render identically on first
// paint.
//
// ADR 0005: the reading voice is the self-hosted Literata (public/fonts/,
// OFL) with system serifs as fallbacks — font-display: swap keeps first
// paint on the fallback and the pagination engine awaits
// document.fonts.ready, so settling stays inside the existing contract.
// `sans` and `dyslexic` remain system-only and font-load-safe.

export const FONT_STACKS = {
  serif: '"Literata", "Source Serif 4", Georgia, Charter, "Times New Roman", serif',
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  dyslexic: "Verdana, Tahoma, 'Segoe UI', Geneva, sans-serif", // D2-06 Option A — font-load-safe
} as const;

// D2-08 — line-height + letter/word-spacing are preset-internal only (set
// together); size and measure are independent stepped fine-tunes layered on
// top. `comfortable` is the D-07 default.
export const SPACING_PRESETS = {
  compact: { lineHeight: 1.4, letterSpacing: "0", wordSpacing: "0" },
  comfortable: { lineHeight: 1.6, letterSpacing: "0", wordSpacing: "0" }, // D-07 default
  spacious: { lineHeight: 1.8, letterSpacing: "0.01em", wordSpacing: "0.05em" },
} as const;

// D2-07 — stepped/discrete (arrow-key navigable, predictable, calm).
export const SIZE_STEPS = [16, 18, 20, 22, 24] as const; // px — index 1 (18) is the default
// D21-01/D21-02 (POLISH-09) + issue #18 (D22-01): the uniform step-6 ladder
// keeps the truthful 64 default and extends UPWARD to 88 — "give users
// freedom to increase column width even much more". The new maximum is a
// CONSCIOUS revision of the POLISH-09 decision, not a re-add of the lying
// 72 step: 88 = 40 + 6×8, so the range input's step-6 arithmetic stays
// exact and every stored value remains in-union. 72 is still NOT a step —
// a stored legacy-72 setting clamps calmly to the nearest lower step (70)
// at the read seams (legacyMeasure.ts, D21-03 as remapped by #18).
export const MEASURE_STEPS = [40, 46, 52, 58, 64, 70, 76, 82, 88] as const; // ch — index 4 (64) remains the default

// Issue #43 (O8) — the read-aloud rate ladder: 0.5–3 in 0.25 steps (11
// arrow-key stops; every value exact in binary, no float drift). The band
// mirrors the acceptance protocol's control range and the stored contract
// (ReaderSettingsSchema rate: min 0.5, max 3); index 2 (1) is the default.
export const RATE_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3] as const;

/** The visible form of a rate multiplier ("1", "1.5", "1.25") — the caller
 * appends the "×" so the transport bar and the settings readout stay
 * byte-identical. Shared so the two surfaces cannot drift. */
export function formatRate(rate: number): string {
  return rate.toFixed(2).replace(/\.?0+$/, "");
}

// Issue #168 — the progress ribbon's retired thickness ladder (GLOSSARY
// "Progress ribbon"). Issue #196 replaced the three steps with a 2–32px
// slider; a stored legacy step still reads through this map (Thin 2 /
// Medium 4 / Bold 6) when no numeric thickness is stored, so older rows and
// exports keep their look byte-unchanged. index.html carries an inline copy
// (the mirror paint hint).
export const PROGRESS_RIBBON_THICKNESS_PX = {
  thin: 2,
  medium: 4,
  bold: 6,
} as const;

// Issue #196 — the ribbon thickness slider's range (px, 1px steps). The
// value is both the ribbon's painted height and its share of the page
// budget (--ribbon-height in app.css), so a thickness change repaginates.
// index.html carries an inline copy (the mirror paint hint).
export const PROGRESS_RIBBON_THICKNESS_RANGE = {
  min: 2,
  max: 32,
  step: 1,
  default: 4,
} as const;
