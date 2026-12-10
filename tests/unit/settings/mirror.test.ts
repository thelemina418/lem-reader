// tests/unit/settings/mirror.test.ts
// Phase 13 (POLISH-01, D13-01/D13-02): unit tests for the localStorage
// settings mirror seam (src/settings/settingsMirror.ts). The mirror is a
// best-effort FIRST-PAINT HINT ONLY — Dexie via loadSettings stays the sole
// source of truth, and mirror failures NEVER route recovery UI (D13-03 /
// Pitfall 4: no classifyStorageError, no setStorageState, no StorageBanner
// from a mirror write). These tests pin the null-on-doubt read discipline
// (copied from settingsStore's never-silently-coerce read) and the
// no-op-on-failure write discipline.
//
// jsdom provides a real window.localStorage (localStorage is jsdom-native —
// no polyfill needed). Throwing-storage cases replace window.localStorage
// wholesale via Object.defineProperty with a stub whose accessors throw
// (quota-blocked / storage-blocked browsers), restored in afterEach.
import { afterEach, describe, expect, it } from "vitest";
import {
  clearSettingsMirror,
  readSettingsMirror,
  SETTINGS_MIRROR_KEY,
  writeSettingsMirror,
} from "../../../src/settings/settingsMirror";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { defaultHighlightSlots } from "../../../src/content/schema";
import type { ReaderSettings } from "../../../src/content/schema";

// ── Helpers ──────────────────────────────────────────────────────────────────

/** The fully non-default record the cold-load no-snap e2e also seeds
 * (Reading Room Dark, font sans, size 22, readingMode scrolling — the round-trip
 * precedent from round-trip.spec.ts L111-127). */
const NON_DEFAULT: ReaderSettings = {
  librarySort: "recently-added", // issue #115 — the additive preference
  openAfterAdd: true,
  showMarginNotes: true, // issue #127
  highlightSlots: defaultHighlightSlots(),
  defaultHighlightSlotId: "slot-1",
  showReadAloud: true,
  speechNoticeDismissed: false, // issue #163 — the remembered add-dialog checkbox
  schemaVersion: 2,
  font: "sans",
  size: 22,
  measure: 58, // D21-01 (POLISH-09): 72 left the union — 58 is the non-default step
  spacing: "spacious",
  theme: "reading-room",
  appearance: "dark",
  readingMode: "scrolling",
  rate: 1,
};

type ThrowSpec = { getItem?: boolean; setItem?: boolean; removeItem?: boolean };

/** Replace window.localStorage with a stub whose marked methods throw
 * (SecurityError/QuotaExceededError class). Returns a restore fn. */
function installThrowingLocalStorage(throws: ThrowSpec): () => void {
  const real = window.localStorage;
  const stub: Storage = {
    length: 0,
    clear: () => {},
    key: () => null,
    getItem: throws.getItem
      ? () => {
          throw new Error("SecurityError: storage blocked");
        }
      : (k: string) => real.getItem(k),
    setItem: throws.setItem
      ? () => {
          throw new Error("QuotaExceededError: storage full");
        }
      : (k: string, v: string) => real.setItem(k, v),
    removeItem: throws.removeItem
      ? () => {
          throw new Error("SecurityError: storage blocked");
        }
      : (k: string) => real.removeItem(k),
  };
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: stub,
  });
  return () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: real,
    });
  };
}

afterEach(() => {
  window.localStorage.clear();
});

// ── Behavior 1: absent key → null (first run paints defaults) ───────────────

