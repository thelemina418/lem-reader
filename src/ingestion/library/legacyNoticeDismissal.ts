// src/ingestion/library/legacyNoticeDismissal.ts
// Issue #46 — the Legacy-domain notice's dismissal: an origin-only flag in
// localStorage (never a ReaderSettings field, never in the export bundle).
// Every read and write is guarded; when storage is unavailable the
// dismissal lasts for this session only (the module-level fallback).

const DISMISSED_KEY = "lem-legacy-notice-dismissed";

let dismissedThisSession = false;

export function isLegacyNoticeDismissed(): boolean {
  if (dismissedThisSession) return true;
  try {
    return localStorage.getItem(DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function dismissLegacyNotice(): void {
  dismissedThisSession = true;
  try {
    localStorage.setItem(DISMISSED_KEY, "true");
  } catch {
    /* storage unavailable — the session flag above still holds */
  }
}
