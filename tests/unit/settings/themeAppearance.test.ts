// tests/unit/settings/themeAppearance.test.ts
// Issue #169 (ADR 0022) — the theme family / appearance split:
//   1. Resolution: theme family × resolved appearance → palette (the ONE
//      table in src/settings/themeResolution.ts), "Match system" following
//      the device, Paper's Dark borrowing Reading Room Dark until #170.
//   2. Migration: EVERY pre-#169 flat theme value maps onto its family with
//      its version PINNED (never "system"); the retired Trans / Bi pride
//      themes land on Reading Room and arm the one-time notice; Custom gains
//      the missing version's record; idempotent; brand-new readers default
//      to "system".
//   3. Seams: the stored row, the mirror, and the import preferences block
//      all migrate; an old bundle's export-era manifest hash is accepted
//      and tampering still refuses.
//   4. Round-trip: the new settings survive export → import → load.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { zipSync } from "fflate";
import {
  ArticleSchema,
  ReaderSettingsSchema,
  defaultHighlightSlots,
  type CanonicalArticle,
  type ReaderSettings,
} from "../../../src/content/schema";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import {
  LEGACY_THEMES,
  hasLegacyTheme,
  migrateReaderSettings,
} from "../../../src/settings/settingsMigration";
import { PRESET_SEEDS, seedCustomTheme } from "../../../src/settings/customTheme";
import {
  THEME_PALETTES,
  flippedAppearance,
  resolveAppearance,
  resolvePalette,
} from "../../../src/settings/themeResolution";
import { readSettingsMirror, SETTINGS_MIRROR_KEY } from "../../../src/settings/settingsMirror";
import { computeManifest, sha256Hex } from "../../../src/portability/manifest";
import { ExportBundleSchema } from "../../../src/portability/bundle";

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

/** A real pre-#169 (settings v9) row in the v9 schema key order — the
 * export-era shape an older exporter parsed and hashed. */
function v9Row(theme: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 9,
    font: "serif",
    size: 18,
    measure: 64,
    spacing: "comfortable",
    theme,
    ...extra,
    animatePageTurns: false,
    readingMode: "paginated",
    showReadAloud: true,
    speechNoticeDismissed: false,
    rate: 1,
    librarySort: "recently-added",
    openAfterAdd: true,
    highlightSlots: defaultHighlightSlots(),
    defaultHighlightSlotId: "slot-1",
    showMarginNotes: true,
  };
}

// ── 1. Resolution ────────────────────────────────────────────────────────────

describe("theme resolution (issue #169)", () => {
  it("Match system follows the device; a pinned version ignores it", () => {
    expect(resolveAppearance("system", true)).toBe("dark");
    expect(resolveAppearance("system", false)).toBe("light");
    expect(resolveAppearance("light", true)).toBe("light");
    expect(resolveAppearance("dark", false)).toBe("dark");
  });

  it("jsdom has no matchMedia: Match system resolves Light", () => {
    expect(resolveAppearance("system")).toBe("light");
  });

  it.each([
    ["reading-room", "light", "light"],
    ["reading-room", "dark", "dark"],
    ["paper", "light", "sepia"],
    ["paper", "dark", "paper-dark"],
    ["marxism", "light", "marxism-light"],
    ["marxism", "dark", "marxism-dark"],
    ["high-contrast", "light", "high-contrast-light"],
    ["high-contrast", "dark", "high-contrast-dark"],
    ["custom", "light", "custom-light"],
    ["custom", "dark", "custom-dark"],
  ] as const)("%s × %s → palette %s", (theme, appearance, palette) => {
    expect(resolvePalette(theme, appearance)).toBe(palette);
  });

  it("no theme borrows another theme's version (issue #170 authored Paper Dark)", () => {
    const palettes = Object.values(THEME_PALETTES).flatMap((v) => [v.light, v.dark]);
    expect(new Set(palettes).size).toBe(palettes.length);
  });

  it("the D shortcut flips the shown version", () => {
    expect(flippedAppearance("light")).toBe("dark");
    expect(flippedAppearance("dark")).toBe("light");
  });

  it("a brand-new reader starts on Reading Room, Match system", () => {
    expect(DEFAULT_SETTINGS.theme).toBe("reading-room");
    expect(DEFAULT_SETTINGS.appearance).toBe("system");
  });
});

// ── 2. Migration — every legacy value ────────────────────────────────────────

