// Issue #156 — the back-up reminder for local-only readers. It shows only
// when a backup matters (the library grew, or time passed), a successful
// export resets it, and dismissing it snoozes it instead of nagging.
import { beforeEach, describe, expect, it } from "vitest";
import {
  isBackupReminderDue,
  recordLibraryExport,
  resetBackupReminderSessionForTests,
  snoozeBackupReminder,
} from "../../../src/ingestion/library/backupReminderPolicy";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);

beforeEach(() => {
  localStorage.clear();
  resetBackupReminderSessionForTests();
});

describe("back-up reminder", () => {
  it("stays quiet for an empty library", () => {
    expect(isBackupReminderDue(0, T0)).toBe(false);
    expect(isBackupReminderDue(0, T0 + 365 * DAY)).toBe(false);
  });
});

describe("before any export", () => {
  it("never asks on a reader's first day, however much they add", () => {
    expect(isBackupReminderDue(1, T0)).toBe(false);
    expect(isBackupReminderDue(50, T0 + DAY - 1)).toBe(false);
  });

  it("asks a grown library from the second day", () => {
    isBackupReminderDue(1, T0);
    expect(isBackupReminderDue(9, T0 + DAY)).toBe(false);
    expect(isBackupReminderDue(10, T0 + DAY)).toBe(true);
  });

  it("asks a small library after a week, counted from first seeing content", () => {
    expect(isBackupReminderDue(2, T0)).toBe(false);
    expect(isBackupReminderDue(2, T0 + 6 * DAY)).toBe(false);
    expect(isBackupReminderDue(2, T0 + 7 * DAY)).toBe(true);
  });

  it("remembers first sight across visits", () => {
    isBackupReminderDue(2, T0);
    resetBackupReminderSessionForTests();
    expect(isBackupReminderDue(2, T0 + 8 * DAY)).toBe(true);
  });
});

describe("after an export", () => {
  it("a successful export resets the reminder", () => {
    isBackupReminderDue(12, T0);
    expect(isBackupReminderDue(12, T0 + 8 * DAY)).toBe(true);
    recordLibraryExport(12, T0 + 8 * DAY);
    expect(isBackupReminderDue(12, T0 + 8 * DAY)).toBe(false);
    expect(isBackupReminderDue(21, T0 + 9 * DAY)).toBe(false);
  });

  it("asks again when the library grows meaningfully since the export", () => {
    recordLibraryExport(12, T0);
    expect(isBackupReminderDue(22, T0 + DAY)).toBe(true);
  });

  it("asks again after a month when anything was added", () => {
    recordLibraryExport(12, T0);
    expect(isBackupReminderDue(12, T0 + 60 * DAY)).toBe(false);
    expect(isBackupReminderDue(13, T0 + 29 * DAY)).toBe(false);
    expect(isBackupReminderDue(13, T0 + 30 * DAY)).toBe(true);
  });

  it("remembers the export across visits", () => {
    recordLibraryExport(12, T0);
    resetBackupReminderSessionForTests();
    expect(isBackupReminderDue(12, T0 + DAY)).toBe(false);
  });
});

describe("dismissing", () => {
  it("snoozes the reminder for two weeks instead of every visit", () => {
    isBackupReminderDue(15, T0);
    expect(isBackupReminderDue(15, T0 + 8 * DAY)).toBe(true);
    snoozeBackupReminder(T0 + 8 * DAY);
    expect(isBackupReminderDue(15, T0 + 9 * DAY)).toBe(false);
    resetBackupReminderSessionForTests();
    expect(isBackupReminderDue(15, T0 + 21 * DAY)).toBe(false);
    expect(isBackupReminderDue(15, T0 + 22 * DAY)).toBe(true);
  });

  it("an export clears a snooze", () => {
    snoozeBackupReminder(T0);
    recordLibraryExport(15, T0 + DAY);
    expect(isBackupReminderDue(30, T0 + 2 * DAY)).toBe(true);
  });
});

describe("storage", () => {
  it("keeps its record under a lem-* key (ADR 0020)", () => {
    recordLibraryExport(3, T0);
    const keys = Object.keys(localStorage);
    expect(keys).toEqual(["lem-backup-reminder"]);
  });

  it("treats a corrupt record as no record", () => {
    localStorage.setItem("lem-backup-reminder", "{not json");
    expect(isBackupReminderDue(10, T0)).toBe(false);
    expect(isBackupReminderDue(10, T0 + DAY)).toBe(true);
  });
});
