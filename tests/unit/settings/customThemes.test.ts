// tests/unit/settings/customThemes.test.ts
// Issue #171 (ADR 0022, GLOSSARY "Custom theme") — named custom themes:
//   1. Migration: the pre-#171 Custom light / Custom dark records merge into
//      ONE theme named "Custom" (both / only one / none), a missing version
//      filled from Reading Room's; a device that showed Custom points at it.
//   2. Duplicate from ANY theme (every built-in, and another custom theme),
//      rename, independent version edits, the list cap.
//   3. Delete-active fallback: the theme it was duplicated from, else
//      Reading Room — through a chain of deleted sources — appearance kept;
//      the same rule when another device (an import, later sync) deleted it.
//   4. Seams + bundles: the store and mirror settle a dangling reference;
//      a v15 bundle (the last writer before #171) still imports, its
//      export-era manifest hash accepted and tampering refused.
import { beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { zipSync } from "fflate";
import {
  ArticleSchema,
  BUILT_IN_THEMES,
  LEGACY_CUSTOM_THEME_ID,
  MAX_CUSTOM_THEMES,
  ReaderSettingsSchema,
  type CanonicalArticle,
  type CustomTheme,
  type ReaderSettings,
} from "../../../src/content/schema";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { migrateReaderSettings } from "../../../src/settings/settingsMigration";
import { PRESET_SEEDS, seedCustomTheme } from "../../../src/settings/customTheme";
import {
  activeCustomVersion,
  canAddCustomTheme,
  copyName,
  deleteCustomTheme,
  duplicateTheme,
  renameCustomTheme,
  replaceCustomThemes,
  setCustomThemeVersion,
  settleCustomThemeChoice,
} from "../../../src/settings/customThemes";
import { highlightBases } from "../../../src/settings/highlightTint";
import { HIGH_CONTRAST, THEME_PALETTES } from "../../../src/settings/themeResolution";
import { readSettingsMirror, SETTINGS_MIRROR_KEY } from "../../../src/settings/settingsMirror";
import { computeManifest, sha256Hex } from "../../../src/portability/manifest";
import { ExportBundleSchema } from "../../../src/portability/bundle";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

const EDITED_LIGHT = {
  baseTheme: "sepia" as const,
  tokens: { ...PRESET_SEEDS.sepia, accent: "#6B4423" },
};
const EDITED_DARK = {
  baseTheme: "dark" as const,
  tokens: { ...PRESET_SEEDS.dark, ink: "#EDE6D9", brass: "#C49A6C" },
};

/** A v10 (pre-#171) settings row in the v10 schema key order — the shape
 * #169's writer stored and exported. */
function v10Row(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const { theme = "reading-room", appearance = "dark", ...records } = extra;
  return {
    schemaVersion: 10,
    font: "serif",
    size: 18,
    measure: 64,
    spacing: "comfortable",
    theme,
    appearance,
    ...records,
    animatePageTurns: false,
    readingMode: "paginated",
    showReadAloud: true,
    speechNoticeDismissed: false,
    rate: 1,
    librarySort: "recently-added",
    openAfterAdd: true,
    highlightSlots: DEFAULT_SETTINGS.highlightSlots,
    defaultHighlightSlotId: "slot-1",
    showMarginNotes: true,
  };
}

/** A parsed, current settings record with the given custom themes. */
function withThemes(themes: CustomTheme[], device: Partial<ReaderSettings> = {}): ReaderSettings {
  return { ...DEFAULT_SETTINGS, customThemes: themes, ...device };
}

function theme(id: string, duplicatedFrom: CustomTheme["duplicatedFrom"], name = id): CustomTheme {
  return {
    id,
    name,
    duplicatedFrom,
    light: seedCustomTheme("light"),
    dark: seedCustomTheme("dark"),
  };
}

// ── 1. Migration ─────────────────────────────────────────────────────────────

describe("migration — the two Custom records merge into one theme named Custom", () => {
  it("BOTH records: one theme carrying both byte-exact; a Custom device points at it", () => {
    const out = migrateReaderSettings(
      v10Row({ theme: "custom", customLightTheme: EDITED_LIGHT, customDarkTheme: EDITED_DARK }),
    ) as Record<string, unknown>;
    expect(out).not.toHaveProperty("customLightTheme");
    expect(out).not.toHaveProperty("customDarkTheme");
    expect(out.customThemes).toEqual([
      {
        id: LEGACY_CUSTOM_THEME_ID,
        name: "Custom",
        duplicatedFrom: "reading-room",
        light: EDITED_LIGHT,
        dark: EDITED_DARK,
      },
    ]);
    expect(out.theme).toBe("custom");
    expect(out.customThemeId).toBe(LEGACY_CUSTOM_THEME_ID);
    const parsed = ReaderSettingsSchema.safeParse(out);
    expect(parsed.success).toBe(true);
  });

  it.each([
    ["only Light", { customLightTheme: EDITED_LIGHT }, EDITED_LIGHT, seedCustomTheme("light")],
    ["only Dark", { customDarkTheme: EDITED_DARK }, seedCustomTheme("light"), EDITED_DARK],
  ] as const)(
    "%s: the missing version is filled from Reading Room's matching version",
    (_label, records, expectedLight, expectedDark) => {
      const out = migrateReaderSettings(v10Row({ theme: "paper", ...records })) as ReaderSettings;
      const [merged] = out.customThemes ?? [];
      expect(merged?.light).toEqual(expectedLight);
      // Reading Room's Dark version is the "dark" palette's seed.
      expect(merged?.dark).toEqual(
        "customDarkTheme" in records ? expectedDark : seedCustomTheme("dark"),
      );
      // A device that was not on Custom keeps its theme; no choice is minted.
      expect(out.theme).toBe("paper");
      expect(out).not.toHaveProperty("customThemeId");
      expect(ReaderSettingsSchema.safeParse(out).success).toBe(true);
    },
  );

  it("NO records: no custom theme is created and the row is untouched (same reference)", () => {
    const row = v10Row({ theme: "marxism" });
    expect(migrateReaderSettings(row)).toBe(row);
    const parsed = ReaderSettingsSchema.parse(row);
    expect(parsed.customThemes).toBeUndefined();
  });

  it("a pre-#169 flat Custom row (v9 custom-dark) arrives as the named theme too", () => {
    const { appearance: _dropped, ...v9 } = v10Row({ customDarkTheme: EDITED_DARK });
    void _dropped;
    const out = migrateReaderSettings({
      ...v9,
      schemaVersion: 9,
      theme: "custom-dark",
    }) as ReaderSettings;
    expect(out.theme).toBe("custom");
    expect(out.appearance).toBe("dark");
    expect(out.customThemeId).toBe(LEGACY_CUSTOM_THEME_ID);
    expect(out.customThemes?.[0]?.dark).toEqual(EDITED_DARK);
    expect(out.customThemes?.[0]?.light).toEqual(seedCustomTheme("light"));
  });

  it("is idempotent: a migrated row passes through UNCHANGED (same reference)", () => {
    const once = migrateReaderSettings(
      v10Row({ theme: "custom", customLightTheme: EDITED_LIGHT, customDarkTheme: EDITED_DARK }),
    );
    expect(migrateReaderSettings(once)).toBe(once);
  });

  it("the store and the mirror mint the SAME row (deterministic identity)", async () => {
    const raw = v10Row({ theme: "custom", customLightTheme: EDITED_LIGHT });
    window.localStorage.setItem(SETTINGS_MIRROR_KEY, JSON.stringify(raw));
    const mirrored = readSettingsMirror();
    const stored = ReaderSettingsSchema.parse(migrateReaderSettings(raw));
    expect(mirrored).toEqual(stored);
    expect(stored.customThemeId).toBe(LEGACY_CUSTOM_THEME_ID);
  });
});

// ── 2. Duplicate, rename, edit ───────────────────────────────────────────────

describe("duplicate from any theme", () => {
  it.each(BUILT_IN_THEMES)("%s: the copy holds BOTH of its versions and is shown", (family) => {
    const patch = duplicateTheme(DEFAULT_SETTINGS, family, "ct-copy");
    expect(patch).toBeDefined();
    const copy = patch?.customThemes?.[0];
    const palettes = THEME_PALETTES[family];
    expect(copy?.light).toEqual(seedCustomTheme(palettes.light as keyof typeof PRESET_SEEDS));
    expect(copy?.dark).toEqual(seedCustomTheme(palettes.dark as keyof typeof PRESET_SEEDS));
    expect(copy?.duplicatedFrom).toBe(family);
    expect(patch?.theme).toBe("custom");
    expect(patch?.customThemeId).toBe("ct-copy");
    expect(
      ReaderSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...patch, appearance: "dark" }).success,
    ).toBe(true);
  });

  it("names the copy after its source, never repeating a name", () => {
    expect(duplicateTheme(DEFAULT_SETTINGS, "paper", "ct-a")?.customThemes?.[0]?.name).toBe(
      "Paper copy",
    );
    expect(copyName("Paper", ["Paper copy"])).toBe("Paper copy 2");
    expect(copyName("x".repeat(40), []).length).toBeLessThanOrEqual(40);
  });

  it("a custom theme duplicates as a DEEP copy of both versions", () => {
    const source: CustomTheme = { ...theme("ct-src", "paper", "Mine"), dark: EDITED_DARK };
    const s = withThemes([source], { theme: "custom", customThemeId: "ct-src" });
    const patch = duplicateTheme(s, "ct-src", "ct-copy");
    const copy = patch?.customThemes?.[1];
    expect(copy?.name).toBe("Mine copy");
    expect(copy?.duplicatedFrom).toBe("ct-src");
    expect(copy?.dark).toEqual(EDITED_DARK);
    expect(copy?.dark).not.toBe(source.dark);
    expect(copy?.dark.tokens).not.toBe(source.dark.tokens);
    // Appended after the existing custom themes.
    expect(patch?.customThemes?.map((t) => t.id)).toEqual(["ct-src", "ct-copy"]);
  });

  it("a copy of High Contrast keeps the stricter contrast targets in both versions", () => {
    const patch = duplicateTheme(DEFAULT_SETTINGS, "high-contrast", "ct-hc");
    const s = { ...DEFAULT_SETTINGS, ...patch };
    expect(highlightBases(s, "light").targets).toEqual(HIGH_CONTRAST);
    expect(highlightBases(s, "dark").targets).toEqual(HIGH_CONTRAST);
  });

  it("is unavailable at the cap (never a silent drop)", () => {
    const full = withThemes(
      Array.from({ length: MAX_CUSTOM_THEMES }, (_, i) => theme(`ct-${i}`, "paper")),
    );
    expect(canAddCustomTheme(full)).toBe(false);
    expect(duplicateTheme(full, "paper")).toBeUndefined();
  });
});

