// src/reader/ProgressRibbonSettings.tsx
// Issue #168 — the progress ribbon's controls in the settings panel's
// Appearance group (GLOSSARY "Progress ribbon"): Show / Hide, thickness
// (Thin / Medium / Bold), and color (Theme default, a highlight color, or
// Custom). Device settings — a theme change never touches them.
//
// The panel's own control patterns: fieldset + legend + native radio rows
// (Typeface / Spacing), the checkbox row + help line (Show read-aloud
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
import type { ProgressRibbonColor, ProgressRibbonThickness } from "../content/schema";
import { useSettings } from "../settings/SettingsContext";
import { highlightBases } from "../settings/highlightTint";
import {
  PROGRESS_RIBBON_CUSTOM_SEED,
  resolveProgressRibbon,
  ribbonFillOn,
  ribbonPreviewSurfaces,
} from "../settings/progressRibbon";
import { PROGRESS_RIBBON_THICKNESS_PX } from "../settings/tokens";
import { useColorDraft } from "./HighlightSlotSettings";

const THICKNESS_CHOICES: ReadonlyArray<{ id: ProgressRibbonThickness; label: string }> = [
  { id: "thin", label: "Thin" },
  { id: "medium", label: "Medium" },
  { id: "bold", label: "Bold" },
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
  // Swatches show the BOLD height so the colors are legible whatever the
  // chosen thickness (the thickness rows carry their own samples).
  const swatchPx = PROGRESS_RIBBON_THICKNESS_PX.bold;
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
        Shows how far you have read, just under the header. Hiding it gives its space back to the
        page.
      </p>
      {ribbon.visible && (
        <>
          <fieldset className="settings-section">
            <legend>Ribbon thickness</legend>
            {THICKNESS_CHOICES.map((choice) => (
              <label className="settings-row" key={choice.id}>
                <input
                  type="radio"
                  name="progress-ribbon-thickness"
                  value={choice.id}
                  checked={ribbon.thickness === choice.id}
                  onChange={() => update({ progressRibbonThickness: choice.id })}
                />
                <span>{choice.label}</span>
                <RibbonSwatch
                  fill={ribbon.fill}
                  heightPx={PROGRESS_RIBBON_THICKNESS_PX[choice.id]}
                />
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
