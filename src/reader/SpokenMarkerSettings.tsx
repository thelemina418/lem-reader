// src/reader/SpokenMarkerSettings.tsx
// Issue #197 — the read-aloud markers' controls in the settings panel's
// Read-aloud group (CONTEXT.md "Spoken word", "Spoken sentence"): for each
// marker a Style (Fill / Underline / Fill + underline) and a Color (Theme
// default, a highlight color, or Custom); the Spoken sentence also gets a
// Show checkbox (off by default). Device settings — a theme change never
// touches them.
//
// The progress ribbon's control patterns (ProgressRibbonSettings): fieldset
// + legend + native radio rows, the native color input with its
// commit-on-settle draft (useColorDraft — one settings write per settle,
// never one per picker tick), and Light / Dark previews for Custom.
//
// Every sample paints through resolveSpokenMarkerOn + spokenMarkerCssVars —
// the same functions applyTheme writes — and shares app.css's marker rules
// (.spoken-word-sample / .spoken-sentence-sample), so preview = render. The
// samples are decorative (aria-hidden) spans, never <mark>: the reader's
// marks stay the only mark.spoken-* in the document. The visible text label
// names each choice (A11Y-05).
import type { CSSProperties } from "react";
import { HIGHLIGHT_COLOR_CHOICES } from "../annotations/highlightColors";
import type { ReaderSettings, SpokenMarkerColor, SpokenMarkerStyle } from "../content/schema";
import { useSettings } from "../settings/SettingsContext";
import { highlightBases } from "../settings/highlightTint";
import type { HighlightTintBases } from "../settings/highlightTint";
import {
  SPOKEN_MARKER_CUSTOM_SEED,
  resolveSpokenMarkerOn,
  spokenMarkerChoice,
  spokenMarkerCssVars,
} from "../settings/spokenMarkers";
import type { SpokenMarkerChoice, SpokenMarkerKind } from "../settings/spokenMarkers";
import { useColorDraft } from "./HighlightSlotSettings";

const STYLE_CHOICES: ReadonlyArray<{ id: SpokenMarkerStyle; label: string }> = [
  { id: "fill", label: "Fill" },
  { id: "underline", label: "Underline" },
  { id: "fill-underline", label: "Fill + underline" },
];

/** One marker's change, written to that marker's stored fields. */
function markerPatch(
  kind: SpokenMarkerKind,
  part: { style?: SpokenMarkerStyle; color?: SpokenMarkerColor; customColor?: string },
): Partial<ReaderSettings> {
  const patch: Partial<ReaderSettings> = {};
  if (kind === "word") {
    if (part.style !== undefined) patch.spokenWordStyle = part.style;
    if (part.color !== undefined) patch.spokenWordColor = part.color;
    if (part.customColor !== undefined) patch.spokenWordCustomColor = part.customColor;
  } else {
    if (part.style !== undefined) patch.spokenSentenceStyle = part.style;
    if (part.color !== undefined) patch.spokenSentenceColor = part.color;
    if (part.customColor !== undefined) patch.spokenSentenceCustomColor = part.customColor;
  }
  return patch;
}

const LABELS: Record<SpokenMarkerKind, { legend: string; noun: string }> = {
  word: { legend: "Spoken word", noun: "word" },
  sentence: { legend: "Spoken sentence", noun: "sentence" },
};

/** A decorative sample of one marker on a ground: the shared marker rules,
 * painted with that choice's walked colors. */
function MarkerSample({
  kind,
  choice,
  ground,
  onGround = false,
}: {
  kind: SpokenMarkerKind;
  choice: SpokenMarkerChoice;
  ground: HighlightTintBases;
  /** Paint the tile with the ground's own surface and ink (the Light / Dark
   * previews); otherwise the tile is the live page. */
  onGround?: boolean;
}) {
  const resolved = resolveSpokenMarkerOn(choice, ground);
  const vars = spokenMarkerCssVars({ word: resolved, sentence: resolved }) as CSSProperties;
  const tile: CSSProperties | undefined = onGround
    ? { background: ground.surface, color: ground.ink }
    : undefined;
  return (
    <span className="spoken-marker-swatch" style={tile} aria-hidden="true">
      <span
        className={kind === "word" ? "spoken-word-sample" : "spoken-sentence-sample"}
        style={vars}
      >
        Aa
      </span>
    </span>
  );
}