describe("rename and independent version edits", () => {
  const s = withThemes([theme("ct-a", "paper", "Mine")], {
    theme: "custom",
    customThemeId: "ct-a",
  });

  it("rename trims; an empty or unchanged name is no change", () => {
    expect(renameCustomTheme(s, "ct-a", "  Evening  ")?.customThemes?.[0]?.name).toBe("Evening");
    expect(renameCustomTheme(s, "ct-a", "   ")).toBeUndefined();
    expect(renameCustomTheme(s, "ct-a", "Mine")).toBeUndefined();
  });

  it("an edit to one version never rides into the other", () => {
    const next = { ...s, ...setCustomThemeVersion(s, "ct-a", "dark", EDITED_DARK) };
    expect(next.customThemes?.[0]?.dark).toEqual(EDITED_DARK);
    expect(next.customThemes?.[0]?.light).toEqual(seedCustomTheme("light"));
    expect(activeCustomVersion(next, "custom-dark")).toEqual(EDITED_DARK);
    expect(activeCustomVersion(next, "custom-light")).toEqual(seedCustomTheme("light"));
  });
});

// ── 3. Delete-active fallback ────────────────────────────────────────────────

describe("deleting the active custom theme", () => {
  it("falls back to the BUILT-IN it was duplicated from; appearance kept", () => {
    const s = withThemes([theme("ct-a", "marxism")], {
      theme: "custom",
      customThemeId: "ct-a",
      appearance: "dark",
    });
    const next = { ...s, ...deleteCustomTheme(s, "ct-a") };
    expect(next.theme).toBe("marxism");
    expect(next.customThemeId).toBeUndefined();
    expect(next.customThemes).toBeUndefined();
    expect(next.appearance).toBe("dark");
  });

  it("falls back to the CUSTOM theme it was duplicated from when that still exists", () => {
    const s = withThemes([theme("ct-a", "paper"), theme("ct-b", "ct-a")], {
      theme: "custom",
      customThemeId: "ct-b",
    });
    const next = { ...s, ...deleteCustomTheme(s, "ct-b") };
    expect(next.theme).toBe("custom");
    expect(next.customThemeId).toBe("ct-a");
  });

  it("the source-deleted chain: B (from A, from Paper) lands on Paper after A was deleted", () => {
    let s = withThemes([theme("ct-a", "paper"), theme("ct-b", "ct-a")], {
      theme: "custom",
      customThemeId: "ct-b",
    });
    // Deleting A (not active) re-points B at A's own source.
    s = { ...s, ...deleteCustomTheme(s, "ct-a") };
    expect(s.customThemes?.[0]?.duplicatedFrom).toBe("paper");
    expect(s.customThemeId).toBe("ct-b");
    s = { ...s, ...deleteCustomTheme(s, "ct-b") };
    expect(s.theme).toBe("paper");
  });

  it("falls back to Reading Room when no source survives", () => {
    const s = withThemes([theme("ct-b", "ct-gone")], { theme: "custom", customThemeId: "ct-b" });
    expect({ ...s, ...deleteCustomTheme(s, "ct-b") }.theme).toBe("reading-room");
  });

  it("deleting a theme the device does not show keeps the device's choice", () => {
    const s = withThemes([theme("ct-a", "paper"), theme("ct-b", "paper")], {
      theme: "custom",
      customThemeId: "ct-a",
    });
    const patch = deleteCustomTheme(s, "ct-b");
    expect(patch).not.toHaveProperty("theme");
    expect(patch.customThemes?.map((t) => t.id)).toEqual(["ct-a"]);
  });
});

