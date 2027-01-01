// src/reader/settingsLaunch.ts
// Issue #198 — the ONE seam for opening Settings from somewhere other than
// the gear. App owns the Settings panel's open state; surfaces deep in the
// tree (the annotation panel, the selection toolbar, the Notebook's review
// color dialog) reach it through this context instead of threading props.
//
// A launch names two things, both optional:
//   - focus: where focus lands when the panel opens (the panel expands the
//     disclosure group that holds the target);
//   - onClosed: a ONE-TIME callback App runs when THIS Settings session
//     closes, with the settings as the reader left them. New slot uses it to
//     apply the edited slot to its originating highlight once (a copy,
//     never a live link — CONTEXT.md "Highlight slot").
import { createContext, useContext } from "react";
import type { ReaderSettings } from "../content/schema";

/** Where focus lands when Settings opens. The default (absent) is the
 * panel's first control.
 *   - "export-bundle" (issue #46): "Your data" › Export library bundle.
 *   - "highlight-slots" (issue #198): the Highlights group's slot editor
 *     heading.
 *   - { slotName } (issue #198): that slot's editor, expanded, with its
 *     name field focused. */
export type SettingsFocusTarget = "export-bundle" | "highlight-slots" | { slotName: string };

export interface SettingsLaunch {
  focus?: SettingsFocusTarget;
  /** Runs once, after this Settings session closes, with the settings as
   * they stand then. Never runs for a later session. */
  onClosed?: (settings: ReaderSettings) => void;
}

export type OpenSettings = (launch?: SettingsLaunch) => void;

/** Provided by App. Null outside it (unit renders of a single surface), in
 * which case entry points that need Settings do not render. */
export const SettingsLauncherContext = createContext<OpenSettings | null>(null);

export function useOpenSettings(): OpenSettings | null {
  return useContext(SettingsLauncherContext);
}

/** The panel's lookup for a focus target's element (one spelling for the
 * data-settings-focus markers and the slot name field ids). */
export function settingsFocusSelector(target: SettingsFocusTarget): string {
  return typeof target === "string"
    ? `[data-settings-focus="${target}"]`
    : // Slot ids are schema-restricted to [A-Za-z0-9_-] — selector-safe.
      `#slot-name-${target.slotName}`;
}
