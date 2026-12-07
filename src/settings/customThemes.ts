// src/settings/customThemes.ts
// Issue #171 (ADR 0022, GLOSSARY "Custom theme") — the reader's NAMED custom
// themes: each has a stable identity, a name, the theme it was duplicated
// from, and BOTH a Light and a Dark version (src/settings/customTheme.ts
// resolves one version record into a palette; this module owns the named
// themes themselves). Pure functions over the settings record: every
// operation returns the settings PATCH SettingsContext.update applies, so
// the panel, the tests and a future sync merge share one set of rules.
//
// Storage: the list rides the settings record beside the highlight slots
// (the library content that record already carries — ADR 0018's amendment
// says custom themes travel "like highlight slots"), and which one a device
// shows is the device setting `customThemeId` (with `theme: "custom"`).
//
// Fallback rule (ADR 0022): when the custom theme a device shows is deleted —
// here, or by an import or (later) sync replacing the library's list — the
// device lands on the theme it was duplicated from when that still exists,
// else Reading Room. The appearance is never touched. A source that was
// itself deleted is followed through the themes this device still knows
// about (deleting a theme also re-points the themes duplicated from it at
// its own source), so a chain of duplicates lands as close to the original
// as it can.
import { BUILT_IN_THEMES, MAX_CUSTOM_THEMES } from "../content/schema";
import type {
  BuiltInTheme,
  CustomTheme,
  CustomThemeVersion,
  ReaderSettings,
} from "../content/schema";
import { seedCustomTheme } from "./customTheme";
import { THEME_PALETTES } from "./themeResolution";
import type { PaletteId, ResolvedAppearance, StaticPaletteId } from "./themeResolution";

/** The settings slice the custom-theme rules read. */
export type CustomThemeSettings = Pick<ReaderSettings, "theme" | "customThemes" | "customThemeId">;

/** A theme a custom theme can be duplicated from: a built-in family, or an
 * existing custom theme's id. */
export type ThemeSource = CustomTheme["duplicatedFrom"];

/** The built-in families' visible names, in picker order (labels are
 * verbatim — the component and e2e suites pin them). */
export const BUILT_IN_THEME_NAMES: Record<BuiltInTheme, string> = {
  "reading-room": "Reading Room",
  paper: "Paper",
  marxism: "Marxism",
  "high-contrast": "High Contrast",
};

/** The name a reader's custom theme can be given at most (the schema's
 * bound, read by the rename field's maxLength). */
export const MAX_CUSTOM_THEME_NAME_LENGTH = 40;

function isBuiltInTheme(source: string): source is BuiltInTheme {
  return (BUILT_IN_THEMES as readonly string[]).includes(source);
}

/** A fresh custom theme identity ("ct-" + a random UUID — disjoint from the
 * deterministic LEGACY_CUSTOM_THEME_ID). */
export function newCustomThemeId(): string {
  return `ct-${crypto.randomUUID()}`;
}

/** The custom theme the device shows, or undefined (a built-in theme is
 * chosen, or the reference names no theme in the list). */
export function activeCustomTheme(s: CustomThemeSettings): CustomTheme | undefined {
  if (s.theme !== "custom") return undefined;
  return s.customThemes?.find((t) => t.id === s.customThemeId);
}

/** One version of a custom theme. */
export function customThemeVersion(
  theme: CustomTheme,
  appearance: ResolvedAppearance,
): CustomThemeVersion {
  return appearance === "dark" ? theme.dark : theme.light;
}

/** The version record that paints `palette` — undefined for a hand-authored
 * palette, or when the device's custom theme is missing (applyTheme then
 * takes its removal path: the :root palette paints, never a half-written
 * theme). */
export function activeCustomVersion(
  s: CustomThemeSettings,
  palette: PaletteId,
): CustomThemeVersion | undefined {
  if (palette !== "custom-light" && palette !== "custom-dark") return undefined;
  const theme = activeCustomTheme(s);
  if (theme === undefined) return undefined;
  return palette === "custom-dark" ? theme.dark : theme.light;
}

/** The visible name of a theme source (a custom id the list no longer
 * holds reads as Reading Room — the fallback it would land on). */