function MarkerControls({ kind }: { kind: SpokenMarkerKind }) {
  const { settings, resolvedAppearance, update } = useSettings();
  const { legend, noun } = LABELS[kind];
  const choice = spokenMarkerChoice(settings, kind);
  const storedCustom = choice.customColor;
  const { colorDraft, trackColorTick, cancelColorDraft } = useColorDraft({
    committed: storedCustom,
    onPatch: ({ customColor }) => update(markerPatch(kind, { customColor })),
  });
  const ground = highlightBases(settings, resolvedAppearance);
  const customHex = colorDraft ?? storedCustom ?? SPOKEN_MARKER_CUSTOM_SEED;
  const withColor = (color: SpokenMarkerColor, customColor?: string): SpokenMarkerChoice => ({
    ...choice,
    color,
    customColor,
  });
  const customChoice = withColor("custom", customHex);
  const lightGround = highlightBases(settings, "light");
  const darkGround = highlightBases(settings, "dark");

  const onColor = (next: SpokenMarkerColor) => {
    // The named / theme pick is the later intent: drop any in-flight drag
    // so its settle cannot resurrect the custom color (the #219 rule).
    if (next !== "custom") cancelColorDraft();
    update(
      markerPatch(
        kind,
        next === "custom" ? { color: "custom", customColor: customHex } : { color: next },
      ),
    );
  };

  return (
    <>
      <fieldset className="settings-section">
        <legend>{legend} style</legend>
        {STYLE_CHOICES.map((style) => (
          <label className="settings-row" key={style.id}>
            <input
              type="radio"
              name={`spoken-${kind}-style`}
              value={style.id}
              checked={choice.style === style.id}
              onChange={() => update(markerPatch(kind, { style: style.id }))}
            />
            <span>{style.label}</span>
            <MarkerSample kind={kind} choice={{ ...choice, style: style.id }} ground={ground} />
          </label>
        ))}
        {kind === "word" && (
          <p className="settings-help">The spoken word always keeps an underline.</p>
        )}
      </fieldset>
      <fieldset className="settings-section">
        <legend>{legend} color</legend>
        <label className="settings-row">
          <input
            type="radio"
            name={`spoken-${kind}-color`}
            value="theme"
            checked={choice.color === "theme"}
            onChange={() => onColor("theme")}
          />
          <span>Theme default</span>
          <MarkerSample kind={kind} choice={withColor("theme")} ground={ground} />
        </label>
        {HIGHLIGHT_COLOR_CHOICES.map((color) => (
          <label className="settings-row" key={color.id}>
            <input
              type="radio"
              name={`spoken-${kind}-color`}
              value={color.id}
              checked={choice.color === color.id}
              onChange={() => onColor(color.id)}
            />
            <span>{color.label}</span>
            <MarkerSample kind={kind} choice={withColor(color.id)} ground={ground} />
          </label>
        ))}
        <label className="settings-row">
          <input
            type="radio"
            name={`spoken-${kind}-color`}
            value="custom"
            checked={choice.color === "custom"}
            onChange={() => onColor("custom")}
          />
          <span>Custom</span>
          <MarkerSample kind={kind} choice={customChoice} ground={ground} />
        </label>
        {choice.color === "custom" && (
          <div className="highlight-slot-custom-row">
            <label className="highlight-slot-editor-field">
              <span>Custom color</span>
              <input
                type="color"
                value={customHex}
                aria-label={`Spoken ${noun} custom color`}
                onChange={(e) => trackColorTick(e.currentTarget.value)}
              />
            </label>
            {/* Both appearances: the one hex, walked so the text on it stays
                readable on a light and on a dark page. */}
            <div className="ribbon-previews">
              <span className="ribbon-preview">
                <span>Light</span>
                <MarkerSample kind={kind} choice={customChoice} ground={lightGround} onGround />
              </span>
              <span className="ribbon-preview">
                <span>Dark</span>
                <MarkerSample kind={kind} choice={customChoice} ground={darkGround} onGround />
              </span>
            </div>
          </div>
        )}
        <p className="settings-help">
          Colors are adjusted so the text stays readable on every theme.
        </p>
      </fieldset>
    </>
  );
}

export function SpokenMarkerSettings() {
  const { settings, update } = useSettings();
  return (
    <>
      <MarkerControls kind="word" />
      <fieldset className="settings-section">
        <legend>Spoken sentence</legend>
        <label className="settings-row">
          <input
            type="checkbox"
            checked={settings.spokenSentenceVisible ?? false}
            onChange={(e) => update({ spokenSentenceVisible: e.currentTarget.checked })}
            aria-describedby="spoken-sentence-help"
          />
          <span>Show the spoken sentence</span>
        </label>
        <p id="spoken-sentence-help" className="settings-help">
          Marks the whole sentence beneath the spoken word. Voices that can’t follow single words
          always show the sentence.
        </p>
      </fieldset>
      <MarkerControls kind="sentence" />
    </>
  );
}
