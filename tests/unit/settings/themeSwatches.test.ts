// tests/unit/settings/themeSwatches.test.ts
// The theme-menu swatch drift guard (the PRESET_SEEDS pattern): the preset
// swatches in src/settings/themeSwatches.ts must BYTE-MATCH the
// [data-theme] blocks in src/app.css for the four palette tokens
// (--surface, --accent, --board, --brass). A palette edit that forgets the
// swatch map fails here, so the SettingsPanel chips can never quietly
// disagree with the themes they name. The custom slots are NOT pinned —
// they resolve live from the stored record (no CSS to drift against).

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PRESET_SWATCHES,
  customThemeSwatch,
  themeSwatch,
} from "../../../src/settings/themeSwatches";
import { presetPaletteBlocks } from "./presetPalette";

/** Pull a `--token: <value>;` declaration out of a CSS block substring. */
function cssToken(css: string, from: number, to: number, prop: string): string {
  const block = css.slice(from, to);
  const m = new RegExp(`--${prop}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(block);
  if (!m?.[1]) throw new Error(`--${prop} not found in block`);
  return m[1];
}

describe("PRESET_SWATCHES byte-match src/app.css (drift guard)", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app.css"), "utf-8");

  // Every settings palette's own [data-theme] block (the :root block is
  // the pre-hydration default, not a settings palette).
  const blocks = Object.fromEntries(
    Object.entries(presetPaletteBlocks(css)).filter(([theme]) => theme !== "daylight"),
  );

  it("covers exactly the static palettes", () => {
    expect(Object.keys(blocks).sort()).toEqual(Object.keys(PRESET_SWATCHES).sort());
  });

  for (const [theme, [from, to]] of Object.entries(blocks)) {
    it(`swatch "${theme}" matches its app.css block for all 4 palette tokens`, () => {
      const swatch = PRESET_SWATCHES[theme as keyof typeof PRESET_SWATCHES];
      const expected = {
        surface: cssToken(css, from, to, "surface"),
        accent: cssToken(css, from, to, "accent"),
        board: cssToken(css, from, to, "board"),
        metal: cssToken(css, from, to, "brass"),
      };
      expect(swatch).toEqual(expected);
    });
  }
});

// The custom slots resolve LIVE from the stored record: an edited token
// shows in the swatch the moment it is stored (the chip paints the reader's
// room, not the seed). Pins the resolver wiring, not the derivation itself
// (that contract is customTheme.test.ts's).
describe("customThemeSwatch — a custom theme resolves from its stored version (#171)", () => {
  const version = {
    baseTheme: "light" as const,
    tokens: {
      surface: "#123456",
      surfaceRaised: "#234567",
      ink: "#f0f0f0",
      accent: "#345678",
      hairline: "#456789",
    },
  };
  const theme = {
    id: "ct-mine",
    name: "Mine",
    duplicatedFrom: "reading-room" as const,
    light: version,
    dark: { baseTheme: "dark" as const, tokens: { ...version.tokens, surface: "#0a0b0c" } },
  };

  it("the Light chip paints the STORED surface and accent tokens, not the seed", () => {
    const swatch = customThemeSwatch(theme, "light");
    expect(swatch.surface).toBe("#123456");
    expect(swatch.accent).toBe("#345678");
  });

  it("the Dark chip paints the Dark version", () => {
    expect(customThemeSwatch(theme, "dark").surface).toBe("#0a0b0c");
  });
});

// Issue #169 — a theme family's chip shows the version the appearance
// paints (issue #170 adds Paper Dark and High Contrast).
describe("themeSwatch — theme family × appearance", () => {
  it.each([
    ["reading-room", "light", "light"],
    ["reading-room", "dark", "dark"],
    ["paper", "light", "sepia"],
    ["paper", "dark", "paper-dark"],
    ["marxism", "light", "marxism-light"],
    ["marxism", "dark", "marxism-dark"],
    ["high-contrast", "light", "high-contrast-light"],
    ["high-contrast", "dark", "high-contrast-dark"],
  ] as const)("%s × %s shows the %s palette", (theme, appearance, palette) => {
    expect(themeSwatch(theme, appearance)).toEqual(PRESET_SWATCHES[palette]);
  });
});