export function themeSourceName(
  s: Pick<ReaderSettings, "customThemes">,
  source: ThemeSource,
): string {
  if (isBuiltInTheme(source)) return BUILT_IN_THEME_NAMES[source];
  return s.customThemes?.find((t) => t.id === source)?.name ?? BUILT_IN_THEME_NAMES["reading-room"];
}

/** The theme the device currently shows, as a duplicate source. */
export function currentThemeSource(s: CustomThemeSettings): ThemeSource {
  if (s.theme !== "custom") return s.theme;
  return activeCustomTheme(s)?.id ?? "reading-room";
}

/** "Paper copy", then "Paper copy 2", … — never a name already in the list
 * (names are labels, not identities, but two identical rows in one picker
 * would be indistinguishable). Truncated to fit the name bound. */
export function copyName(base: string, taken: ReadonlyArray<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " copy" : ` copy ${n}`;
    const name = base.slice(0, MAX_CUSTOM_THEME_NAME_LENGTH - suffix.length) + suffix;
    if (!used.has(name)) return name;
  }
}

/** Both versions of a source theme, as fresh records: a built-in family's
 * Light and Dark palettes seeded from their tokens (seedCustomTheme), or a
 * custom theme's two records copied (a deep copy — the duplicate never
 * shares objects with its source). */
function sourceVersions(
  s: Pick<ReaderSettings, "customThemes">,
  source: ThemeSource,
): { light: CustomThemeVersion; dark: CustomThemeVersion } | undefined {
  if (isBuiltInTheme(source)) {
    const palettes = THEME_PALETTES[source];
    return {
      light: seedCustomTheme(palettes.light as StaticPaletteId),
      dark: seedCustomTheme(palettes.dark as StaticPaletteId),
    };
  }
  const theme = s.customThemes?.find((t) => t.id === source);
  if (theme === undefined) return undefined;
  return {
    light: { baseTheme: theme.light.baseTheme, tokens: { ...theme.light.tokens } },
    dark: { baseTheme: theme.dark.baseTheme, tokens: { ...theme.dark.tokens } },
  };
}

/** True while another custom theme can be created. */
export function canAddCustomTheme(s: Pick<ReaderSettings, "customThemes">): boolean {
  return (s.customThemes?.length ?? 0) < MAX_CUSTOM_THEMES;
}

/**
 * Duplicate `source` (any built-in or custom theme) into a new custom theme
 * holding BOTH its versions, append it after the existing custom themes,
 * and show it on this device. Returns the patch, or undefined when the
 * source is unknown or the list is full (the panel keeps Duplicate
 * unavailable then — never a silent drop).
 */
export function duplicateTheme(
  s: CustomThemeSettings,
  source: ThemeSource,
  id: string = newCustomThemeId(),
): Pick<ReaderSettings, "theme" | "customThemes" | "customThemeId"> | undefined {
  if (!canAddCustomTheme(s)) return undefined;
  const versions = sourceVersions(s, source);
  if (versions === undefined) return undefined;
  const existing = s.customThemes ?? [];
  const created: CustomTheme = {
    id,
    name: copyName(
      themeSourceName(s, source),
      existing.map((t) => t.name),
    ),
    duplicatedFrom: source,
    ...versions,
  };
  return { theme: "custom", customThemes: [...existing, created], customThemeId: id };
}

/** Rename a custom theme (the name is trimmed; an empty or unchanged name
 * is no change — undefined). */
export function renameCustomTheme(
  s: Pick<ReaderSettings, "customThemes">,
  id: string,
  name: string,
): Pick<ReaderSettings, "customThemes"> | undefined {
  const trimmed = name.trim().slice(0, MAX_CUSTOM_THEME_NAME_LENGTH);
  const list = s.customThemes ?? [];
  const target = list.find((t) => t.id === id);
  if (target === undefined || trimmed === "" || trimmed === target.name) return undefined;
  return { customThemes: list.map((t) => (t.id === id ? { ...t, name: trimmed } : t)) };
}

/** Store one version of a custom theme (the other version rides untouched —
 * versions are edited independently). */
export function setCustomThemeVersion(
  s: Pick<ReaderSettings, "customThemes">,
  id: string,
  appearance: ResolvedAppearance,
  record: CustomThemeVersion,
): Pick<ReaderSettings, "customThemes"> {
  return {
    customThemes: (s.customThemes ?? []).map((t) =>
      t.id === id ? { ...t, [appearance]: record } : t,
    ),
  };
}

