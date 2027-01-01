// src/settings/settingsMigration.ts
// The pre-parse settings normalizer applied to the RAW record at every
// settings-entry seam (settingsStore.loadSettings, settingsMirror
// .readSettingsMirror, the ExportImportService import preferences block)
// BEFORE ReaderSettingsSchema.safeParse — the D21-03 clampLegacyMeasure
// discipline (src/settings/legacyMeasure.ts), which this module COMPOSES.
//
// Issue #120 — the legacy ONE-slot custom theme (theme "custom" +
// customTheme, the issue #86 shape, including while a preset is active)
// maps into the TWO independently saved
// slots:
//   - a dark-seeded record (baseTheme "dark") migrates into Custom dark;
//   - any other seeded record (baseTheme "sepia"/"light") migrates into
//     Custom light;
//   - the OTHER slot starts from its matching preset (Custom light ← the
//     light preset, Custom dark ← the dark preset) so both slots exist with
//     coherent dispositions immediately after the migration.
// The five edited tokens ride byte-exact (case preserved — hydration never
// coerces), so the active appearance survives the migration whole.
//
// STATE-04 (never-silently-coerce): the migration maps EXACTLY the known
// legacy shape. A row with theme "custom" but NO (or a non-object)
// customTheme record passes through UNTOUCHED so the downstream parse still
// FAILS (the theme enum no longer carries "custom") and the seam's
// corrupt/null contract fires — actual corruption is never silently coerced
// or repaired. An invalid baseTheme/hex inside a carried record likewise
// fails the record schema downstream. schemaVersion is NOT mutated (the
// readingMode/voice .default() precedent — the row keeps its written
// version until the reader's next save emits the current canonical one).
//
// No Dexie store change, no migration prompt, silent by design (Pitfall 9
// — the settings store is key-value; Dexie is opaque to the value shape).
//
// Issue #222 — the slot dormancy migration: a pre-#222 row's slots carry
// `customColor` without the `customColorActive` key. The reader's EXISTING
// state arrives ACTIVE (a stored hex was — by the only semantics #196
// had — the slot's live color choice), so every slot WITH a snapshot gains
// `customColorActive: true` and every slot WITHOUT one gains `false`. The
// field is required by the schema (no hydration default — a written v8 row
// must round-trip byte-stably through every parse), so the fill happens
// here, pre-parse, at every settings-entry seam. The rule composes with the
// legacy-theme migration below (the two touch disjoint keys) and is
// IDEMPOTENT: a row whose slots all carry the key passes through UNCHANGED
// (same reference). Garbage `highlightSlots` rides through untouched so the
// downstream parse still fails — the honest corrupt routing, never a
// silent reshape.
//
// Issue #41 (ADR 0012) — the slot identity migration: a pre-#41 (v7/v8) row
// carries id-less slots and the default as a POSITION index
// (`defaultHighlightSlot`). Every id-less slot gains the deterministic
// legacy identity of its position (legacySlotId — deterministic, so the
// store, the mirror, and an import all mint the SAME ids and a migrated row
// is byte-stable), and the default index maps onto the identity of the slot
// it named; the index key is dropped. An index that names no slot is NEVER
// silently coerced: the mapped default is left as `null`, which fails the
// downstream parse → the honest corrupt routing. Idempotent: a row whose
// slots all carry ids and that has no index key returns the SAME reference.
//
// Issue #169 (ADR 0022) — the flat theme list splits into a theme FAMILY
// plus an appearance. Every pre-#169 theme value maps (LEGACY_THEMES below)
// onto its family with its version PINNED as the appearance — an existing
// reader never lands on "Match system" (only a brand-new reader's defaults
// do). The retired Trans pride / Bi pride themes (ADR 0006) land on Reading
// Room Light / Dark and set `retiredThemeNotice` so the reader is told
// once. (A Custom row's missing version is filled by the #171 merge.)
// Runs AFTER the #120 one-slot migration (which may itself rewrite
// "custom" → "custom-light"/"custom-dark"). Idempotent: a row whose theme is
// already a family is untouched. A row carrying a legacy theme AND an
// `appearance` key is not a shape any build wrote — it passes through so
// the parse fails (the honest corrupt routing).
//
// Issue #171 (ADR 0022) — named custom themes. The two Custom records
// (`customLightTheme` / `customDarkTheme` — however they arrived: written
// by #120/#169, or produced by the rules above) merge into ONE custom theme
// named "Custom" with the deterministic identity LEGACY_CUSTOM_THEME_ID, so
// the store, the mirror and an import all mint the same row. A missing
// version is filled from Reading Room's matching version; a row whose theme
// was Custom now points at the merged theme. A row with neither record gains
// no custom theme. Runs LAST. Idempotent: a row without either record key is
// untouched. The carried records ride verbatim (the record schema stays the
// trust boundary — a garbage record still fails the parse honestly).
//
// Issue #241 — the single `librarySort` became per-section orders. A row
// carrying it moves the value VERBATIM onto `articleSort` (the Articles
// section keeps the order the reader chose; Books starts at the default);
// the key is dropped. An out-of-union value is not repaired: it fails the
// articleSort enum downstream (the honest corrupt routing librarySort had).
// A row that already carries articleSort keeps it (not a shape any build
// wrote — the newer key is the truth). Idempotent: a row without the key
// is untouched.
import { clampLegacyMeasure } from "./legacyMeasure";
import { seedCustomTheme } from "./customTheme";
import { LEGACY_CUSTOM_THEME_ID, defaultHighlightSlots, legacySlotId } from "../content/schema";