describe("deleted on ANOTHER device (import / sync replacing the library's list)", () => {
  it("lands this device on the documented fallback, appearance kept", () => {
    const device = withThemes([theme("ct-a", "paper"), theme("ct-b", "ct-a")], {
      theme: "custom",
      customThemeId: "ct-b",
      appearance: "light",
    });
    // The other device deleted B (and, by the same rule, kept A).
    const arrived = replaceCustomThemes(device, [theme("ct-a", "paper")]);
    expect(arrived.theme).toBe("custom");
    expect(arrived.customThemeId).toBe("ct-a");
    expect(arrived.appearance).toBe("light");
    // …and when A went too, B's known chain leads to Paper.
    expect(replaceCustomThemes(device, []).theme).toBe("paper");
    expect(replaceCustomThemes(device, [])).not.toHaveProperty("customThemes");
  });

  it("a theme still present keeps the device where it was", () => {
    const device = withThemes([theme("ct-a", "paper")], { theme: "custom", customThemeId: "ct-a" });
    const arrived = replaceCustomThemes(device, [{ ...theme("ct-a", "paper"), name: "Renamed" }]);
    expect(arrived.customThemeId).toBe("ct-a");
    expect(arrived.customThemes?.[0]?.name).toBe("Renamed");
  });

  it("settleCustomThemeChoice returns the SAME object when nothing dangles", () => {
    const device = withThemes([theme("ct-a", "paper")], { theme: "custom", customThemeId: "ct-a" });
    expect(settleCustomThemeChoice(device)).toBe(device);
  });

  it("a dangling reference read from the mirror settles to Reading Room (never corrupt)", () => {
    const row = {
      ...DEFAULT_SETTINGS,
      appearance: "dark",
      theme: "custom",
      customThemes: [theme("ct-a", "paper")],
      customThemeId: "ct-gone",
    };
    window.localStorage.setItem(SETTINGS_MIRROR_KEY, JSON.stringify(row));
    const read = readSettingsMirror();
    expect(read?.theme).toBe("reading-room");
    expect(read?.appearance).toBe("dark");
    expect(read).not.toHaveProperty("customThemeId");
  });
});