describe("migrateReaderSettings — every pre-#169 theme value (issue #169)", () => {
  const CASES = [
    ["light", "reading-room", "light", undefined],
    ["dark", "reading-room", "dark", undefined],
    ["sepia", "paper", "light", undefined],
    ["marxism-light", "marxism", "light", undefined],
    ["marxism-dark", "marxism", "dark", undefined],
    ["custom-light", "custom", "light", undefined],
    ["custom-dark", "custom", "dark", undefined],
    ["trans-light", "reading-room", "light", "trans-light"],
    ["bi-dark", "reading-room", "dark", "bi-dark"],
  ] as const;

  it("the legacy table covers exactly the nine flat values", () => {
    expect(Object.keys(LEGACY_THEMES).sort()).toEqual(CASES.map(([legacy]) => legacy).sort());
  });

  it.each(CASES)(
    "%s → %s, %s pinned (retired notice: %s), and parses",
    (legacy, theme, appearance, retired) => {
      const extra = legacy.startsWith("custom")
        ? {
            [legacy === "custom-light" ? "customLightTheme" : "customDarkTheme"]: seedCustomTheme(
              legacy === "custom-light" ? "light" : "dark",
            ),
          }
        : {};
      const out = migrateReaderSettings(v9Row(legacy, extra)) as Record<string, unknown>;
      expect(out.theme).toBe(theme);
      expect(out.appearance).toBe(appearance);
      expect(out.appearance).not.toBe("system");
      expect(out.retiredThemeNotice).toBe(retired);
      // schemaVersion is never mutated (the readingMode/voice precedent).
      expect(out.schemaVersion).toBe(9);
      const parsed = ReaderSettingsSchema.safeParse(out);
      expect(parsed.success).toBe(true);
    },
  );

  it("Custom keeps the stored version byte-exact and seeds the other from its matching preset", () => {
    const edited = { baseTheme: "dark" as const, tokens: { ...PRESET_SEEDS.dark, ink: "#EDE6D9" } };
    const out = migrateReaderSettings(v9Row("custom-dark", { customDarkTheme: edited })) as Record<
      string,
      unknown
    >;
    // Issue #171 — the records merge into ONE named theme "Custom".
    const [theme] = out.customThemes as Array<Record<string, unknown>>;
    expect(theme?.dark).toEqual(edited);
    expect(theme?.light).toEqual(seedCustomTheme("light"));
    expect(out.customThemeId).toBe("ct-custom");
  });

  it("an existing other-version record is kept, never re-seeded", () => {
    const light = {
      baseTheme: "sepia" as const,
      tokens: { ...PRESET_SEEDS.sepia, accent: "#6B4423" },
    };
    const out = migrateReaderSettings(
      v9Row("custom-dark", { customLightTheme: light, customDarkTheme: seedCustomTheme("dark") }),
    ) as Record<string, unknown>;
    expect((out.customThemes as Array<Record<string, unknown>>)[0]?.light).toEqual(light);
  });

  it("a Custom row missing its active record still fails parse — never coerced", () => {
    const out = migrateReaderSettings(v9Row("custom-light"));
    expect(ReaderSettingsSchema.safeParse(out).success).toBe(false);
  });

  it("is idempotent: a migrated row passes through UNCHANGED (same reference)", () => {
    const once = migrateReaderSettings(v9Row("bi-dark"));
    expect(migrateReaderSettings(once)).toBe(once);
  });

  it("a legacy theme carrying an appearance is not a shape any build wrote — passes through to fail parse", () => {
    const row = { ...v9Row("dark"), appearance: "dark" };
    expect(migrateReaderSettings(row)).toBe(row);
    expect(ReaderSettingsSchema.safeParse(row).success).toBe(false);
  });

  it("the input row is never mutated", () => {
    const row = v9Row("trans-light");
    const snapshot = JSON.stringify(row);
    migrateReaderSettings(row);
    expect(JSON.stringify(row)).toBe(snapshot);
  });

  it("hasLegacyTheme recognizes only flat values", () => {
    expect(hasLegacyTheme(v9Row("sepia"))).toBe(true);
    expect(hasLegacyTheme({ theme: "paper" })).toBe(false);
    expect(hasLegacyTheme(null)).toBe(false);
  });
});

// ── 3. Seams ─────────────────────────────────────────────────────────────────

describe("the settings-entry seams migrate (issue #169)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await wipeDatabase();
  });

  it("a stored pre-#169 row loads ok (never WipeConfirm) with the retired notice armed", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { loadSettings } = await import("../../../src/persistence/settingsStore");
    await db.settings.put({ key: "reader-prefs", value: v9Row("bi-dark") });
    const result = await loadSettings();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.settings.theme).toBe("reading-room");
    expect(result.settings.appearance).toBe("dark");
    expect(result.settings.retiredThemeNotice).toBe("bi-dark");
  });

  it("a painted pre-#169 mirror is still a useful hint (not null)", () => {
    window.localStorage.setItem(SETTINGS_MIRROR_KEY, JSON.stringify(v9Row("marxism-dark")));
    const s = readSettingsMirror();
    expect(s?.theme).toBe("marxism");
    expect(s?.appearance).toBe("dark");
  });
});

function sampleArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: "example-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/article",
      title: "Example article",
      author: "An Author",
      retrievedAt: "2026-08-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "a".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Example paragraph text.", marks: [] }] }],
    footnotes: [],
  });
}

/** An older build's bundle: the preferences block carries a flat theme and
 * the claimed manifest hashes that export-era block (exactly what the
 * pre-#169 exporter produced); every other block hashes as today. */