/**
 * Issue #41 — give a RAW row's id-less slots their legacy identities and map
 * the legacy default index onto an identity. Returns a NEW row when (and
 * only when) something mapped; null otherwise.
 */
function fillSlotIdentity(row: Record<string, unknown>): Record<string, unknown> | null {
  const slots = row.highlightSlots;
  const hasLegacyDefault = Object.hasOwn(row, "defaultHighlightSlot");
  let filledSlots: unknown[] | null = null;
  if (Array.isArray(slots)) {
    let filled = false;
    const next = slots.map((slot, i) => {
      if (slot === null || typeof slot !== "object") return slot;
      const s = slot as Record<string, unknown>;
      if (Object.hasOwn(s, "id")) return slot;
      filled = true;
      return { id: legacySlotId(i), ...s };
    });
    if (filled) filledSlots = next;
  }
  if (filledSlots === null && !hasLegacyDefault) return null;
  const migrated: Record<string, unknown> = { ...row };
  if (filledSlots !== null) migrated.highlightSlots = filledSlots;
  if (hasLegacyDefault) {
    delete migrated.defaultHighlightSlot;
    if (!Object.hasOwn(row, "defaultHighlightSlotId")) {
      const index = row.defaultHighlightSlot;
      // A pre-slot row (no slot array) indexes the shipped five.
      const list = Array.isArray(migrated.highlightSlots)
        ? (migrated.highlightSlots as unknown[])
        : null;
      const count = list ? list.length : defaultHighlightSlots().length;
      let mapped: string | null = null;
      if (typeof index === "number" && Number.isInteger(index) && index >= 0 && index < count) {
        const target = list?.[index];
        const id =
          list === null
            ? legacySlotId(index)
            : target !== null && typeof target === "object"
              ? (target as Record<string, unknown>).id
              : undefined;
        if (typeof id === "string") mapped = id;
      }
      migrated.defaultHighlightSlotId = mapped;
    }
  }
  return migrated;
}

/**
 * Issue #222 — fill the slots' pre-#222 dormancy key on a RAW row: a slot
 * object with a (string-valued) `customColor` and no `customColorActive`
 * gains `true`; a slot object without either gains `false`. Slots that
 * already carry the key, and non-object slot entries, ride verbatim (the
 * record schema downstream remains the trust boundary for their shape).
 * Returns a NEW row when (and only when) at least one slot was filled;
 * every other input returns the SAME row reference (idempotent at the
 * seams — callers rely on the identity to skip re-writes).
 */
