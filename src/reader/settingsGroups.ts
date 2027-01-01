// src/reader/settingsGroups.ts
// The Settings groups (docs/specs/study-and-review.md, batch 4): one is shown
// at a time, and Settings reopens on the last one. Which group was open is a
// view choice on this device, not a preference: it stays out of the settings
// record, so it never rides an export.
import type { SettingsFocusTarget } from "./settingsLaunch";

export const SETTINGS_GROUPS = [
  { id: "text", title: "Text" },
  { id: "theme", title: "Theme" },
  { id: "pages", title: "Pages" },
  { id: "keyboard", title: "Keyboard" },
  { id: "highlights", title: "Highlights" },
  { id: "read-aloud", title: "Read-aloud" },
  { id: "library", title: "Library" },
  { id: "data", title: "Your data" },
] as const;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

const LAST_GROUP_KEY = "lem-settings-group";

export function lastSettingsGroup(): SettingsGroupId {
  try {
    const stored = window.localStorage.getItem(LAST_GROUP_KEY);
    return SETTINGS_GROUPS.find((group) => group.id === stored)?.id ?? "text";
  } catch {
    return "text"; // storage refused: start at the first group
  }
}

export function rememberSettingsGroup(id: SettingsGroupId): void {
  try {
    window.localStorage.setItem(LAST_GROUP_KEY, id);
  } catch {
    // Storage refused: the group is still remembered until the page reloads.
  }
}

/** The group that holds a launch's focus target. */
export function groupForFocus(target: SettingsFocusTarget): SettingsGroupId {
  return target === "export-bundle" ? "data" : "highlights";
}

/** The search words: every one must appear for a setting to match. */
export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesTerms(text: string, terms: readonly string[]): boolean {
  const haystack = text.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/** The tab an arrow, Home or End key moves to, or null for any other key. */
export function groupForKey(key: string, current: SettingsGroupId): SettingsGroupId | null {
  const last = SETTINGS_GROUPS.length - 1;
  const at = SETTINGS_GROUPS.findIndex((group) => group.id === current);
  const next =
    key === "ArrowDown" || key === "ArrowRight"
      ? at === last
        ? 0
        : at + 1
      : key === "ArrowUp" || key === "ArrowLeft"
        ? at === 0
          ? last
          : at - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : null;
  return next === null ? null : SETTINGS_GROUPS[next]!.id;
}
