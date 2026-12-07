// src/reader/CustomThemeBuilder.tsx
// The custom-theme builder (issue #86, decision #73; issues #120/#146; the
// calm presentation #164): the disclosure section directly below the Theme
// fieldset, rendered ONLY while Custom is the theme. Issue #169: Custom's
// two slots are its Light and Dark versions; the builder edits the version
// the current appearance shows (issue #171 replaces this with a side-by-side
// Light/Dark editor). It edits the ACTIVE slot's color rows — a native
// <input type="color"> paired with a small editable hex text field, both
// writing the same token — the conditional readability message, the one-tap
// "Improve readability" nudge, and the quiet "Reset to base colors" restore.
// The OTHER slot's saved record never rides an edit.
//
// Issue #164 — the editing UI stays visual: no numerical contrast readouts
// and no room terminology. The accessibility check still runs internally —
// a SHORT message appears only while a policed pair needs attention, next
// to the "Improve readability" action. Correction never happens on its own:
// colors change ONLY when the reader presses the action; otherwise the
// chosen colors are kept exactly as set (the reader may override and keep
// reading — nothing is silently adjusted).
//
// Issue #146 — the rows group in two calm sets: the five SURFACE seeds
// (surface, raised, text, accent, hairline) and, under a "Frame" group, the
// four chrome tokens (Header background, Header text, Selected background,
// Borders and focus). A chrome row
// displays the token's EFFECTIVE value — the stored color once edited, the
// derived color before that (derive-until-edited: editing a row simply
// stores it; "Reset to base colors" drops it back to derived). The A11Y-05
// rule carries over: every row is named by its visible text label, never by
// its swatch color alone.
//
// Every change live-applies through useSettings().update (D2-03, no Save
// step): SettingsContext's effect calls applyTheme, which writes the resolved
// 23-token palette inline on documentElement; persistence rides the existing
// debounced save (Pitfall 5). The check is DEBOUNCE-ALIGNED — it evaluates a
// 400ms-settled copy of the tokens (the save debounce cadence), so a fast
// typing burst never spams the polite live region.
//
// Contrast guardrail semantics (decision #73, extended by #146; presented
// calmly per #164): the internal check polices the same pairs as before —
// text on surface, accent on surface, band text on band, band text on the
// lit board, band text on the solid fill (4.5:1 each), brass on the paper
// and lit brass on the band (3:1 non-text) — but reports only a single
// short message when any pair is below its threshold, plus the
// "Improve readability" action, which nudges the OFFENDING token only
// (src/settings/customTheme.ts fixContrastPairs).
//
// Semantics: a native <details>/<summary> disclosure (keyboard-operable for
// free), native color inputs — no ARIA re-implementation anywhere. The
// reduced-motion posture is inherited: token swaps are instant inline
// writes; no transitions are added here (A11Y-06).
import { useEffect, useState } from "react";
import { resolvePalette } from "../settings/themeResolution";
import { useSettings } from "../settings/SettingsContext";
// Issue #98 (decision #96) — the ONE polite status-region primitive.
import { StatusRegion } from "../ui/StatusRegion";
import {
  AA_NON_TEXT_RATIO,
  AA_TEXT_RATIO,
  CHROME_TOKEN_PROPS,
  activeSlotOf,
  activeSlotTheme,
  contrastRatio,
  fixContrastPairs,
  resolveCustomTheme,
  seedCustomTheme,
  slotThemePatch,
} from "../settings/customTheme";
import type { ChromeTokenKey } from "../settings/customTheme";
import type { CustomThemeTokens } from "../content/schema";

/** The five surface-seed rows, in stored order. `key` is the REQUIRED
 * CustomThemeTokens field name (the chrome keys are the optional group
 * below); `label` is the visible row text and the accessible-name stem. */
const TOKEN_ROWS: ReadonlyArray<{
  key: "surface" | "surfaceRaised" | "ink" | "accent" | "hairline";
  label: string;
}> = [
  { key: "surface", label: "Surface" },
  { key: "surfaceRaised", label: "Raised surface" },
  { key: "ink", label: "Text" },
  { key: "accent", label: "Accent" },
  { key: "hairline", label: "Hairline" },
];