function fillSlotDormancy(row: Record<string, unknown>): Record<string, unknown> | null {
  const slots = row.highlightSlots;
  if (!Array.isArray(slots)) return null;
  let filled = false;
  const next = slots.map((slot) => {
    if (slot === null || typeof slot !== "object") return slot;
    const s = slot as Record<string, unknown>;
    if (Object.hasOwn(s, "customColorActive")) return slot;
    filled = true;
    return {
      ...s,
      customColorActive: typeof s.customColor === "string",
    };
  });
  if (!filled) return null;
  return { ...row, highlightSlots: next };
}

/** Issue #169 — every pre-#169 flat theme value → its family + pinned
 * version (+ the retired theme the reader should be told about). */
export const LEGACY_THEMES: Readonly<
  Record<
    string,
    {
      theme: "reading-room" | "paper" | "marxism" | "custom";
      appearance: "light" | "dark";
      retired?: "trans-light" | "bi-dark";
    }
  >
> = {
  light: { theme: "reading-room", appearance: "light" },
  dark: { theme: "reading-room", appearance: "dark" },
  sepia: { theme: "paper", appearance: "light" },
  "marxism-light": { theme: "marxism", appearance: "light" },
  "marxism-dark": { theme: "marxism", appearance: "dark" },
  "custom-light": { theme: "custom", appearance: "light" },
  "custom-dark": { theme: "custom", appearance: "dark" },
  "trans-light": { theme: "reading-room", appearance: "light", retired: "trans-light" },
  "bi-dark": { theme: "reading-room", appearance: "dark", retired: "bi-dark" },
};

/** True when a RAW row carries a pre-#169 flat theme value. */
export function hasLegacyTheme(row: unknown): boolean {
  if (row === null || typeof row !== "object") return false;
  const theme = (row as Record<string, unknown>).theme;
  return typeof theme === "string" && Object.hasOwn(LEGACY_THEMES, theme);
}

/** Issue #169 — map a RAW row's flat theme onto family + pinned appearance.
 * Returns a NEW row when (and only when) it mapped; null otherwise. */
function splitLegacyTheme(row: Record<string, unknown>): Record<string, unknown> | null {
  if (!hasLegacyTheme(row) || Object.hasOwn(row, "appearance")) return null;
  const legacy = LEGACY_THEMES[row.theme as string]!;
  const migrated: Record<string, unknown> = {
    ...row,
    theme: legacy.theme,
    appearance: legacy.appearance,
  };
  if (legacy.retired !== undefined) migrated.retiredThemeNotice = legacy.retired;
  // A Custom row's records ride as they are: the #171 merge (below) fills a
  // missing version from Reading Room's. A Custom row with NO record at all
  // gains no custom theme, so it still fails the parse honestly.
  return migrated;
}

/**
 * Normalize a RAW settings-shaped record for the current schema: clamp the
 * enumerated legacy measure value (72 → 70, issue #18/D21-03), migrate the
 * legacy one-slot custom theme into the two-slot shape (issue #120), and
 * fill the slots' pre-#222 dormancy key (issue #222, above), split a
 * flat pre-#169 theme into family + pinned appearance, merge the two
 * pre-#171 Custom records into one named custom theme, and move the
 * pre-#241 librarySort onto articleSort. Returns a NEW
 * record when (and only when) a known legacy shape mapped; every other
 * input is returned UNTOUCHED (same reference when no rule fired) so the
 * caller's safeParse outcome is unchanged.
 */
