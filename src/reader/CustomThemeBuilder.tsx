// src/reader/CustomThemeBuilder.tsx
// The custom-theme builder (issue #86, decision #73; issues #120/#146; the
// calm presentation #164): the disclosure section directly below the Theme
// fieldset, rendered ONLY while a custom theme is the theme.
//
// Issue #171 (ADR 0022) — the device's NAMED custom theme is edited here:
// its name (rename), BOTH its versions side by side (Light, then Dark —
// stacked at narrow widths), and Delete. Each version has its own live
// preview, its own color rows — a native <input type="color"> paired with a
// small editable hex text field, both writing the same token — its own
// readability message + "Improve readability" nudge, and its own "Reset to
// base colors". The versions are edited independently: an edit to one never
// rides into the other, and neither is derived from the other.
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
import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { useSettings } from "../settings/SettingsContext";
// Issue #98 (decision #96) — the ONE polite status-region primitive.
import { StatusRegion } from "../ui/StatusRegion";
import {
  AA_NON_TEXT_RATIO,
  AA_TEXT_RATIO,
  CHROME_TOKEN_PROPS,
  contrastRatio,
  fixContrastPairs,
  resolveCustomTheme,
  seedCustomTheme,
} from "../settings/customTheme";
import type { ChromeTokenKey, ResolvedCustomTheme } from "../settings/customTheme";
import {
  MAX_CUSTOM_THEME_NAME_LENGTH,
  activeCustomTheme,
  deleteCustomTheme,
  fallbackTheme,
  renameCustomTheme,
  setCustomThemeVersion,
  themeSourceName,
} from "../settings/customThemes";
import type { ResolvedAppearance } from "../settings/themeResolution";
import type { CustomTheme, CustomThemeTokens } from "../content/schema";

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

/** The version names, as the reader reads them. */
const VERSION_LABEL: Record<ResolvedAppearance, string> = { light: "Light", dark: "Dark" };

/** True when any policed pair of a version sits below its threshold (#164
 * — the check stays internal; only the short message surfaces). */
function hasHardToReadPair(tokens: CustomThemeTokens): boolean {
  const r = resolveCustomTheme(tokens);
  const text = (a: string, b: string) => contrastRatio(a, b) < AA_TEXT_RATIO;
  const nonText = (a: string, b: string) => contrastRatio(a, b) < AA_NON_TEXT_RATIO;
  return (
    text(tokens.ink, tokens.surface) ||
    text(tokens.accent, tokens.surface) ||
    text(r["--board-text"], r["--board"]) ||
    text(r["--board-text"], r["--lit"]) ||
    text(r["--board-text"], r["--accent-strong"]) ||
    nonText(r["--brass"], tokens.surface) ||
    nonText(r["--brass"], tokens.surfaceRaised) ||
    text(r["--board-soft"], r["--board"]) ||
    nonText(r["--brass-bright"], r["--board"])
  );
}

/** The preview's palette as scoped custom properties: the sample below
 * paints with the SAME token names the app does, so it shows exactly what
 * this version will look like (values are resolveCustomTheme hex output —
 * they reach the DOM only as CSS custom property values). */
function previewVars(resolved: ResolvedCustomTheme): CSSProperties {
  const vars: Record<string, string> = {};
  for (const [prop, hex] of Object.entries(resolved)) vars[prop] = hex;
  return vars as CSSProperties;
}

/** Issue #171 — one version's editor: live preview, the color rows, the
 * readability message, Improve readability, Reset to base colors. */
function VersionEditor({
  theme,
  appearance,
}: {
  theme: CustomTheme;
  appearance: ResolvedAppearance;
}) {
  const { update } = useSettings();
  const version = appearance === "dark" ? theme.dark : theme.light;
  const tokens = version.tokens;
  // The check is DEBOUNCE-ALIGNED (the save cadence), so the polite region's
  // announcements never spam during a typing burst.
  const settled = useDebouncedValue(tokens, CHECK_DEBOUNCE_MS);
  const label = VERSION_LABEL[appearance];
  const stem = `${appearance}`;

  const store = (next: CustomThemeTokens | null) => {
    const record =
      next === null ? seedCustomTheme(version.baseTheme) : { ...version, tokens: next };
    update((latest) => setCustomThemeVersion(latest, theme.id, appearance, record));
  };
  const setToken = (key: keyof CustomThemeTokens, hex: string) => store({ ...tokens, [key]: hex });
  const anyFailing = hasHardToReadPair(settled);
  // The chrome rows display each token's EFFECTIVE value — the stored color
  // once edited, the derived color before that — and the preview paints the
  // whole resolved palette, both from the LIVE tokens.
  const liveResolved = resolveCustomTheme(tokens);

  return (
    <fieldset className="custom-theme-version" data-version={appearance}>
      <legend>{`${label} version`}</legend>
      {/* The live preview: a small page in this version's colors. Decorative
          (the rows carry every value by name — A11Y-05), so it is hidden
          from assistive technology. */}
      <div className="custom-theme-preview" style={previewVars(liveResolved)} aria-hidden="true">
        <div className="custom-theme-preview-band">Chapter One</div>
        <div className="custom-theme-preview-page">
          <p>
            A calm page with <mark>a highlight</mark> and <u>a link</u>.
          </p>
          <p className="custom-theme-preview-soft">Secondary text</p>
        </div>
      </div>
      <div className="custom-theme-rows">
        {TOKEN_ROWS.map(({ key, label: rowLabel }) => (
          <TokenRow
            key={key}
            idStem={`${stem}-${key}`}
            label={rowLabel}
            value={tokens[key]}
            onChange={(hex) => setToken(key, hex)}
          />
        ))}
      </div>
      {/* Issue #146/#164 — the chrome group: four more rows under one
          plainly named fieldset. An untouched row shows the derived value. */}
      <fieldset className="custom-theme-group">
        <legend>Frame</legend>
        <div className="custom-theme-rows">
          {CHROME_ROWS.map(({ key, label: rowLabel }) => (
            <TokenRow
              key={key}
              idStem={`${stem}-${key}`}
              label={rowLabel}
              value={liveResolved[CHROME_TOKEN_PROPS[key]]}
              onChange={(hex) => setToken(key, hex)}
            />
          ))}
        </div>
      </fieldset>
      {/* One polite region per version (the D2-13 status pattern, the ONE
          StatusRegion primitive — issue #98): a SHORT message appears only
          while a pair of THIS version needs attention (#164 — no numbers);
          silence IS the healthy state. Correction is never automatic. */}
      <StatusRegion>
        {anyFailing && (
          <p className="custom-theme-warning">
            {`Some color combinations in the ${label} version may be hard to read.`}
          </p>
        )}
      </StatusRegion>
      <div className="custom-theme-actions">
        {anyFailing && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => store(fixContrastPairs(tokens))}
          >
            {`Improve readability (${label})`}
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={() => store(null)}>
          {`Reset ${label} to base colors`}
        </button>
      </div>
    </fieldset>
  );
}