/** Issue #146 — the four chrome rows (the "Frame" group): the band, its
 * signage white, the lit current-location board, and the metal rules.
 * `key` is the OPTIONAL CustomThemeTokens field — absent means "currently
 * derived"; the row's CSS property comes from the ONE shared
 * CHROME_TOKEN_PROPS map. */
const CHROME_ROWS: ReadonlyArray<{
  key: ChromeTokenKey;
  label: string;
}> = [
  { key: "board", label: "Header background" },
  { key: "boardText", label: "Header text" },
  { key: "lit", label: "Selected background" },
  { key: "brass", label: "Borders and focus" },
];

const CHECK_DEBOUNCE_MS = 400; // the SettingsContext save cadence (Pitfall 5)

/** Settle a fast-changing value before it drives the live region. */
function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** Accept optional leading "#" + exactly 6 hex digits. Returns the canonical
 * lowercase "#rrggbb" form, or null while the draft is not (yet) a complete
 * valid hex — the committed token never half-applies. */
function normalizeHex(raw: string): string | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim());
  const digits = m?.[1];
  return digits ? `#${digits.toLowerCase()}` : null;
}

/** One color row: visible label + native color picker + editable hex field.
 * The hex field keeps a local DRAFT so partially-typed values display while
 * being typed (the committed token never snaps the field mid-edit); a valid
 * draft commits immediately and the draft clears back to the stored value. */
function TokenRow({
  idStem,
  label,
  value,
  onChange,
}: {
  idStem: string;
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // The visible text is a real <label htmlFor> bound to the hex field (its
  // click focuses the field); the hex field's aria-label keeps the fuller
  // "{label} hex value" name — which contains the visible text, so
  // WCAG 2.5.3 Label-in-Name holds. The color input has no visible text
  // of its own and names itself "{label} color".
  return (
    <div className="custom-theme-row">
      <label className="custom-theme-token-label" htmlFor={`${idStem}-hex`}>
        {label}
      </label>
      <input
        type="color"
        className="custom-theme-swatch"
        aria-label={`${label} color`}
        value={value}
        onChange={(e) => {
          const hex = normalizeHex(e.currentTarget.value);
          if (hex) onChange(hex);
        }}
      />
      <input
        type="text"
        id={`${idStem}-hex`}
        className="custom-theme-hex"
        aria-label={`${label} hex value`}
        spellCheck={false}
        autoComplete="off"
        value={draft ?? value}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          setDraft(raw);
          const hex = normalizeHex(raw);
          if (hex) {
            onChange(hex);
            setDraft(null); // snap the field to the canonical committed form
          }
        }}
        onBlur={() => setDraft(null)}
      />
    </div>
  );
}

