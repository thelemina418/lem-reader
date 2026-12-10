// src/reader/ProgressRibbonSettings.tsx
// Issue #168 — the progress ribbon's controls in the settings panel's
// Appearance group (GLOSSARY "Progress ribbon"): Show / Hide, thickness
// (issue #196: a 2–32px slider with its value and a live sample at that
// height), placement (Top / Bottom), and color (Theme default, a highlight
// color, or Custom). Device settings — a theme change never touches them.
//
// The panel's own control patterns: fieldset + legend + native radio rows
// (Typeface / Spacing), the legend-valued native range (Text size), the
// checkbox row + help line (Show read-aloud
// controls), and the slot editor's native color input with its
// commit-on-settle draft (useColorDraft — one settings write per settle,
// never one per picker tick). Dependent controls render only while the
// ribbon is shown (the read-aloud precedent).
//
// Every swatch paints through ribbonFillOn — the same walk applyTheme
// writes — so preview = render. The swatches are decorative (aria-hidden):
// the visible text label names each choice (A11Y-05).
import type { CSSProperties } from "react";
import { HIGHLIGHT_COLOR_CHOICES } from "../annotations/highlightColors";
import type { ProgressRibbonColor, ProgressRibbonPlacement } from "../content/schema";
import { useSettings } from "../settings/SettingsContext";
import { highlightBases } from "../settings/highlightTint";
import {
  PROGRESS_RIBBON_CUSTOM_SEED,
  resolveProgressRibbon,
  ribbonFillOn,
  ribbonPreviewSurfaces,
} from "../settings/progressRibbon";
import { PROGRESS_RIBBON_THICKNESS_RANGE } from "../settings/tokens";
import { useColorDraft } from "./HighlightSlotSettings";

const PLACEMENT_CHOICES: ReadonlyArray<{ id: ProgressRibbonPlacement; label: string }> = [
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
];

/** A decorative ribbon sample: the fill on its surface at the ribbon's
 * thickness. An undefined fill paints the theme's --progress-fill. */
function RibbonSwatch({
  fill,
  surface,
  heightPx,
}: {
  fill: string | undefined;
  surface?: string;
  heightPx: number;
}) {
  const style: CSSProperties = {
    background: fill ?? "var(--progress-fill)",
    height: `${heightPx}px`,
  };
  return (
    <span
      className="ribbon-swatch"
      style={surface !== undefined ? { background: surface } : undefined}
      aria-hidden="true"
    >
      <span className="ribbon-swatch-fill" style={style} />
    </span>
  );
}

