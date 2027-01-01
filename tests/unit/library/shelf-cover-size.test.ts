// tests/unit/library/shelf-cover-size.test.ts
// Issue #244 (CONTEXT.md "Shelf") — the shelf's cover size: the one place an
// absent step is interpreted, the step → width mapping, the schema's closed
// set, and the device setting's round-trip through the settings store.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ReaderSettingsSchema, SHELF_COVER_SIZES } from "../../../src/content/schema";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import {
  DEFAULT_SHELF_COVER_SIZE,
  shelfCoverSize,
  shelfCoverSizeLabel,
  shelfCoverWidth,
  toShelfCoverSize,
} from "../../../src/ingestion/library/shelfCoverSize";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

async function wipeDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

describe("shelf cover size (issue #244)", () => {
  it("an unset step reads as the middle one: the shelf's original 10.5rem covers", () => {
    expect(DEFAULT_SETTINGS.shelfCoverSize).toBeUndefined();
    expect(DEFAULT_SHELF_COVER_SIZE).toBe(3);
    expect(shelfCoverSize(undefined)).toBe(3);
    expect(shelfCoverSize(5)).toBe(5);
    expect(shelfCoverWidth(shelfCoverSize(undefined))).toBe("10.5rem");
    expect(shelfCoverSizeLabel(3)).toBe("Medium");
  });

  it("maps the five steps to widening covers, each with a spoken name", () => {
    expect(SHELF_COVER_SIZES.map(shelfCoverWidth)).toEqual([
      "5.5rem",
      "8rem",
      "10.5rem",
      "13rem",
      "16rem",
    ]);
    expect(SHELF_COVER_SIZES.map(shelfCoverSizeLabel)).toEqual([
      "Smallest",
      "Small",
      "Medium",
      "Large",
      "Largest",
    ]);
  });

  it("accepts only the steps as slider values", () => {
    expect(toShelfCoverSize(1)).toBe(1);
    expect(toShelfCoverSize(5)).toBe(5);
    expect(toShelfCoverSize(0)).toBeNull();
    expect(toShelfCoverSize(6)).toBeNull();
    expect(toShelfCoverSize(2.5)).toBeNull();
    expect(toShelfCoverSize(Number.NaN)).toBeNull();
  });

  it("the stored setting is a closed set: a step parses, anything else fails", () => {
    const base = { ...DEFAULT_SETTINGS };
    expect(ReaderSettingsSchema.parse({ ...base, shelfCoverSize: 4 }).shelfCoverSize).toBe(4);
    expect(ReaderSettingsSchema.parse(base).shelfCoverSize).toBeUndefined();
    for (const bad of [0, 6, 2.5, "3", null]) {
      expect(() => ReaderSettingsSchema.parse({ ...base, shelfCoverSize: bad })).toThrow();
    }
  });

  describe("settings store round-trip", () => {
    beforeEach(wipeDatabase);

    it("a chosen step is saved and read back on this device", async () => {
      const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
      await saveSettings({ ...DEFAULT_SETTINGS, shelfCoverSize: 1 });
      const result = await loadSettings();
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.settings.shelfCoverSize).toBe(1);
    });

    it("a row stored before the setting existed loads with no step (reads as Medium)", async () => {
      const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
      await saveSettings({ ...DEFAULT_SETTINGS });
      const result = await loadSettings();
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.settings.shelfCoverSize).toBeUndefined();
      expect(shelfCoverSize(result.settings.shelfCoverSize)).toBe(3);
    });
  });
});
