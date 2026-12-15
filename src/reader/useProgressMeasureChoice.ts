// src/reader/useProgressMeasureChoice.ts
// Issue #206 — the page indicator's progress measure as a per-device
// choice: read from and written to the settings record (Dexie + the
// localStorage mirror, the existing settings mechanism), so a press on the
// indicator persists, survives a reload, and shows in Settings.
import { useCallback } from "react";
import type { ProgressMeasure } from "../content/schema";
import { useSettings } from "../settings/SettingsContext";

export interface ProgressMeasureChoice {
  /** The stored choice (undefined reads as page in chapter). */
  measure: ProgressMeasure | undefined;
  /** Store a new choice. */
  onMeasureChange: (measure: ProgressMeasure) => void;
}

export function useProgressMeasureChoice(): ProgressMeasureChoice {
  const { settings, update } = useSettings();
  const onMeasureChange = useCallback(
    (measure: ProgressMeasure) => update({ progressMeasure: measure }),
    [update],
  );
  return { measure: settings.progressMeasure, onMeasureChange };
}