export function CustomThemeBuilder() {
  const { settings, resolvedAppearance, update } = useSettings();
  // Issue #120 — the builder edits the ACTIVE slot only (issue #169: the
  // version the appearance shows); the other slot's record rides untouched. Hooks
  // run unconditionally (rules of hooks); the early return below only
  // guards the render. The builder is mounted only under an active custom
  // slot, where the schema's superRefine guarantees the slot's record is
  // present — the guard keeps TS honest without inventing fallback state.
  const palette = resolvePalette(settings.theme, resolvedAppearance);
  const slot = activeSlotOf(palette);
  const customTheme = activeSlotTheme(settings, palette);
  const tokens = customTheme?.tokens;
  const settled = useDebouncedValue(tokens, CHECK_DEBOUNCE_MS);

  if (!customTheme || slot === undefined || !tokens) return null;

  const setToken = (key: keyof CustomThemeTokens, hex: string) => {
    update(slotThemePatch(slot, { ...customTheme, tokens: { ...tokens, [key]: hex } }));
  };

  // The internal check (#164 — invisible unless a pair needs attention)
  // evaluates the debounce-settled tokens — the save cadence, so the polite
  // region's announcements never spam. (The builder only mounts with tokens
  // present, so settled is defined; the ?? tokens fallback keeps types
  // honest without an assertion.)
  const checked = settled ?? tokens;
  const checkedResolved = resolveCustomTheme(checked);
  const inkRatio = contrastRatio(checked.ink, checked.surface);
  const accentRatio = contrastRatio(checked.accent, checked.surface);
  const bandTextRatio = contrastRatio(checkedResolved["--board-text"], checkedResolved["--board"]);
  const litRatio = contrastRatio(checkedResolved["--board-text"], checkedResolved["--lit"]);
  const fillRatio = contrastRatio(
    checkedResolved["--board-text"],
    checkedResolved["--accent-strong"],
  );
  const brassRatio = contrastRatio(checkedResolved["--brass"], checked.surface);
  const brassRaisedRatio = contrastRatio(checkedResolved["--brass"], checked.surfaceRaised);
  const bandSoftRatio = contrastRatio(checkedResolved["--board-soft"], checkedResolved["--board"]);
  const brassBrightRatio = contrastRatio(
    checkedResolved["--brass-bright"],
    checkedResolved["--board"],
  );
  const anyFailing =
    inkRatio < AA_TEXT_RATIO ||
    accentRatio < AA_TEXT_RATIO ||
    bandTextRatio < AA_TEXT_RATIO ||
    litRatio < AA_TEXT_RATIO ||
    fillRatio < AA_TEXT_RATIO ||
    brassRatio < AA_NON_TEXT_RATIO ||
    brassRaisedRatio < AA_NON_TEXT_RATIO ||
    bandSoftRatio < AA_TEXT_RATIO ||
    brassBrightRatio < AA_NON_TEXT_RATIO;

  const improveReadability = () => {
    update(slotThemePatch(slot, { ...customTheme, tokens: fixContrastPairs(tokens) }));
  };

  const resetToBase = () => {
    update(slotThemePatch(slot, seedCustomTheme(customTheme.baseTheme)));
  };

  // The chrome rows display each token's EFFECTIVE value — the stored color
  // once edited, the derived color before that — resolved from the LIVE
  // tokens (rows are controls, not the live region; they follow every edit
  // instantly, exactly like the five seed rows above).
  const liveResolved = resolveCustomTheme(tokens);

  return (
    <details className="custom-theme-builder" open>
      <summary>Customize colors</summary>
      <p className="settings-help">
        {`Editing the ${resolvedAppearance === "dark" ? "Dark" : "Light"} version. `}
        Choose your colors; the rest of the page adapts automatically.
      </p>
      <div className="custom-theme-rows">
        {TOKEN_ROWS.map(({ key, label }) => (
          <TokenRow
            key={key}
            idStem={key}
            label={label}
            value={tokens[key]}
            onChange={(hex) => setToken(key, hex)}
          />
        ))}
      </div>
      {/* Issue #146/#164 — the chrome group: four more rows under one
          plainly named fieldset, so the five-row calm above holds. The help
          copy's promise extends here: an untouched row shows the derived
          value. */}
      <fieldset className="custom-theme-group">
        <legend>Frame</legend>
        <div className="custom-theme-rows">
          {CHROME_ROWS.map(({ key, label }) => (
            <TokenRow
              key={key}
              idStem={key}
              label={label}
              value={liveResolved[CHROME_TOKEN_PROPS[key]]}
              onChange={(hex) => setToken(key, hex)}
            />
          ))}
        </div>
      </fieldset>
      {/* The ONE polite region for the policed pairs (the D2-13 status
          pattern, the ONE StatusRegion primitive — issue #98): a SHORT
          message appears only while a pair needs attention (#164 — no
          per-pair readouts, no numbers); silence IS the healthy state. The
          check runs on the debounce-settled tokens; the message announces
          politely and clears when the pairs clear. Correction is never
          automatic — the colors move only via the "Improve readability"
          action below. */}
      <StatusRegion>
        {anyFailing && (
          <p className="custom-theme-warning">Some color combinations may be hard to read.</p>
        )}
      </StatusRegion>
      <div className="custom-theme-actions">
        {anyFailing && (
          <button type="button" className="btn btn-quiet" onClick={improveReadability}>
            Improve readability
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={resetToBase}>
          Reset to base colors
        </button>
      </div>
    </details>
  );
}