export function ProgressRibbonSettings() {
  const { settings, resolvedAppearance, update } = useSettings();
  const ribbon = resolveProgressRibbon(settings, resolvedAppearance);
  const color: ProgressRibbonColor = settings.progressRibbonColor ?? "theme";
  const storedCustom = settings.progressRibbonCustomColor;
  const { colorDraft, trackColorTick, cancelColorDraft } = useColorDraft({
    committed: storedCustom,
    onPatch: ({ customColor }) => update({ progressRibbonCustomColor: customColor }),
  });
  const ground = highlightBases(settings, resolvedAppearance);
  // Color swatches show a fixed 6px so the colors are legible whatever the
  // chosen thickness (the thickness slider carries its own live sample).
  const swatchPx = 6;
  const customHex = colorDraft ?? storedCustom ?? PROGRESS_RIBBON_CUSTOM_SEED;
  const customView = {
    ...settings,
    progressRibbonColor: "custom" as const,
    progressRibbonCustomColor: customHex,
  };
  const previewSurfaces = ribbonPreviewSurfaces(settings);

  const onColor = (next: ProgressRibbonColor) => {
    // The named / theme pick is the later intent: drop any in-flight drag
    // so its settle cannot resurrect the custom color (the #219 rule).
    if (next !== "custom") cancelColorDraft();
    update(
      next === "custom"
        ? { progressRibbonColor: "custom", progressRibbonCustomColor: customHex }
        : { progressRibbonColor: next },
    );
  };

  return (
    <fieldset className="settings-section">
      <legend>Progress ribbon</legend>
      <label className="settings-row">
        <input
          type="checkbox"
          checked={ribbon.visible}
          onChange={(e) => update({ progressRibbonVisible: e.currentTarget.checked })}
          aria-describedby="progress-ribbon-help"
        />
        <span>Show progress ribbon</span>
      </label>
      <p id="progress-ribbon-help" className="settings-help">
        Shows how far you have read, under the header or along the bottom edge. Hiding it gives its
        space back to the page.
      </p>
      {ribbon.visible && (
        <>
          <fieldset className="settings-section">
            <legend>
              Ribbon thickness <span className="settings-value">{ribbon.thicknessPx} px</span>
            </legend>
            {/* Issue #196 — whole pixels, 2–32. Arrow keys step 1px; the
                value is announced with its unit (aria-valuetext). The
                sample below paints at the chosen height — preview = render. */}
            <input
              type="range"
              name="progress-ribbon-thickness"
              min={PROGRESS_RIBBON_THICKNESS_RANGE.min}
              max={PROGRESS_RIBBON_THICKNESS_RANGE.max}
              step={PROGRESS_RIBBON_THICKNESS_RANGE.step}
              value={ribbon.thicknessPx}
              aria-label="Ribbon thickness"
              aria-valuetext={`${ribbon.thicknessPx} px`}
              onChange={(e) => {
                const next = Number(e.currentTarget.value);
                if (
                  Number.isInteger(next) &&
                  next >= PROGRESS_RIBBON_THICKNESS_RANGE.min &&
                  next <= PROGRESS_RIBBON_THICKNESS_RANGE.max
                ) {
                  update({ progressRibbonThicknessPx: next });
                }
              }}
            />
            <span className="ribbon-thickness-sample" aria-hidden="true">
              <span
                className="ribbon-swatch-fill"
                style={{
                  background: ribbon.fill ?? "var(--progress-fill)",
                  height: `${ribbon.thicknessPx}px`,
                }}
              />
            </span>
          </fieldset>
          <fieldset className="settings-section">
            <legend>Ribbon placement</legend>
            {PLACEMENT_CHOICES.map((choice) => (
              <label className="settings-row" key={choice.id}>
                <input
                  type="radio"
                  name="progress-ribbon-placement"
                  value={choice.id}
                  checked={ribbon.placement === choice.id}
                  onChange={() => update({ progressRibbonPlacement: choice.id })}
                />
                <span>{choice.label}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="settings-section">
            <legend>Ribbon color</legend>
            <label className="settings-row">
              <input
                type="radio"
                name="progress-ribbon-color"
                value="theme"
                checked={color === "theme"}
                onChange={() => onColor("theme")}
              />
              <span>Theme default</span>
              <RibbonSwatch fill={undefined} heightPx={swatchPx} />
            </label>
            {HIGHLIGHT_COLOR_CHOICES.map((choice) => (
              <label className="settings-row" key={choice.id}>
                <input
                  type="radio"
                  name="progress-ribbon-color"
                  value={choice.id}
                  checked={color === choice.id}
                  onChange={() => onColor(choice.id)}
                />
                <span>{choice.label}</span>
                <RibbonSwatch
                  fill={ribbonFillOn({ ...settings, progressRibbonColor: choice.id }, ground)}
                  heightPx={swatchPx}
                />
              </label>
            ))}
            <label className="settings-row">
              <input
                type="radio"
                name="progress-ribbon-color"
                value="custom"
                checked={color === "custom"}
                onChange={() => onColor("custom")}
              />
              <span>Custom</span>
              <RibbonSwatch fill={ribbonFillOn(customView, ground)} heightPx={swatchPx} />
            </label>
            {color === "custom" && (
              <div className="highlight-slot-custom-row">
                <label className="highlight-slot-editor-field">
                  <span>Custom color</span>
                  <input
                    type="color"
                    value={customHex}
                    aria-label="Ribbon custom color"
                    onChange={(e) => trackColorTick(e.currentTarget.value)}
                  />
                </label>
                {/* Both appearances: the one hex, walked to the theme's non-text
                    target (3:1; 4.5:1 under High Contrast) on a light
                    and on a dark page. */}
                <div className="ribbon-previews">
                  <span className="ribbon-preview">
                    <span>Light</span>
                    <RibbonSwatch
                      fill={ribbonFillOn(customView, previewSurfaces.light)}
                      surface={previewSurfaces.light.surface}
                      heightPx={swatchPx}
                    />
                  </span>
                  <span className="ribbon-preview">
                    <span>Dark</span>
                    <RibbonSwatch
                      fill={ribbonFillOn(customView, previewSurfaces.dark)}
                      surface={previewSurfaces.dark.surface}
                      heightPx={swatchPx}
                    />
                  </span>
                </div>
              </div>
            )}
            <p className="settings-help">
              Colors are adjusted so the ribbon stays visible on every theme.
            </p>
          </fieldset>
        </>
      )}
    </fieldset>
  );
}
