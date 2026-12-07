// tests/unit/settings/themePalettes.test.ts
// Issue #169 (ADR 0022) — every theme × appearance that remains resolves to
// a hand-authored palette (or Custom's derived one), and every hand-authored
// palette holds the policed pairs. Formerly prideThemes.test.ts (ADR 0006's
// Trans / Bi pride rooms are retired for now; their blocks are gone). The
// audit now covers every static palette: Reading Room Light / Dark ("light"
// / "dark"), Paper Light ("sepia"), and Marxism Light / Dark (ADR 0007).
//
// Hand-authored [data-theme] blocks in src/app.css (NOT custom-slot
// derivations — there is no stored token record), so their palette contract
// is pinned the same way the preset highlights are: the literals are
// EXTRACTED from app.css and audited (the customTheme.test.ts /
// highlight-color-contrast.test.ts extraction-anchor discipline — a CSS
// token change that breaks a pair fails here, and a test change that
// forgets the CSS cannot pass because the values are read from the file).
//
// Policed pairs (the #146 chrome contract at the preset literals):
//   text   ≥ 4.5:1 — ink/surface, ink/surface-raised, ink-soft/surface,
//                    accent/surface, destructive/surface, ink on EVERY
//                    highlight fill (D5-14 × #118), board-text/board,
//                    board-text/lit, board-soft/board,
//                    board-text/accent-strong
//   rules  ≥ 3:1   — focus-ring/surface, brass on BOTH paper grounds,
//                    brass-bright/board
// Plus the lit board must stay DISTINGUISHABLE from the band (the One Lit
// Board rule cannot survive a lit fill identical to its ground), and
// Marxism's banner wash rides --progress-fill (ADR 0006/0007).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AA_TEXT_RATIO, contrastRatio } from "../../../src/settings/customTheme";

import { presetPaletteBlocks } from "./presetPalette";
import { THEME_PALETTES, resolvePalette } from "../../../src/settings/themeResolution";
import { ReaderSettingsSchema } from "../../../src/content/schema";

const AA_NON_TEXT = 3;