describe("readSettingsMirror", () => {
  it("returns null when the mirror key is absent (first run)", () => {
    expect(window.localStorage.getItem(SETTINGS_MIRROR_KEY)).toBeNull();
    expect(readSettingsMirror()).toBeNull();
  });

  // ── Behavior 2: write → read round-trips the FULL record ──────────────────

  it("round-trips a full non-default ReaderSettings record", () => {
    writeSettingsMirror(NON_DEFAULT);
    expect(readSettingsMirror()).toEqual(NON_DEFAULT);
  });

  it("round-trips the DEFAULT_SETTINGS record too (all settings, one key)", () => {
    writeSettingsMirror(DEFAULT_SETTINGS);
    expect(readSettingsMirror()).toEqual(DEFAULT_SETTINGS);
  });

  // ── Behavior 3: invalid stored values → null (never coerce, never throw) ──

  it.each([
    ["corrupt JSON", "{not json at all"],
    ["wrong value shapes (size as string)", JSON.stringify({ ...NON_DEFAULT, size: "twenty-two" })],
    ["unknown enum value (theme)", JSON.stringify({ ...NON_DEFAULT, theme: "neon" })],
    [
      "unknown schemaVersion (v12 forward-reject)",
      JSON.stringify({ ...NON_DEFAULT, schemaVersion: 12 }),
    ],
    ["non-object stored value", '"just a string"'],
  ])("returns null on a stored value that fails ReaderSettingsSchema (%s)", (_label, stored) => {
    window.localStorage.setItem(SETTINGS_MIRROR_KEY, stored);
    expect(readSettingsMirror()).toBeNull();
  });

  // ── Behavior 4: throwing getItem → null, never a throw ────────────────────

  it("returns null (does not throw) when localStorage.getItem throws", () => {
    const restore = installThrowingLocalStorage({ getItem: true });
    try {
      expect(() => readSettingsMirror()).not.toThrow();
      expect(readSettingsMirror()).toBeNull();
    } finally {
      restore();
    }
  });
});

// ── Behavior 5: throwing setItem → silent no-op ──────────────────────────────

describe("writeSettingsMirror", () => {
  it("is a silent no-op (does not throw) when localStorage.setItem throws", () => {
    const restore = installThrowingLocalStorage({ setItem: true });
    try {
      expect(() => writeSettingsMirror(NON_DEFAULT)).not.toThrow();
    } finally {
      restore();
    }
  });
});

// ── Behavior 6: clear removes the key; clearing absent is a no-op ────────────

describe("clearSettingsMirror", () => {
  it("removes a written mirror key", () => {
    writeSettingsMirror(NON_DEFAULT);
    expect(window.localStorage.getItem(SETTINGS_MIRROR_KEY)).not.toBeNull();
    clearSettingsMirror();
    expect(window.localStorage.getItem(SETTINGS_MIRROR_KEY)).toBeNull();
    expect(readSettingsMirror()).toBeNull();
  });

  it("is a no-op when the key is already absent", () => {
    expect(() => clearSettingsMirror()).not.toThrow();
    expect(window.localStorage.getItem(SETTINGS_MIRROR_KEY)).toBeNull();
  });

  it("does not throw when localStorage.removeItem throws", () => {
    const restore = installThrowingLocalStorage({ removeItem: true });
    try {
      expect(() => clearSettingsMirror()).not.toThrow();
    } finally {
      restore();
    }
  });
});

// ── index.html inline-script sync checks (A2 drift guard) ───────────────────
//
// The pre-React paint-hint script in index.html cannot import
// src/settings/tokens.ts, so it carries INLINE COPIES of FONT_STACKS and
// SPACING_PRESETS between marker comments. These checks pin the copies to
// the module maps so a tokens.ts change that forgets index.html fails here
// (13-RESEARCH A2), and pin the placement/security contracts of the script
// itself.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

// jsdom-env specs get a non-file import.meta.url, so anchor to the vitest
// cwd (always the project root) instead.
const INDEX_HTML = readFileSync(resolve(process.cwd(), "index.html"), "utf-8");

/** Extract the source between two `// tokens:<name>:start|end` markers. */
function extractMarked(name: string): string {
  const re = new RegExp(`//\\s*tokens:${name}:start([\\s\\S]*?)//\\s*tokens:${name}:end`);
  const match = re.exec(INDEX_HTML);
  if (!match) {
    throw new Error(`marker tokens:${name}:start/end not found in index.html`);
  }
  return match[1] ?? "";
}