/**
 * The theme a device lands on when the custom theme it shows (`goneId`) is
 * no longer in `remaining`: the theme it was duplicated from when that
 * still exists, else Reading Room. A deleted custom source is followed
 * through `known` (the themes this device knew before the change), so a
 * chain of duplicates lands on its nearest surviving ancestor.
 */
export function fallbackTheme(
  goneId: string,
  remaining: ReadonlyArray<CustomTheme>,
  known: ReadonlyArray<CustomTheme>,
): Pick<ReaderSettings, "theme" | "customThemeId"> {
  const byId = new Map(known.map((t) => [t.id, t]));
  const seen = new Set<string>([goneId]);
  let source: ThemeSource | undefined = byId.get(goneId)?.duplicatedFrom;
  while (source !== undefined && !seen.has(source)) {
    if (isBuiltInTheme(source)) return { theme: source, customThemeId: undefined };
    if (remaining.some((t) => t.id === source)) {
      return { theme: "custom", customThemeId: source };
    }
    seen.add(source);
    source = byId.get(source)?.duplicatedFrom;
  }
  return { theme: "reading-room", customThemeId: undefined };
}

/**
 * Delete a custom theme. Themes duplicated from it are re-pointed at its own
 * source (so the fallback chain survives the deletion), and when it was the
 * theme this device shows the device falls back (fallbackTheme). The
 * appearance is never part of the patch.
 */
export function deleteCustomTheme(
  s: CustomThemeSettings,
  id: string,
): Pick<ReaderSettings, "customThemes"> & Partial<Pick<ReaderSettings, "theme" | "customThemeId">> {
  const list = s.customThemes ?? [];
  const gone = list.find((t) => t.id === id);
  if (gone === undefined) return { customThemes: list };
  const remaining = list
    .filter((t) => t.id !== id)
    .map((t) => (t.duplicatedFrom === id ? { ...t, duplicatedFrom: gone.duplicatedFrom } : t));
  const patch: Pick<ReaderSettings, "customThemes"> &
    Partial<Pick<ReaderSettings, "theme" | "customThemeId">> = {
    customThemes: remaining.length > 0 ? remaining : undefined,
  };
  if (s.theme === "custom" && s.customThemeId === id) {
    Object.assign(patch, fallbackTheme(id, remaining, list));
  }
  return patch;
}

/**
 * Settle the device's custom-theme reference against the list it is read
 * with: a reference the list no longer holds (the theme was deleted
 * underneath this device's setting — an import, later sync) lands on the
 * documented fallback, walking `previousThemes` (the list this device held
 * before) for the deleted theme's source. Returns the SAME object when
 * nothing needed settling. Every settings read seam runs it after parse.
 */
export function settleCustomThemeChoice<T extends CustomThemeSettings>(
  s: T,
  previousThemes: ReadonlyArray<CustomTheme> = [],
): T {
  if (s.theme !== "custom" || s.customThemeId === undefined) return s;
  const list = s.customThemes ?? [];
  if (list.some((t) => t.id === s.customThemeId)) return s;
  const settled = { ...s, ...fallbackTheme(s.customThemeId, list, [...previousThemes, ...list]) };
  if (settled.customThemeId === undefined) delete settled.customThemeId;
  return settled;
}

/**
 * Library content arriving from elsewhere (an import, later sync): the
 * incoming custom-theme list REPLACES this device's whole list (ADR 0012's
 * ordered-set rule, which ADR 0018 applies to slots and, amended, to custom
 * themes), while the device keeps its own theme + appearance choice — and
 * when the theme it shows was deleted on the other device, it lands on the
 * documented fallback.
 */
export function replaceCustomThemes<T extends CustomThemeSettings>(
  device: T,
  incoming: ReadonlyArray<CustomTheme> | undefined,
): T {
  const next = {
    ...device,
    customThemes: incoming && incoming.length > 0 ? [...incoming] : undefined,
  };
  if (next.customThemes === undefined) delete next.customThemes;
  return settleCustomThemeChoice(next, device.customThemes ?? []);
}
