// src/settings/spokenMarkers.ts
// Issue #197 — the read-aloud markers' looks, resolved (CONTEXT.md "Spoken
// word", "Spoken sentence"). The ONE place the stored marker fields are read:
//
//   - absence reads as the shipped look: the spoken word is fill + underline
//     in the theme's colors (--spoken-highlight under an --accent underline);
//     the spoken sentence is hidden for a word-level voice and, when shown,
//     a theme fill (--spoken-sentence-highlight). The fields are additive
//     optionals with no hydration default, so older rows and exports stay
//     byte-unchanged;
//   - the spoken word ALWAYS keeps an underline (WCAG 1.4.1 — never told
//     apart from a same-color highlight by color alone): "fill" is a fill
//     plus a thin underline;
//   - a highlight-color or custom FILL is lightness-walked until ink on it
//     keeps the palette's text target (4.5:1, or 7:1 under High Contrast) —
//     readableHighlightTint, the custom highlight's walk; an UNDERLINE color
//     is walked to the palette's non-text target against the surface
//     (nonTextColorOn — the ribbon's walk). The stored value stays the
//     reader's pick, so every theme and appearance gets a readable version.
//
// Pure — no DOM. applyTheme writes spokenMarkerCssVars onto the document;
// the settings panel paints its samples through the same functions, so
// preview = render.
import type { CSSProperties } from "react";
import type { ReaderSettings, SpokenMarkerColor, SpokenMarkerStyle } from "../content/schema";
import { namedRibbonSeed, nonTextColorOn, readableHighlightTint } from "./customTheme";
import { highlightBases } from "./highlightTint";
import type { HighlightTintBases } from "./highlightTint";
import type { ResolvedAppearance } from "./themeResolution";

export const DEFAULT_SPOKEN_WORD_STYLE: SpokenMarkerStyle = "fill-underline";
export const DEFAULT_SPOKEN_SENTENCE_STYLE: SpokenMarkerStyle = "fill";
/** The hex a marker's Custom choice starts from on its first-ever
 * activation (later activations reactivate the remembered hex). */
export const SPOKEN_MARKER_CUSTOM_SEED = "#2a8c82";

/** Which marker a setting or a sample describes. */
export type SpokenMarkerKind = "word" | "sentence";

type MarkerSettings = Pick<
  ReaderSettings,
  | "theme"
  | "customThemes"
  | "customThemeId"
  | "spokenWordStyle"
  | "spokenWordColor"
  | "spokenWordCustomColor"
  | "spokenSentenceVisible"
  | "spokenSentenceStyle"
  | "spokenSentenceColor"
  | "spokenSentenceCustomColor"
>;

/** One marker's stored choice, read with absence as the shipped default. */
export interface SpokenMarkerChoice {
  style: SpokenMarkerStyle;
  color: SpokenMarkerColor;
  customColor: string | undefined;
}

/** One marker's look on one ground: undefined colors mean the theme's own
 * tokens. */
export interface ResolvedSpokenMarker {
  style: SpokenMarkerStyle;
  /** The fill hex (walked for ink contrast), or undefined for the theme's. */
  fill: string | undefined;
  /** The underline hex (walked against the surface), or undefined for the
   * theme's accent. */
  underline: string | undefined;
}

export interface ResolvedSpokenMarkers {
  word: ResolvedSpokenMarker;
  sentence: ResolvedSpokenMarker;
  /** Whether a word-level voice also shows the spoken sentence. A voice
   * that reports only sentences shows the sentence whatever this says. */
  sentenceVisible: boolean;
}

/** The stored choice for one marker. */
export function spokenMarkerChoice(s: MarkerSettings, kind: SpokenMarkerKind): SpokenMarkerChoice {
  return kind === "word"
    ? {
        style: s.spokenWordStyle ?? DEFAULT_SPOKEN_WORD_STYLE,
        color: s.spokenWordColor ?? "theme",
        customColor: s.spokenWordCustomColor,
      }
    : {
        style: s.spokenSentenceStyle ?? DEFAULT_SPOKEN_SENTENCE_STYLE,
        color: s.spokenSentenceColor ?? "theme",
        customColor: s.spokenSentenceCustomColor,
      };
}

/** The pick's un-walked hex (undefined for the theme's colors). A Custom
 * choice without its hex is unrepresentable through the schema; defended
 * here as the theme look. */
function markerSeed(choice: Pick<SpokenMarkerChoice, "color" | "customColor">): string | undefined {
  if (choice.color === "theme") return undefined;
  if (choice.color === "custom") return choice.customColor;
  return namedRibbonSeed(choice.color);
}

/** One marker's look on one ground (preview = render: the samples call
 * this with the same choice the document resolves). */
export function resolveSpokenMarkerOn(
  choice: SpokenMarkerChoice,
  ground: HighlightTintBases,
): ResolvedSpokenMarker {
  const seed = markerSeed(choice);
  if (seed === undefined) return { style: choice.style, fill: undefined, underline: undefined };
  return {
    style: choice.style,
    fill: readableHighlightTint(seed, ground.surface, ground.ink, ground.targets?.text),
    underline: nonTextColorOn(seed, ground.surface, ground.targets?.nonText),
  };
}

/** The settings' markers, resolved against the active theme in the
 * resolved appearance. */
export function resolveSpokenMarkers(
  s: MarkerSettings,
  appearance: ResolvedAppearance,
): ResolvedSpokenMarkers {
  const ground = highlightBases(s, appearance);
  return {
    word: resolveSpokenMarkerOn(spokenMarkerChoice(s, "word"), ground),
    sentence: resolveSpokenMarkerOn(spokenMarkerChoice(s, "sentence"), ground),
    sentenceVisible: s.spokenSentenceVisible ?? false,
  };
}

const hasFill = (style: SpokenMarkerStyle) => style !== "underline";
const hasUnderline = (style: SpokenMarkerStyle) => style !== "fill";

/** The marker custom properties app.css consumes (mark.spoken-word /
 * mark.spoken-sentence and the settings samples). The spoken word's
 * underline never goes away: "fill" thins it to 1px. Where the word sits
 * inside the spoken sentence, a word without its own fill shows the
 * sentence's fill beneath it. */
export function spokenMarkerCssVars(
  markers: Pick<ResolvedSpokenMarkers, "word" | "sentence">,
): Record<string, string> {
  const { word, sentence } = markers;
  const wordBg = hasFill(word.style) ? (word.fill ?? "var(--spoken-highlight)") : "transparent";
  const sentenceBg = hasFill(sentence.style)
    ? (sentence.fill ?? "var(--spoken-sentence-highlight)")
    : "transparent";
  return {
    "--spoken-word-bg": wordBg,
    "--spoken-word-underline": word.underline ?? "var(--accent)",
    "--spoken-word-underline-width": hasUnderline(word.style) ? "2px" : "1px",
    "--spoken-word-in-sentence-bg": hasFill(word.style) ? wordBg : sentenceBg,
    "--spoken-sentence-bg": sentenceBg,
    "--spoken-sentence-decoration": hasUnderline(sentence.style) ? "underline" : "none",
    "--spoken-sentence-underline": sentence.underline ?? "var(--accent)",
  };
}

/** The same properties as an inline style (the settings samples). */
export function spokenMarkerSampleStyle(
  markers: Pick<ResolvedSpokenMarkers, "word" | "sentence">,
): CSSProperties {
  return spokenMarkerCssVars(markers) as CSSProperties;
}
