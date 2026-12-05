// src/ingestion/library/backupReminderPolicy.ts
// Issue #156 — when to remind a local-only reader to back up their library.
//
// The reminder's memory is an origin-only record in localStorage (the
// `lem-*` key convention — ADR 0020; never a ReaderSettings field, never in
// the export bundle, the #46 legacy-notice dismissal precedent): when the
// last whole-library export happened and how big the library was then, when
// the reader dismissed the reminder, and when this browser first saw reader
// content. Every read and write is guarded; when storage is unavailable the
// record lasts for this session only (the module-level fallback).
//
// "Library size" is a plain item count (see `backupItemCount` in
// readerContent.ts) — a growth signal, not a diff: an edit that leaves the
// count unchanged is caught by the time rule instead.

const STATE_KEY = "lem-backup-reminder";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Items added since the last export (or in total, before any) that make a
 * backup worth asking for straight away. */
export const BACKUP_GROWTH_THRESHOLD = 10;
/** A new reader is never asked on their first day, however much they add. */
export const QUIET_FIRST_DAY_MS = DAY_MS;
/** With no export yet, how long after first seeing reader content to ask a
 * library that hasn't reached the growth threshold. */
export const FIRST_BACKUP_AFTER_MS = 7 * DAY_MS;
/** After an export, how long before a changed library is worth backing up. */
export const STALE_BACKUP_AFTER_MS = 30 * DAY_MS;
/** How long "Not now" keeps the reminder away. */
export const BACKUP_SNOOZE_MS = 14 * DAY_MS;

interface BackupReminderState {
  lastExportAt?: number;
  lastExportItemCount?: number;
  snoozedUntil?: number;
  firstSeenAt?: number;
}

let sessionState: BackupReminderState | undefined;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readState(): BackupReminderState {
  if (sessionState !== undefined) return sessionState;
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    // Intended drop: a field that isn't a finite number (hand-edited or
    // corrupt storage) is ignored — the reminder falls back to its
    // never-exported rules, which can only make it show, never hide it.
    const state: BackupReminderState = {};
    if (isFiniteNumber(record.lastExportAt)) state.lastExportAt = record.lastExportAt;
    if (isFiniteNumber(record.lastExportItemCount))
      state.lastExportItemCount = record.lastExportItemCount;
    if (isFiniteNumber(record.snoozedUntil)) state.snoozedUntil = record.snoozedUntil;
    if (isFiniteNumber(record.firstSeenAt)) state.firstSeenAt = record.firstSeenAt;
    return state;
  } catch {
    return {};
  }
}

function writeState(state: BackupReminderState): void {
  sessionState = state;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable — the session copy above still holds */
  }
}

/**
 * Whether the library should show the back-up reminder now. Also notes when
 * this browser first saw reader content: a new reader is left alone for a
 * day, and a small library that never grows is still asked after a week.
 */
export function isBackupReminderDue(itemCount: number, now: number = Date.now()): boolean {
  if (itemCount <= 0) return false;
  const state = readState();
  const firstSeenAt = state.firstSeenAt ?? now;
  if (state.firstSeenAt === undefined) writeState({ ...state, firstSeenAt });
  if (state.snoozedUntil !== undefined && now < state.snoozedUntil) return false;
  if (state.lastExportAt === undefined) {
    const age = now - firstSeenAt;
    if (age < QUIET_FIRST_DAY_MS) return false;
    return itemCount >= BACKUP_GROWTH_THRESHOLD || age >= FIRST_BACKUP_AFTER_MS;
  }
  const growth = itemCount - (state.lastExportItemCount ?? 0);
  if (growth >= BACKUP_GROWTH_THRESHOLD) return true;
  return growth > 0 && now - state.lastExportAt >= STALE_BACKUP_AFTER_MS;
}

/** A whole-library export finished: the reminder starts over from here. */
export function recordLibraryExport(itemCount: number, now: number = Date.now()): void {
  const { firstSeenAt } = readState();
  writeState({ firstSeenAt, lastExportAt: now, lastExportItemCount: itemCount });
}

/** The reader dismissed the reminder: keep it away for a while. */
export function snoozeBackupReminder(now: number = Date.now()): void {
  writeState({ ...readState(), snoozedUntil: now + BACKUP_SNOOZE_MS });
}

/** Test seam: forget the session copy so the next read hits storage. */
export function resetBackupReminderSessionForTests(): void {
  sessionState = undefined;
}