export function migrateReaderSettings(raw: unknown): unknown {
  const clamped = clampLegacyMeasure(raw);
  if (clamped === null || typeof clamped !== "object") return clamped;
  const row = migrateOneSlotCustom(clamped as Record<string, unknown>);
  const split = splitLegacyTheme(row) ?? row;
  const merged = mergeLegacyCustomRecords(split) ?? split;
  return moveLibrarySort(merged) ?? merged;
}

/** True when a RAW row carries the pre-#241 single library sort. */
export function hasLegacyLibrarySort(row: unknown): boolean {
  return row !== null && typeof row === "object" && Object.hasOwn(row, "librarySort");
}

/** Issue #241 — move a RAW row's `librarySort` onto `articleSort`. Returns a
 * NEW row when (and only when) it moved; null otherwise. */
function moveLibrarySort(row: Record<string, unknown>): Record<string, unknown> | null {
  if (!hasLegacyLibrarySort(row)) return null;
  const migrated: Record<string, unknown> = { ...row };
  delete migrated.librarySort;
  if (!Object.hasOwn(row, "articleSort")) migrated.articleSort = row.librarySort;
  return migrated;
}

/** Issue #171 — merge the two pre-#171 Custom records into one named custom
 * theme "Custom". Returns a NEW row when (and only when) it merged; null
 * otherwise. */
function mergeLegacyCustomRecords(row: Record<string, unknown>): Record<string, unknown> | null {
  const light = row.customLightTheme;
  const dark = row.customDarkTheme;
  if (light === undefined && dark === undefined) return null;
  const migrated: Record<string, unknown> = { ...row };
  delete migrated.customLightTheme;
  delete migrated.customDarkTheme;
  // A row that already carries named themes beside the old keys is not a
  // shape any build wrote: the old keys are dropped (the reader's named
  // themes are the truth) rather than inventing a second "Custom".
  if (Object.hasOwn(row, "customThemes")) return migrated;
  migrated.customThemes = [
    {
      id: LEGACY_CUSTOM_THEME_ID,
      name: "Custom",
      // Both fills come from Reading Room, so it is also the fallback.
      duplicatedFrom: "reading-room",
      light: light ?? seedCustomTheme("light"),
      dark: dark ?? seedCustomTheme("dark"),
    },
  ];
  if (row.theme === "custom" && !Object.hasOwn(row, "customThemeId")) {
    migrated.customThemeId = LEGACY_CUSTOM_THEME_ID;
  }
  return migrated;
}

/** The pre-#169 rules (#222 dormancy, #41 identities, #120 one-slot custom
 * theme). Returns the SAME row when nothing fired. */
function migrateOneSlotCustom(row: Record<string, unknown>): Record<string, unknown> {
  const dormancyFilled = fillSlotDormancy(row);
  const identityFilled = fillSlotIdentity(dormancyFilled ?? row);
  const slotsFilled = identityFilled ?? dormancyFilled;
  if (!["custom", "sepia", "light", "dark"].includes(row.theme as string)) {
    return slotsFilled ?? row;
  }
  const legacy = row.customTheme;
  if (legacy === null || typeof legacy !== "object") return slotsFilled ?? row;
  // The carried record is passed through VERBATIM (case included) — the
  // record schema downstream remains the trust boundary for its shape.
  const record = legacy as { baseTheme?: unknown; tokens?: unknown };
  // The slot fills (when they fired) already spread the row — start from it
  // so both rules land on ONE new record.
  const migrated: Record<string, unknown> = slotsFilled ?? { ...row };
  delete migrated.customTheme;
  if (record.baseTheme === "dark") {
    if (row.theme === "custom") migrated.theme = "custom-dark";
    migrated.customDarkTheme = record;
    if (migrated.customLightTheme === undefined) {
      migrated.customLightTheme = seedCustomTheme("light");
    }
  } else {
    if (row.theme === "custom") migrated.theme = "custom-light";
    migrated.customLightTheme = record;
    if (migrated.customDarkTheme === undefined) {
      migrated.customDarkTheme = seedCustomTheme("dark");
    }
  }
  return migrated;
}
