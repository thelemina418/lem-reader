// tests/unit/portability/margin-notes-roundtrip.test.ts
// Issue #127 — "Show notes in the margin" travels in the versioned bundle
// like every other reading preference (#119): turned off on one device, it
// lands off on a fresh device that applies the imported preferences.
// Harness mirrors library-sort-roundtrip.test.ts (real seams, fake-indexeddb).
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

async function wipeDatabase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const idb = (globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB;
    if (!idb) return resolve();
    const req = idb.deleteDatabase("lem-reader");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

const ALL_SKIP = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": "skip",
  location: "skip",
} as const;

describe("showMarginNotes travels in the versioned bundle (issue #127)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("export → import with applyPreferences keeps margin notes off on the fresh device", async () => {
    const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
    const service = await import("../../../src/portability/ExportImportService");
    const { detectImportPreview, resolveImportPlan } =
      await import("../../../src/portability/conflicts");
    await saveSettings({ ...DEFAULT_SETTINGS, showMarginNotes: false });
    const { bytes } = await service.buildBundle();

    await wipeDatabase();
    const validation = await service.validateBundle(
      new File([new Uint8Array(bytes)], "lem-reader-bundle-v1.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.bundle.preferences.showMarginNotes).toBe(false);

    const preview = await detectImportPreview(validation.bundle);
    const plan = await resolveImportPlan(
      validation.bundle,
      preview,
      ALL_SKIP,
      true,
      undefined,
      validation.assets,
    );
    await service.applyImport(plan);

    const result = await loadSettings();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.settings.showMarginNotes).toBe(false);
  });
});
