// src/settings/themeResolution.ts
// Issue #169 (ADR 0022) — a Theme is a family that ships a Light and a Dark
// version; Appearance (Light / Dark / Match system) picks which one shows
// (GLOSSARY "Theme", "Appearance"). This module is the ONE place the pair
// (theme, resolved appearance) becomes a palette: the `[data-theme]` value
// applyTheme writes, the key the swatch/highlight-base maps are indexed by,
// and — for Custom — which stored custom record paints.
//
// Palette ids keep their historical spellings ("light" is Reading Room
// Light, "sepia" is Paper Light, …) so the hand-authored [data-theme]
// blocks in src/app.css and their extraction-anchor tests stay put.
//
// The pre-paint script in index.html carries an inline copy of
// THEME_PALETTES (marker `tokens:THEME_PALETTES`), pinned to this map by
// tests/unit/settings/mirror.test.ts.
//
// Pure apart from `systemPrefersDark` (a guarded matchMedia read).
import type { ReaderSettings } from "../content/schema";

/** A theme family (the stored `theme` setting). */
export type ThemeFamily = ReaderSettings["theme"];
/** The stored appearance choice. */
export type Appearance = ReaderSettings["appearance"];
/** What "Match system" resolves to at a given moment. */
export type ResolvedAppearance = "light" | "dark";

/** Every palette a (theme, appearance) pair can resolve to. The static ones
 * are [data-theme] blocks in src/app.css; the two custom ones carry no CSS
 * block — applyTheme writes their resolved tokens inline. */
export type PaletteId =
  | "light"
  | "dark"
  | "sepia"
  | "paper-dark"
  | "marxism-light"
  | "marxism-dark"
  | "high-contrast-light"
  | "high-contrast-dark"
  | "custom-light"
  | "custom-dark";
/** The hand-authored palettes (a [data-theme] block each). */
export type StaticPaletteId = Exclude<PaletteId, "custom-light" | "custom-dark">;

/**
 * THE resolution table: theme family × resolved appearance → palette.
 * Every family ships both versions (issue #170 authored Paper's Dark and
 * the High Contrast pair).
 */
export const THEME_PALETTES: Record<ThemeFamily, Record<ResolvedAppearance, PaletteId>> = {
  "reading-room": { light: "light", dark: "dark" },
  paper: { light: "sepia", dark: "paper-dark" },
  marxism: { light: "marxism-light", dark: "marxism-dark" },
  "high-contrast": { light: "high-contrast-light", dark: "high-contrast-dark" },
  custom: { light: "custom-light", dark: "custom-dark" },
};

/** The minimum contrast a palette promises, which the walks that fit a
 * reader's own colors into it (custom highlight tints, the progress-ribbon
 * color) target: `text` for ink on a marker fill, `nonText` for marks and
 * rules (WCAG 1.4.11). */
export interface ContrastTargets {
  text: number;
  nonText: number;
}

/** WCAG AA — every palette's floor (decision #73, WCAG 1.4.11). */
export const STANDARD_CONTRAST: ContrastTargets = { text: 4.5, nonText: 3 };
/** Issue #170 — High Contrast's stricter targets: AAA text (7:1) and
 * 4.5:1 for non-text marks. */
export const HIGH_CONTRAST: ContrastTargets = { text: 7, nonText: 4.5 };

/** The targets a palette's reader-chosen colors are walked to. */
export function paletteContrast(palette: PaletteId): ContrastTargets {
  return palette === "high-contrast-light" || palette === "high-contrast-dark"
    ? HIGH_CONTRAST
    : STANDARD_CONTRAST;
}

/** The system color-scheme query "Match system" follows. */
export const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

/** The device's current color scheme (light when matchMedia is missing —
 * jsdom, very old engines — or throws). */
export function systemPrefersDark(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(SYSTEM_DARK_QUERY).matches
      : false;
  } catch {
    return false;
  }
}

/** The appearance that shows: a pinned Light/Dark as stored; "system"
 * follows the device. */
export function resolveAppearance(
  appearance: Appearance,
  systemDark: boolean = systemPrefersDark(),
): ResolvedAppearance {
  if (appearance === "system") return systemDark ? "dark" : "light";
  return appearance;
}

/** The palette a theme shows in a resolved appearance. */
export function resolvePalette(theme: ThemeFamily, appearance: ResolvedAppearance): PaletteId {
  return THEME_PALETTES[theme][appearance];
}

/** True for the two palettes painted from stored custom records. */
export function isCustomPalette(palette: PaletteId): palette is "custom-light" | "custom-dark" {
  return palette === "custom-light" || palette === "custom-dark";
}

/** The opposite version (the Light/Dark flip shortcut). */
export function flippedAppearance(current: ResolvedAppearance): ResolvedAppearance {
  return current === "light" ? "dark" : "light";
}
