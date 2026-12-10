// src/settings/applyTheme.ts
// The live-apply mutator (D2-03): writes `data-theme` + the typography
// custom properties on documentElement so the article behind the SettingsPanel
// re-renders via ONE token swap. Called by SettingsContext on mount and on
// every settings change (the panel has no Save step — every control writes
// through immediately).
//
// Token routing (02-04 gap 2): applyTheme writes custom properties
// (--font-size, --line-height, --letter-spacing, --word-spacing, --font-body,
// --measure) on documentElement; the SECOND body rule in app.css (lines
// ~127-131 under "Base typography") consumes them via var() with literal
// first-paint fallbacks (18px / 1.6 / 0). The previously-bare font-size and
// line-height property writes were OVERRIDDEN by body's hardcoded values
// (CSS specificity: body { font-size: 18px } beats the inherited <html>
// value), so size and the line-height half of spacing never reached the
// text; the previously-dead --letter-spacing / --word-spacing writes are now
// consumed by the same body rule. --font-body and --measure already worked
// (consumed via var() in body { font-family: var(--font-body) } and
// .article-body { max-width: var(--measure) }) and stay byte-unchanged.
//
// Security (T-02-02 / Pitfall 9): every value derives from a Zod-validated
// enum/number (ReaderSettingsSchema). style.setProperty does NOT parse
// selectors, and dataset.theme is a data attribute, not HTML — there is no
// injection surface. The renderer already forbids dangerouslySetInnerHTML
// (Phase 1, react/no-danger — preserved).
//
// Issue #169 (ADR 0022) — data-theme carries the RESOLVED palette: the
// theme family × the resolved appearance (the caller resolves "Match
// system" — SettingsContext follows prefers-color-scheme live), mapped by
// the ONE table in src/settings/themeResolution.ts. data-appearance carries
// the resolved version ("light" / "dark"). A color swap changes no layout
// token, so following the system never moves the reading position; the
// global reduced-motion gate already removes every color transition.
//
// Issue #86 (decision #73), extended by issues #120/#146 — the custom
// themes: while a custom version is active (palette "custom-light" /
// "custom-dark") the inline writes ARE the theme — applyTheme resolves the
// FULL palette from the shown VERSION's stored tokens (issue #171: the
// device's named custom theme, in the resolved appearance) (the 5 seeds + edited
// chrome, plus every derived token incl. issue #118's four named highlight
// fills and issue #146's eight Wayfinder chrome tokens — 23 inline writes,
// src/settings/customTheme.ts) onto documentElement, because
// [data-theme="custom-*"] overrides no tokens in CSS (first paint before
// hydration paints the seeded :root defaults — accepted by decision #73).
// When the theme is a preset the SAME property list is REMOVED again, so
// the [data-theme] CSS blocks own the palette (inline writes would
// otherwise out-rank the stylesheet forever — one stale inline --surface
// would poison every later preset). An active slot without its record
// (unrepresentable through the schema's superRefine, but defended here)
// takes the removal path: the :root palette paints, never a half-written
// theme.
import type { ReaderSettings } from "../content/schema";
import { FONT_STACKS, SPACING_PRESETS } from "./tokens";
import { CUSTOM_COLOR_PROPS, resolveCustomTheme } from "./customTheme";
import { activeCustomVersion } from "./customThemes";
import { resolveProgressRibbon } from "./progressRibbon";
import { resolveSpokenMarkers, spokenMarkerCssVars } from "./spokenMarkers";
import { resolvePalette } from "./themeResolution";
import type { ResolvedAppearance } from "./themeResolution";

export function applyTheme(s: ReaderSettings, appearance: ResolvedAppearance): void {
  const root = document.documentElement;
  const palette = resolvePalette(s.theme, appearance);
  root.dataset.theme = palette; // [data-theme] → token set (UI-SPEC §Color)
  root.dataset.appearance = appearance;
  root.style.setProperty("--font-body", FONT_STACKS[s.font]);
  root.style.setProperty("--font-size", `${s.size}px`); // body knob; headings are em-relative (UI-SPEC Dim 4)
  const preset = SPACING_PRESETS[s.spacing];
  root.style.setProperty("--line-height", String(preset.lineHeight));
  root.style.setProperty("--letter-spacing", preset.letterSpacing);
  root.style.setProperty("--word-spacing", preset.wordSpacing);
  root.style.setProperty("--measure", `${s.measure}ch`); // .article-body max-width
  // Issues #86/#120/#171 — the custom palette writes (or their removal,
  // above): the shown version of the device's custom theme.
  const activeCustom = activeCustomVersion(s, palette);
  if (activeCustom !== undefined) {
    const resolved = resolveCustomTheme(activeCustom.tokens);
    for (const prop of CUSTOM_COLOR_PROPS) {
      root.style.setProperty(prop, resolved[prop]);
    }
  } else {
    for (const prop of CUSTOM_COLOR_PROPS) {
      root.style.removeProperty(prop);
    }
  }
  // Issue #168 — the progress ribbon (a device setting): its height joins
  // the paginated page budget through --ribbon-height (0 when hidden — the
  // space goes too, so the surface's ResizeObserver repaginates), and a
  // non-theme color writes --ribbon-fill already walked to 3:1 against the
  // active surface. The theme fill removes the inline write so the theme's
  // --progress-fill paints. Issue #196 — the placement splits the height
  // into --ribbon-top / --ribbon-bottom (the other edge's share is 0), so
  // top chrome offsets and bottom chrome offsets each spend only their own
  // edge while the page budget spends the whole --ribbon-height.
  const ribbon = resolveProgressRibbon(s, appearance);
  root.dataset.progressRibbon = ribbon.visible ? "shown" : "hidden";
  root.dataset.progressRibbonPlacement = ribbon.placement;
  root.style.setProperty("--ribbon-height", `${ribbon.heightPx}px`);
  const atBottom = ribbon.placement === "bottom";
  root.style.setProperty("--ribbon-top", `${atBottom ? 0 : ribbon.heightPx}px`);
  root.style.setProperty("--ribbon-bottom", `${atBottom ? ribbon.heightPx : 0}px`);
  if (ribbon.fill !== undefined) root.style.setProperty("--ribbon-fill", ribbon.fill);
  else root.style.removeProperty("--ribbon-fill");
  // Issue #197 — the read-aloud markers' looks (device settings): style and
  // color as custom properties, colors already walked against the active
  // theme (theme-default choices reference the theme's own tokens).
  const markerVars = spokenMarkerCssVars(resolveSpokenMarkers(s, appearance));
  for (const [prop, value] of Object.entries(markerVars)) {
    root.style.setProperty(prop, value);
  }
}
