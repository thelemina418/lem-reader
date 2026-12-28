// Issue #243 (CONTEXT.md "Library name") — the name belongs to the library:
// stored once (the default is absence), carried by export as the v19
// bundle's `libraryName`, adopted on import only by a library with no name
// of its own, and absent from older bundles without disturbing anything.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { unzipSync, strFromU8, strToU8, zipSync } from "fflate";
import { BUNDLE_WRITER_VERSION } from "../../../src/portability/bundle";
import type { ExportBundle } from "../../../src/portability/bundle";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
globalThis.indexedDB = fakeIndexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const skip = {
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

async function clearData() {
  const { db } = await import("../../../src/persistence/db");
  await Promise.all(db.tables.map((table) => table.clear()));
}

async function store() {
  return await import("../../../src/persistence/libraryNameStore");
}

async function exportBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const { buildBundle } = await import("../../../src/portability/ExportImportService");
  return (await buildBundle()).bytes;
}

async function validate(bytes: Uint8Array) {
  const { validateBundle } = await import("../../../src/portability/ExportImportService");
  return await validateBundle(new File([bytes as Uint8Array<ArrayBuffer>], "library.zip"));
}

async function exportValidated(): Promise<ExportBundle> {
  const result = await validate(await exportBytes());
  if (!result.ok) throw new Error(JSON.stringify(result.refusal));
  return result.bundle;
}

async function importBundle(bundle: ExportBundle, applyPreferences = false) {
  const { detectImportPreview, resolveImportPlan } =
    await import("../../../src/portability/conflicts");
  const { applyImport } = await import("../../../src/portability/ExportImportService");
  const preview = await detectImportPreview(bundle);
  await applyImport(await resolveImportPlan(bundle, preview, skip, applyPreferences));
}

describe("Library name storage", () => {
  beforeEach(clearData);

  it("reads as unnamed until the reader names it, and keeps the name across reopening", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { loadLibraryName, saveLibraryName } = await store();
    expect(await loadLibraryName()).toBeNull();
    expect(await saveLibraryName("  The Reading Room  ")).toBe("The Reading Room");
    db.close();
    await db.open();
    expect(await loadLibraryName()).toBe("The Reading Room");
  });

  it("resets to the default — no stored row — on a blank name or the default itself", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { LIBRARY_NAME_KEY, loadLibraryName, saveLibraryName } = await store();
    await saveLibraryName("Ours");
    expect(await saveLibraryName("   ")).toBeNull();
    expect(await db.settings.get(LIBRARY_NAME_KEY)).toBeUndefined();
    await saveLibraryName("Ours");
    expect(await saveLibraryName(" My library ")).toBeNull();
    expect(await loadLibraryName()).toBeNull();
  });

  it("caps a name at 60 characters", async () => {
    const { normalizeLibraryName } = await store();
    const { LIBRARY_NAME_MAX_LENGTH } = await import("../../../src/content/schema");
    expect(LIBRARY_NAME_MAX_LENGTH).toBe(60);
    expect(normalizeLibraryName("x".repeat(80))).toBe("x".repeat(60));
    // The cut never leaves trailing space behind.
    expect(normalizeLibraryName(`${"y".repeat(59)} z`)).toBe("y".repeat(59));
  });

  it("reads an invalid stored row as unnamed (calm fallback, not the corrupt route)", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { LIBRARY_NAME_KEY, loadLibraryName } = await store();
    await db.settings.put({ key: LIBRARY_NAME_KEY, value: 42 });
    expect(await loadLibraryName()).toBeNull();
  });
});

describe("Library name export and import", () => {
  beforeEach(clearData);

  it("exports the name in a v19 bundle and leaves it out for an unnamed library", async () => {
    const unnamed = await exportValidated();
    expect(unnamed.schemaVersion).toBe(BUNDLE_WRITER_VERSION);
    expect(BUNDLE_WRITER_VERSION).toBe(21);
    expect("libraryName" in unnamed).toBe(false);

    const { saveLibraryName } = await store();
    await saveLibraryName("Ana & Jo's shelf");
    const named = await exportValidated();
    expect(named.libraryName).toBe("Ana & Jo's shelf");
  });

  it("round-trips the name onto a fresh device, without the preferences choice", async () => {
    const { saveLibraryName, loadLibraryName } = await store();
    await saveLibraryName("Our library");
    const bundle = await exportValidated();
    await clearData();
    await importBundle(bundle, false);
    expect(await loadLibraryName()).toBe("Our library");
  });

  it("keeps a name the destination library already has", async () => {
    const { saveLibraryName, loadLibraryName } = await store();
    await saveLibraryName("Incoming name");
    const bundle = await exportValidated();
    await saveLibraryName("Mine");
    await importBundle(bundle, true);
    expect(await loadLibraryName()).toBe("Mine");
  });

  it("imports an unnamed library's bundle without touching the local name", async () => {
    const bundle = await exportValidated();
    const { saveLibraryName, loadLibraryName } = await store();
    await saveLibraryName("Mine");
    await importBundle(bundle);
    expect(await loadLibraryName()).toBe("Mine");
  });

  // v17 predates both kept files and the name; v18 (issue #234, kept files)
  // still predates the name — both claimed manifests lack the block.
  it.each([17, 18])(
    "validates and imports an older (v%i) export that predates the field",
    async (version) => {
      const { saveLibraryName, loadLibraryName } = await store();
      const entries = unzipSync(await exportBytes());
      const bundle = JSON.parse(strFromU8(entries["bundle.json"]!)) as Record<string, unknown>;
      const manifest = JSON.parse(strFromU8(entries["manifest.json"]!)) as {
        blocks: Record<string, string>;
      };
      // A v17/v18 writer knew neither the field nor its manifest block.
      delete bundle.libraryName;
      delete manifest.blocks.libraryName;
      if (version < 18) {
        // ...and a v17 writer knew no keptFiles block either (main's v18 shim).
        delete bundle.keptFiles;
        delete manifest.blocks.keptFiles;
      }
      entries["bundle.json"] = strToU8(JSON.stringify({ ...bundle, schemaVersion: version }));
      entries["manifest.json"] = strToU8(JSON.stringify(manifest));
      const result = await validate(zipSync(entries));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.bundle.libraryName).toBeUndefined();

      await saveLibraryName("Mine");
      await importBundle(result.bundle);
      expect(await loadLibraryName()).toBe("Mine");
      await clearData();
      await importBundle(result.bundle);
      expect(await loadLibraryName()).toBeNull();
    },
  );

  it("detects tampering with the exported name", async () => {
    const { saveLibraryName } = await store();
    await saveLibraryName("Honest name");
    const entries = unzipSync(await exportBytes());
    const bundle = JSON.parse(strFromU8(entries["bundle.json"]!)) as Record<string, unknown>;
    entries["bundle.json"] = strToU8(JSON.stringify({ ...bundle, libraryName: "Edited" }));
    expect(await validate(zipSync(entries))).toEqual({
      ok: false,
      refusal: { kind: "corrupted", failedBlocks: ["libraryName"] },
    });
  });

  it("refuses a malformed name in the bundle", async () => {
    const entries = unzipSync(await exportBytes());
    const bundle = JSON.parse(strFromU8(entries["bundle.json"]!)) as Record<string, unknown>;
    entries["bundle.json"] = strToU8(JSON.stringify({ ...bundle, libraryName: "x".repeat(61) }));
    const result = await validate(zipSync(entries));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal.kind).toBe("invalid");
  });
});