/** Pull a `--token: <value>;` declaration out of a CSS block substring. */
function cssToken(css: string, from: number, to: number, prop: string): string {
  const block = css.slice(from, to);
  const m = new RegExp(`--${prop}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(block);
  if (!m?.[1]) throw new Error(`--${prop} not found in block`);
  return m[1];
}

const css = readFileSync(resolve(process.cwd(), "src/app.css"), "utf-8");

describe("every theme × appearance resolves to an authored palette (issue #169)", () => {
  const families = ReaderSettingsSchema.shape.theme.options;
  const staticBlocks = presetPaletteBlocks(css);

  it("the resolution table covers every theme family, both versions", () => {
    expect(Object.keys(THEME_PALETTES).sort()).toEqual([...families].sort());
  });

  for (const theme of families) {
    for (const appearance of ["light", "dark"] as const) {
      it(`${theme} × ${appearance} paints a palette that exists`, () => {
        const palette = resolvePalette(theme, appearance);
        if (palette === "custom-light" || palette === "custom-dark") {
          // Custom paints its stored records inline (customTheme.test.ts
          // pins those derivations); it has no CSS block by design.
          expect(theme).toBe("custom");
          return;
        }
        expect(Object.hasOwn(staticBlocks, palette), `${palette} block`).toBe(true);
      });
    }
  }

  it("a Dark version resolves to a dark palette and a Light version to a light one", () => {
    for (const theme of families) {
      if (theme === "custom") continue;
      for (const appearance of ["light", "dark"] as const) {
        const [from, to] = staticBlocks[resolvePalette(theme, appearance)]!;
        const surface = cssToken(css, from, to, "surface");
        const ink = cssToken(css, from, to, "ink");
        // Dark version: ink brighter than surface; Light: the reverse.
        const inkBrighter = contrastRatio(ink, "#000000") > contrastRatio(surface, "#000000");
        expect(inkBrighter, `${theme} × ${appearance}`).toBe(appearance === "dark");
      }
    }
  });

  it("the retired pride palettes are gone (ADR 0006 superseded for now by ADR 0022)", () => {
    expect(css).not.toContain('[data-theme="trans-light"]');
    expect(css).not.toContain('[data-theme="bi-dark"]');
  });
});

describe("hand-authored palettes — the policed pairs", () => {
  // The :root block re-states Reading Room Light ("light"); every settings
  // palette is audited by its own [data-theme] block.
  const blocks = Object.fromEntries(
    Object.entries(presetPaletteBlocks(css)).filter(([theme]) => theme !== "daylight"),
  );

  for (const [theme, [from, to]] of Object.entries(blocks)) {
    it(`${theme}: every text pair ≥ 4.5:1`, () => {
      const t = {
        surface: cssToken(css, from, to, "surface"),
        surfaceRaised: cssToken(css, from, to, "surface-raised"),
        ink: cssToken(css, from, to, "ink"),
        inkSoft: cssToken(css, from, to, "ink-soft"),
        accent: cssToken(css, from, to, "accent"),
        accentStrong: cssToken(css, from, to, "accent-strong"),
        destructive: cssToken(css, from, to, "destructive"),
        highlight: cssToken(css, from, to, "highlight"),
        highlightYellow: cssToken(css, from, to, "highlight-yellow"),
        highlightGreen: cssToken(css, from, to, "highlight-green"),
        highlightBlue: cssToken(css, from, to, "highlight-blue"),
        highlightPink: cssToken(css, from, to, "highlight-pink"),
        spokenHighlight: cssToken(css, from, to, "spoken-highlight"),
        board: cssToken(css, from, to, "board"),
        boardText: cssToken(css, from, to, "board-text"),
        boardSoft: cssToken(css, from, to, "board-soft"),
        lit: cssToken(css, from, to, "lit"),
      };
      const textPairs: Array<[string, string, string]> = [
        [t.ink, t.surface, "ink/surface"],
        [t.ink, t.surfaceRaised, "ink/surface-raised"],
        [t.inkSoft, t.surface, "ink-soft/surface"],
        [t.accent, t.surface, "accent/surface"],
        [t.destructive, t.surface, "destructive/surface"],
        [t.ink, t.highlight, "ink/highlight"],
        [t.ink, t.highlightYellow, "ink/highlight-yellow"],
        [t.ink, t.highlightGreen, "ink/highlight-green"],
        [t.ink, t.highlightBlue, "ink/highlight-blue"],
        [t.ink, t.highlightPink, "ink/highlight-pink"],
        [t.ink, t.spokenHighlight, "ink/spoken-highlight"],
        [t.boardText, t.board, "board-text/board"],
        [t.boardText, t.lit, "board-text/lit"],
        [t.boardSoft, t.board, "board-soft/board"],
        [t.boardText, t.accentStrong, "board-text/accent-strong"],
      ];
      for (const [fg, bg, label] of textPairs) {
        expect(contrastRatio(fg, bg), `${theme} ${label}`).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
      }
    });

    it(`${theme}: every rule pair ≥ 3:1 and the lit board stays distinguishable`, () => {
      const t = {
        surface: cssToken(css, from, to, "surface"),
        surfaceRaised: cssToken(css, from, to, "surface-raised"),
        board: cssToken(css, from, to, "board"),
        lit: cssToken(css, from, to, "lit"),
        focusRing: cssToken(css, from, to, "focus-ring"),
        brass: cssToken(css, from, to, "brass"),
        brassBright: cssToken(css, from, to, "brass-bright"),
      };
      expect(contrastRatio(t.focusRing, t.surface), "focus-ring/surface").toBeGreaterThanOrEqual(
        AA_NON_TEXT,
      );
      expect(
        Math.min(contrastRatio(t.brass, t.surface), contrastRatio(t.brass, t.surfaceRaised)),
        "brass on both paper grounds",
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
      expect(contrastRatio(t.brassBright, t.board), "brass-bright/board").toBeGreaterThanOrEqual(
        AA_NON_TEXT,
      );
      // The One Lit Board rule: the lit fill must read as a STEP from the
      // band, not as the band itself (the presets sit near 1.3:1).
      expect(contrastRatio(t.lit, t.board), "lit vs board").toBeGreaterThanOrEqual(1.2);
    });

    if (theme === "marxism-dark") {
      it("marxism-dark: the article stays brighter than both navigation grounds", () => {
        const surface = cssToken(css, from, to, "surface");
        const board = cssToken(css, from, to, "board");
        const lit = cssToken(css, from, to, "lit");
        // Contrast against black increases monotonically with luminance.
        expect(contrastRatio(surface, "#000000")).toBeGreaterThan(contrastRatio(board, "#000000"));
        expect(contrastRatio(surface, "#000000")).toBeGreaterThan(contrastRatio(lit, "#000000"));
      });
    }

    if (theme.startsWith("marxism")) {
      it(`${theme}: the wash contract — one banner material, progress and underline ride it`, () => {
        const block = css.slice(from, to);
        expect(block).toMatch(/--flag-wash:\s*linear-gradient\(/);
        expect(block).toMatch(/--progress-fill:\s*var\(--flag-wash\)/);
        // The crisp hard-stop ribbon is gone (chunky color blocks at ribbon
        // scale, aliasing under scaleX compression) — the wash is the ONLY
        // banner material (ADR 0006).
        expect(block).not.toMatch(/--flag-ribbon/);
      });
    }
  }
});