/** Evaluate a marked `var NAME = { ... };` block into its object value. */
function evalMarkedMap(name: string): unknown {
  const src = extractMarked(name);
  const stripped = src
    .replace(new RegExp(`^\\s*var\\s+${name}\\s*=`), "")
    .replace(/;\s*$/, "")
    .trim();
  // Test-only evaluation of a repo-authored literal (not user input).
  return new Function(`return (${stripped});`)();
}

describe("index.html inline script sync checks", () => {
  /** Run the inline hint against a stored mirror (and an optional system
   * color scheme) and return the root it painted. */
  function paint(stored: Record<string, unknown>, systemDark?: boolean) {
    const script = INDEX_HTML.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    const root = { dataset: {} as Record<string, string>, style: { setProperty() {} } };
    runInNewContext(script!, {
      document: { documentElement: root },
      localStorage: { getItem: () => JSON.stringify({ ...NON_DEFAULT, ...stored }) },
      ...(systemDark === undefined
        ? {}
        : { window: { matchMedia: () => ({ matches: systemDark }) } }),
    });
    return root;
  }

  // Issue #169 — the hint resolves theme family × appearance exactly as
  // applyTheme does (issue #170 adds Paper Dark and High Contrast).
  it.each([
    ["reading-room", "light", "light"],
    ["reading-room", "dark", "dark"],
    ["paper", "light", "sepia"],
    ["paper", "dark", "paper-dark"],
    ["marxism", "light", "marxism-light"],
    ["marxism", "dark", "marxism-dark"],
    ["high-contrast", "light", "high-contrast-light"],
    ["high-contrast", "dark", "high-contrast-dark"],
  ])(
    "restores saved %s × %s (the %s palette) before React executes",
    (theme, appearance, palette) => {
      const root = paint({ theme, appearance });
      expect(root.dataset.theme).toBe(palette);
      expect(root.dataset.appearance).toBe(appearance);
    },
  );

  it.each([
    [true, "marxism-dark", "dark"],
    [false, "marxism-light", "light"],
  ])(
    "Match system follows prefers-color-scheme (dark=%s) on first paint",
    (dark, palette, appearance) => {
      const root = paint({ theme: "marxism", appearance: "system" }, dark);
      expect(root.dataset.theme).toBe(palette);
      expect(root.dataset.appearance).toBe(appearance);
    },
  );

  it("Match system without matchMedia paints Light (as SettingsContext resolves it)", () => {
    expect(paint({ theme: "reading-room", appearance: "system" }).dataset.theme).toBe("light");
  });

  it("leaves Custom to applyTheme's inline writes (no CSS block to name)", () => {
    expect(paint({ theme: "custom", appearance: "dark" }).dataset.theme).toBeUndefined();
  });

  // A mirror written before issue #169 (the first load after upgrading).
  it.each([
    ["sepia", "sepia"],
    ["light", "light"],
    ["dark", "dark"],
    ["marxism-light", "marxism-light"],
    ["marxism-dark", "marxism-dark"],
    ["trans-light", "light"],
    ["bi-dark", "dark"],
  ])("a pre-#169 mirror on %s paints %s", (theme, palette) => {
    const stored = { theme } as Record<string, unknown>;
    const root = paint({ ...stored, appearance: undefined });
    expect(root.dataset.theme).toBe(palette);
  });

  it("inline THEME_PALETTES copy equals themeResolution.ts", async () => {
    const { THEME_PALETTES } = await import("../../../src/settings/themeResolution");
    expect(evalMarkedMap("THEME_PALETTES")).toEqual(THEME_PALETTES);
  });

  it("appears before the /src/main.tsx module script", () => {
    // The first plain <script> tag in the document is the inline hint.
    const inlineIdx = INDEX_HTML.indexOf("<script>");
    const moduleIdx = INDEX_HTML.indexOf('<script type="module" src="/src/main.tsx">');
    expect(inlineIdx).toBeGreaterThan(-1);
    expect(moduleIdx).toBeGreaterThan(-1);
    expect(inlineIdx).toBeLessThan(moduleIdx);
  });

  it("contains no markup-string or HTML-injection APIs (T-13-03)", () => {
    expect(INDEX_HTML).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });

  it("reads the SETTINGS_MIRROR_KEY key", () => {
    expect(INDEX_HTML).toContain(`localStorage.getItem("${SETTINGS_MIRROR_KEY}")`);
  });

  it("inline FONT_STACKS copy equals tokens.ts FONT_STACKS for every key", async () => {
    const { FONT_STACKS } = await import("../../../src/settings/tokens");
    const inline = evalMarkedMap("FONT_STACKS") as Record<string, string>;
    const keys = Object.keys(FONT_STACKS) as Array<keyof typeof FONT_STACKS>;
    expect(Object.keys(inline).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(inline[key]).toEqual(FONT_STACKS[key]);
    }
  });

  it("inline SPACING_PRESETS copy equals tokens.ts SPACING_PRESETS for every key", async () => {
    const { SPACING_PRESETS } = await import("../../../src/settings/tokens");
    const inline = evalMarkedMap("SPACING_PRESETS") as Record<
      string,
      { lineHeight: number; letterSpacing: string; wordSpacing: string }
    >;
    const keys = Object.keys(SPACING_PRESETS) as Array<keyof typeof SPACING_PRESETS>;
    expect(Object.keys(inline).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(inline[key]).toEqual(SPACING_PRESETS[key]);
    }
  });

  // Issue #168 — the ribbon's height is page budget, so the hint paints it.
  it("inline PROGRESS_RIBBON_THICKNESS_PX copy equals tokens.ts", async () => {
    const { PROGRESS_RIBBON_THICKNESS_PX } = await import("../../../src/settings/tokens");
    expect(evalMarkedMap("PROGRESS_RIBBON_THICKNESS_PX")).toEqual(PROGRESS_RIBBON_THICKNESS_PX);
  });

  it("inline PROGRESS_RIBBON_THICKNESS_RANGE copy equals tokens.ts (issue #196)", async () => {
    const { PROGRESS_RIBBON_THICKNESS_RANGE } = await import("../../../src/settings/tokens");
    expect(evalMarkedMap("PROGRESS_RIBBON_THICKNESS_RANGE")).toEqual(
      PROGRESS_RIBBON_THICKNESS_RANGE,
    );
  });

  // Each row: the stored patch → [--ribbon-height, --ribbon-top,
  // --ribbon-bottom, the hidden flag, the placement flag].
  it.each([
    [{ progressRibbonThickness: "bold" }, ["6px", "6px", "0px", undefined, undefined]],
    [
      { progressRibbonThickness: "bold", progressRibbonVisible: false },
      ["0px", "0px", "0px", "hidden", undefined],
    ],
    [{ progressRibbonThickness: "giant" }, [undefined, undefined, undefined, undefined, undefined]],
    // Issue #196 — the slider's px wins over the legacy step; Bottom moves
    // the space to the bottom edge; absent thickness at Bottom is 4px.
    [
      { progressRibbonThickness: "bold", progressRibbonThicknessPx: 20 },
      ["20px", "20px", "0px", undefined, undefined],
    ],
    [
      { progressRibbonThicknessPx: 32, progressRibbonPlacement: "bottom" },
      ["32px", "0px", "32px", undefined, "bottom"],
    ],
    [{ progressRibbonPlacement: "bottom" }, ["4px", "0px", "4px", undefined, "bottom"]],
  ] as const)("paints the ribbon's space before React executes (%j)", (patch, expected) => {
    const script = INDEX_HTML.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    const props: Record<string, string> = {};
    const root = {
      dataset: {} as Record<string, string>,
      style: {
        setProperty(name: string, value: string) {
          props[name] = value;
        },
      },
    };
    runInNewContext(script!, {
      document: { documentElement: root },
      localStorage: { getItem: () => JSON.stringify({ ...NON_DEFAULT, ...patch }) },
    });
    const [height, top, bottom, flag, placement] = expected;
    expect(props["--ribbon-height"]).toBe(height);
    expect(props["--ribbon-top"]).toBe(top);
    expect(props["--ribbon-bottom"]).toBe(bottom);
    expect(root.dataset.progressRibbon).toBe(flag);
    expect(root.dataset.progressRibbonPlacement).toBe(placement);
  });
});
