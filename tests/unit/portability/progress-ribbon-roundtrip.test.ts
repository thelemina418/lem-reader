// tests/unit/portability/progress-ribbon-roundtrip.test.ts
// Issue #168 — the progress ribbon settings ride the preferences block like
// every reading preference (#119): set on one device, they land on a fresh
// device that applies the imported preferences. A bundle exported before the
// ribbon settings existed (no ribbon keys) still validates — the fields are
// additive optionals, so no key is minted and the claimed manifest matches.
// Harness mirrors margin-notes-roundtrip.test.ts (real seams, fake-indexeddb).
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

describe("progress ribbon settings travel in the versioned bundle (issue #168)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it("a bundle without ribbon keys validates and reads as the defaults", async () => {
    const { saveSettings } = await import("../../../src/persistence/settingsStore");
    const service = await import("../../../src/portability/ExportImportService");
    await saveSettings(DEFAULT_SETTINGS);
    const { bytes } = await service.buildBundle();
    const validation = await service.validateBundle(
      new File([new Uint8Array(bytes)], "lem-reader-bundle-v1.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(Object.hasOwn(validation.bundle.preferences, "progressRibbonThickness")).toBe(false);
    expect(Object.hasOwn(validation.bundle.preferences, "progressRibbonVisible")).toBe(false);
  });

  it("export → import with applyPreferences keeps the ribbon choices", async () => {
    const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
    const service = await import("../../../src/portability/ExportImportService");
    const { detectImportPreview, resolveImportPlan } =
      await import("../../../src/portability/conflicts");
    const ribbon = {
      progressRibbonThickness: "bold",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#2a8c82",
      progressRibbonVisible: false,
    } as const;
    await saveSettings({ ...DEFAULT_SETTINGS, ...ribbon });
    const { bytes } = await service.buildBundle();

    await wipeDatabase();
    const validation = await service.validateBundle(
      new File([new Uint8Array(bytes)], "lem-reader-bundle-v1.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.bundle.preferences).toMatchObject(ribbon);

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
    if (result.ok) expect(result.settings).toMatchObject(ribbon);
  });

  // Issue #196 — the slider stores a NEW numeric field; a legacy enum must
  // round-trip unchanged, with no numeric or placement key minted on the way.
  async function roundTrip(prefs: Record<string, unknown>) {
    const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
    const service = await import("../../../src/portability/ExportImportService");
    const { detectImportPreview, resolveImportPlan } =
      await import("../../../src/portability/conflicts");
    await saveSettings({ ...DEFAULT_SETTINGS, ...prefs });
    const { bytes } = await service.buildBundle();
    await wipeDatabase();
    const validation = await service.validateBundle(
      new File([new Uint8Array(bytes)], "lem-reader-bundle-v1.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) throw new Error("bundle refused");
    const exported = validation.bundle.preferences;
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
    if (!result.ok) throw new Error("settings did not load");
    return { exported, imported: result.settings };
  }

  it("a legacy thickness enum round-trips unchanged (issue #196)", async () => {
    const { exported, imported } = await roundTrip({ progressRibbonThickness: "thin" });
    for (const prefs of [exported, imported]) {
      expect(prefs.progressRibbonThickness).toBe("thin");
      expect(Object.hasOwn(prefs, "progressRibbonThicknessPx")).toBe(false);
      expect(Object.hasOwn(prefs, "progressRibbonPlacement")).toBe(false);
    }
    const { resolveProgressRibbon } = await import("../../../src/settings/progressRibbon");
    expect(resolveProgressRibbon(imported, "light").heightPx).toBe(2);
  });

  it("the slider thickness and Bottom placement round-trip (issue #196)", async () => {
    const ribbon = { progressRibbonThicknessPx: 32, progressRibbonPlacement: "bottom" } as const;
    const { exported, imported } = await roundTrip(ribbon);
    expect(exported).toMatchObject(ribbon);
    expect(imported).toMatchObject(ribbon);
  });
});