// ── 4. Old bundles still import ──────────────────────────────────────────────

function sampleArticle(): CanonicalArticle {
  return ArticleSchema.parse({
    id: "example-article",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/article",
      title: "Example article",
      retrievedAt: "2026-08-01T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "a".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Example.", marks: [] }] }],
    footnotes: [],
  });
}

/** A v15 bundle (the #169/#170 writer) whose preferences block carries the
 * two Custom records, its claimed manifest hashing that export-era block. */
async function v15Bundle(prefs: Record<string, unknown>, claimed?: string): Promise<File> {
  const rawBundle = {
    schemaVersion: 15 as const,
    exportedAt: "2026-11-20T00:00:00.000Z",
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
    "v15.zip",
  );
}

describe("a v15 bundle with the two Custom records still imports", () => {
  beforeEach(() => window.localStorage.clear());

  it.each([
    [
      "both records, Custom active",
      { theme: "custom", customLightTheme: EDITED_LIGHT, customDarkTheme: EDITED_DARK },
    ],
    ["one record, a built-in active", { theme: "paper", customDarkTheme: EDITED_DARK }],
  ])("%s: merged into the named theme; export-era hash accepted", async (_label, extra) => {
    const { validateBundle } = await import("../../../src/portability/ExportImportService");
    const prefs = v10Row(extra);
    const result = await validateBundle(await v15Bundle(prefs));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const imported = result.bundle.preferences;
    expect(imported.customThemes).toHaveLength(1);
    expect(imported.customThemes?.[0]?.name).toBe("Custom");
    expect(imported.customThemes?.[0]?.dark).toEqual(EDITED_DARK);
    expect(imported.theme).toBe(extra.theme);
    expect(imported.customThemeId).toBe(
      extra.theme === "custom" ? LEGACY_CUSTOM_THEME_ID : undefined,
    );
  });

  it("a tampered claimed preferences hash still refuses corrupted", async () => {
    const { validateBundle } = await import("../../../src/portability/ExportImportService");
    const prefs = v10Row({
      theme: "custom",
      customLightTheme: EDITED_LIGHT,
      customDarkTheme: EDITED_DARK,
    });
    const result = await validateBundle(await v15Bundle(prefs, "0".repeat(64)));
    expect(result).toMatchObject({
      ok: false,
      refusal: { kind: "corrupted", failedBlocks: ["preferences"] },
    });
  });
});
