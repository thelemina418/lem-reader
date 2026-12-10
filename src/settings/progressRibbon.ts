// src/settings/progressRibbon.ts
// Issue #168 — the reader's progress ribbon settings, resolved (GLOSSARY
// "Progress ribbon"). The ONE place the stored ribbon fields are read:
//
//   - absence reads as the shipped default (4px, Theme default, shown, Top) —
//     the fields are additive optionals with no hydration default, so rows
//     and export blocks from before the ribbon settings stay byte-unchanged;
//   - issue #196: the thickness is the slider's whole pixels
//     (progressRibbonThicknessPx); absent, the retired Thin / Medium / Bold
//     step reads as 2 / 4 / 6px, else 4px. Placement is Top or Bottom;
//   - a highlight-color or custom choice is lightness-walked to 3:1 against
//     the ACTIVE theme's surface (nonTextColorOn — the focus-ring walk), so
//     the reader's pick stays the stored value and every theme and
//     appearance gets a visible version of it; High Contrast walks it to
//     4.5:1 instead (issue #170 — the palette's non-text target);
//   - "theme" paints nothing here: the theme's own --progress-fill owns the
//     fill (the Marxism banner wash included).
//
// Pure — no DOM. applyTheme writes the result; the settings panel previews
// through the same functions, so preview = render.
import type {
  ReaderSettings,
  ProgressRibbonColor,
  ProgressRibbonPlacement,
} from "../content/schema";
import { namedRibbonSeed, nonTextColorOn } from "./customTheme";
import { highlightBases } from "./highlightTint";
import type { HighlightTintBases } from "./highlightTint";
import type { ResolvedAppearance } from "./themeResolution";
import { PROGRESS_RIBBON_THICKNESS_PX, PROGRESS_RIBBON_THICKNESS_RANGE } from "./tokens";

export const DEFAULT_PROGRESS_RIBBON_PLACEMENT: ProgressRibbonPlacement = "top";
export const DEFAULT_PROGRESS_RIBBON_COLOR: ProgressRibbonColor = "theme";
/** The hex the Custom choice starts from on its first-ever activation — a
 * calm teal outside the named highlight hues (later activations reactivate
 * the remembered hex). */
export const PROGRESS_RIBBON_CUSTOM_SEED = "#2a8c82";

type RibbonSettings = Pick<
  ReaderSettings,
  | "theme"
  | "customThemes"
  | "customThemeId"
  | "progressRibbonThickness"
  | "progressRibbonThicknessPx"
  | "progressRibbonPlacement"
  | "progressRibbonColor"
  | "progressRibbonCustomColor"
  | "progressRibbonVisible"
>;

export interface ResolvedProgressRibbon {
  visible: boolean;
  /** The chosen thickness in px (2–32), kept while hidden so Show restores
   * it. */
  thicknessPx: number;
  placement: ProgressRibbonPlacement;
  /** The ribbon's height in the page budget: 0 when hidden — hidden removes
   * the space, not just the paint. */
  heightPx: number;
  /** The fill hex, or undefined for the theme's own --progress-fill. */
  fill: string | undefined;
}

/** The pick's un-walked hex (undefined for the theme fill). */
function ribbonSeed(s: RibbonSettings): string | undefined {
  const color = s.progressRibbonColor ?? DEFAULT_PROGRESS_RIBBON_COLOR;
  if (color === "theme") return undefined;
  if (color === "custom") return s.progressRibbonCustomColor;
  return namedRibbonSeed(color);
}

/** The ground a ribbon paints on: the theme's surface and, when it holds a
 * stricter non-text target (High Contrast, issue #170), that target. */
export type RibbonGround = Pick<HighlightTintBases, "surface" | "targets">;

/** The ribbon's fill for one ground: the pick walked to the ground's
 * non-text target (3:1, or 4.5:1 under High Contrast), or undefined for the
 * theme fill. */
export function ribbonFillOn(s: RibbonSettings, ground: RibbonGround): string | undefined {
  const seed = ribbonSeed(s);
  return seed === undefined
    ? undefined
    : nonTextColorOn(seed, ground.surface, ground.targets?.nonText);
}

/** Issue #196 — the ribbon's thickness in px: the slider's stored value,
 * else the retired step's px, else the 4px default. A stored value outside
 * the range (never written by this app) is clamped onto it. */
export function ribbonThicknessPx(
  s: Pick<RibbonSettings, "progressRibbonThickness" | "progressRibbonThicknessPx">,
): number {
  const { min, max } = PROGRESS_RIBBON_THICKNESS_RANGE;
  if (s.progressRibbonThicknessPx !== undefined) {
    return Math.min(max, Math.max(min, Math.round(s.progressRibbonThicknessPx)));
  }
  if (s.progressRibbonThickness !== undefined) {
    return PROGRESS_RIBBON_THICKNESS_PX[s.progressRibbonThickness];
  }
  return PROGRESS_RIBBON_THICKNESS_RANGE.default;
}

/** The settings' ribbon, resolved against the active theme's surface in the
 * resolved appearance (issue #169). */
export function resolveProgressRibbon(
  s: RibbonSettings,
  appearance: ResolvedAppearance,
): ResolvedProgressRibbon {
  const visible = s.progressRibbonVisible ?? true;
  const thicknessPx = ribbonThicknessPx(s);
  return {
    visible,
    thicknessPx,
    placement: s.progressRibbonPlacement ?? DEFAULT_PROGRESS_RIBBON_PLACEMENT,
    heightPx: visible ? thicknessPx : 0,
    fill: ribbonFillOn(s, highlightBases(s, appearance)),
  };
}

/** The two preview surfaces the color picker shows: the active theme's
 * Light and Dark versions (issue #169 — every theme ships both), so the
 * reader sees the pick on both a light and a dark page of their own theme. */
export function ribbonPreviewSurfaces(s: RibbonSettings): {
  light: RibbonGround;
  dark: RibbonGround;
} {
  const ground = (appearance: ResolvedAppearance): RibbonGround => {
    const { surface, targets } = highlightBases(s, appearance);
    return { surface, targets };
  };
  return { light: ground("light"), dark: ground("dark") };
}