/** Issue #171 — the name field. A local DRAFT keeps whatever is typed on
 * screen; any non-empty (trimmed) draft is the name, and leaving the field
 * while it is empty restores the stored name (a custom theme is never
 * nameless). */
function NameField({
  theme,
  focusOnMount,
  readerActedRef,
}: {
  theme: CustomTheme;
  focusOnMount: boolean;
  readerActedRef: RefObject<boolean>;
}) {
  const { update } = useSettings();
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!focusOnMount || readerActedRef.current) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusOnMount, readerActedRef]);
  return (
    <div className="custom-theme-name">
      <label htmlFor={id}>Theme name</label>
      <input
        ref={inputRef}
        id={id}
        type="text"
        className="custom-theme-name-input"
        autoComplete="off"
        maxLength={MAX_CUSTOM_THEME_NAME_LENGTH}
        value={draft ?? theme.name}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          setDraft(raw);
          update((latest) => renameCustomTheme(latest, theme.id, raw) ?? {});
        }}
        onBlur={() => setDraft(null)}
      />
    </div>
  );
}

/** Issue #171 — Delete, with an inline confirmation that names where the
 * device lands (the fallback: the theme this one was duplicated from, else
 * Reading Room — appearance kept). */
function DeleteTheme({ theme, onDeleted }: { theme: CustomTheme; onDeleted: () => void }) {
  const { settings, update } = useSettings();
  const [confirming, setConfirming] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const promptId = useId();
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);
  const list = settings.customThemes ?? [];
  const landing = fallbackTheme(
    theme.id,
    list.filter((t) => t.id !== theme.id),
    list,
  );
  const landingName = themeSourceName(settings, landing.customThemeId ?? landing.theme);
  if (!confirming) {
    return (
      <div className="custom-theme-delete">
        <button
          ref={deleteRef}
          type="button"
          className="btn btn-quiet"
          onClick={() => setConfirming(true)}
        >
          Delete theme
        </button>
      </div>
    );
  }
  return (
    <div className="custom-theme-delete" role="group" aria-labelledby={promptId}>
      <p id={promptId} className="custom-theme-delete-prompt">
        {`Delete “${theme.name}”? This device switches to ${landingName}.`}
      </p>
      <div className="custom-theme-actions">
        <button
          type="button"
          className="btn btn-destructive"
          onClick={() => {
            update((latest) => deleteCustomTheme(latest, theme.id));
            onDeleted();
          }}
        >
          Delete
        </button>
        <button
          ref={keepRef}
          type="button"
          className="btn btn-quiet"
          onClick={() => {
            setConfirming(false);
            // Focus returns to the control that opened the confirmation.
            window.requestAnimationFrame(() => deleteRef.current?.focus());
          }}
        >
          Keep theme
        </button>
      </div>
    </div>
  );
}

export function CustomThemeBuilder({
  startOpen = false,
  focusName = false,
  readerActedRef,
  onDeleted,
}: {
  /** Open the disclosure on mount (a theme the reader just duplicated). */
  startOpen?: boolean;
  /** Move focus into the name field on mount (right after Duplicate). */
  focusName?: boolean;
  /** Issue #296 — true once the reader has pressed or typed since Duplicate:
   * an editor that loads late then leaves focus where it is. */
  readerActedRef: RefObject<boolean>;
  /** Called after Delete — the panel moves focus to the theme it landed on. */
  onDeleted: () => void;
}) {
  const { settings } = useSettings();
  const theme = activeCustomTheme(settings);
  if (theme === undefined) return null;
  return (
    <details className="custom-theme-builder" open={startOpen || undefined}>
      <summary>Customize colors</summary>
      <NameField theme={theme} focusOnMount={focusName} readerActedRef={readerActedRef} />
      <p className="settings-help">
        Each version has its own colors; the rest of the page adapts automatically.
      </p>
      <div className="custom-theme-versions">
        <VersionEditor theme={theme} appearance="light" />
        <VersionEditor theme={theme} appearance="dark" />
      </div>
      <DeleteTheme theme={theme} onDeleted={onDeleted} />
    </details>
  );
}