async function legacyThemeBundle(prefs: Record<string, unknown>, claimed?: string): Promise<File> {
  const rawBundle = {
    schemaVersion: 14 as const,
    exportedAt: "2026-11-01T00:00:00.000Z",
    appVersion: "test",
    articles: [sampleArticle()],
    locations: [],
    highlights: [],
    notes: [],
    preferences: prefs,
    fixtureIds: [],
    books: [],
    assets: [],
    readingSessions: [],
    subscriptions: [],
    starterRemoved: false,
    articleNotes: [],
    collections: [],
    completions: [],
    collectionActiveEntries: [],
    corrections: [],
  };
  const parsed = ExportBundleSchema.parse({
    ...rawBundle,
    preferences: migrateReaderSettings(prefs),
  });
  const manifest = await computeManifest(parsed);
  const preferences = claimed ?? (await sha256Hex(new TextEncoder().encode(JSON.stringify(prefs))));
  return new File(
    [
      zipSync({
        "bundle.json": new TextEncoder().encode(JSON.stringify(rawBundle)),
        "manifest.json": new TextEncoder().encode(
          JSON.stringify({ ...manifest, blocks: { ...manifest.blocks, preferences } }),
        ),
      }),
    ],
    "legacy-theme.zip",
  );
}

describe("old export bundles still import (issue #169)", () => {
  it.each(Object.keys(LEGACY_THEMES).filter((t) => !t.startsWith("custom")))(
    "a v14 bundle on %s imports with its version pinned (export-era manifest accepted)",
    async (legacy) => {
      const { validateBundle } = await import("../../../src/portability/ExportImportService");
      const result = await validateBundle(await legacyThemeBundle(v9Row(legacy)));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const expected = LEGACY_THEMES[legacy]!;
      expect(result.bundle.preferences.theme).toBe(expected.theme);
      expect(result.bundle.preferences.appearance).toBe(expected.appearance);
      expect(result.bundle.preferences.retiredThemeNotice).toBe(expected.retired);
    },
  );

  it("a v14 bundle on Custom light imports as ONE custom theme with its Dark version seeded (#171)", async () => {
    const { validateBundle } = await import("../../../src/portability/ExportImportService");
    const prefs = v9Row("custom-light", { customLightTheme: seedCustomTheme("sepia") });
    const result = await validateBundle(await legacyThemeBundle(prefs));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundle.preferences.customThemes?.[0]?.light).toEqual(seedCustomTheme("sepia"));
    expect(result.bundle.preferences.customThemes?.[0]?.dark).toEqual(seedCustomTheme("dark"));
    expect(result.bundle.preferences.customThemeId).toBe("ct-custom");
  });

  it("a TAMPERED claimed preferences hash still refuses corrupted", async () => {
    const { validateBundle } = await import("../../../src/portability/ExportImportService");
    const result = await validateBundle(await legacyThemeBundle(v9Row("bi-dark"), "0".repeat(64)));
    expect(result).toMatchObject({
      ok: false,
      refusal: { kind: "corrupted", failedBlocks: ["preferences"] },
    });
  });
});

// ── 4. Round-trip ────────────────────────────────────────────────────────────

describe("theme + appearance round-trip through export/import (issue #169)", () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it.each([
    { theme: "marxism", appearance: "system" },
    { theme: "paper", appearance: "dark" },
    { theme: "reading-room", appearance: "light", retiredThemeNotice: "trans-light" },
    {
      theme: "custom",
      appearance: "dark",
      customThemes: [
        {
          id: "ct-mine",
          name: "Mine",
          duplicatedFrom: "paper",
          light: seedCustomTheme("light"),
          dark: { baseTheme: "dark", tokens: { ...PRESET_SEEDS.dark, accent: "#c49a6c" } },
        },
      ],
      customThemeId: "ct-mine",
    },
  ] as Array<Partial<ReaderSettings>>)("%j survives export → import → load", async (patch) => {
    const { saveSettings, loadSettings } = await import("../../../src/persistence/settingsStore");
    const { buildBundle, validateBundle, applyImport } =
      await import("../../../src/portability/ExportImportService");
    const { detectImportPreview, resolveImportPlan } =
      await import("../../../src/portability/conflicts");
    const chosen: ReaderSettings = { ...DEFAULT_SETTINGS, ...patch };
    await saveSettings(chosen);
    const { bytes } = await buildBundle();
    await wipeDatabase();
    const validation = await validateBundle(
      new File([new Uint8Array(bytes)], "keepbook-bundle-v1.zip", { type: "application/zip" }),
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.bundle.schemaVersion).toBe(16);
    expect(validation.bundle.preferences.schemaVersion).toBe(11);
    const preview = await detectImportPreview(validation.bundle);
    const plan = await resolveImportPlan(
      validation.bundle,
      preview,
      {
        book: "skip",
        "article-revision": "skip",
        "article-content-divergence": "skip",
        "article-metadata-override": "skip",
        "highlight-id": "skip",
        "note-id": "skip",
        "article-note-id": "skip",
        location: "skip",
      },
      true,
      undefined,
      validation.assets,
    );
    await applyImport(plan);
    const loaded = await loadSettings();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.settings).toEqual(ReaderSettingsSchema.parse(chosen));
  });
});
