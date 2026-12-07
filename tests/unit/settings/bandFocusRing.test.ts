// tests/unit/settings/bandFocusRing.test.ts
// Design critique P2 — keyboard focus on the enamel band. The global ring
// (--focus-ring) is the paper metal: Daylight's deep brass #8a6a24 sits at
// 2.74:1 on the Daylight band #1d3128, below WCAG 1.4.11's 3:1. DESIGN.md's
// Two Registers Rule puts the LIT metal (--brass-bright) on the boards, so
// every enamel surface re-points --focus-ring to --brass-bright. This file
// pins (a) that the scope rule exists in src/app.css and (b) that the lit
// metal holds ≥ 3:1 (High Contrast: ≥ 4.5:1) against the band — and the
// band's other ground, the lit board — for every hand-authored palette and
// both custom registers that themeResolution.ts can resolve to.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AA_NON_TEXT_RATIO,
  PRESET_SEEDS,
  contrastRatio,
  resolveCustomTheme,
} from "../../../src/settings/customTheme";
import { THEME_PALETTES, paletteContrast } from "../../../src/settings/themeResolution";
import type { PaletteId } from "../../../src/settings/themeResolution";
import { presetPaletteBlocks } from "./presetPalette";

const css = readFileSync(resolve(process.cwd(), "src/app.css"), "utf-8");

function cssToken(from: number, to: number, prop: string): string {
  const m = new RegExp(`--${prop}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css.slice(from, to));
  if (!m?.[1]) throw new Error(`--${prop} not found in block`);
  return m[1];
}

describe("focus on enamel takes the lit metal (design critique P2)", () => {
  it("the band and the skip-link sign re-point --focus-ring to --brass-bright", () => {
    const rule = /\.app-header,\s*\.skip-link\s*\{\s*--focus-ring:\s*var\(--brass-bright\);\s*\}/;
    expect(css).toMatch(rule);
  });

  it("the paper ring stays the global token (paper focus is unchanged)", () => {
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus-ring\);/);
  });

  // Every static palette a theme × appearance can resolve to (the
  // themeResolution table), audited at its own contrast targets.
  const staticPalettes = new Set<PaletteId>(
    Object.values(THEME_PALETTES).flatMap((byAppearance) => Object.values(byAppearance)),
  );
  const blocks = presetPaletteBlocks(css);

  for (const palette of staticPalettes) {
    if (palette === "custom-light" || palette === "custom-dark") continue;
    it(`${palette}: the band focus ring clears the non-text target on the band and the lit board`, () => {
      const range = blocks[palette];
      expect(range, `palette block for ${palette}`).toBeDefined();
      const [from, to] = range!;
      const ring = cssToken(from, to, "brass-bright");
      const board = cssToken(from, to, "board");
      const lit = cssToken(from, to, "lit");
      const target = paletteContrast(palette).nonText;
      expect(contrastRatio(ring, board), `${palette} ring/board`).toBeGreaterThanOrEqual(target);
      expect(contrastRatio(ring, lit), `${palette} ring/lit`).toBeGreaterThanOrEqual(target);
    });
  }

  it("the Daylight band no longer uses the paper ring (the 2.74:1 regression)", () => {
    const [from, to] = blocks.light!;
    const paperRing = cssToken(from, to, "focus-ring");
    const board = cssToken(from, to, "board");
    expect(contrastRatio(paperRing, board)).toBeLessThan(AA_NON_TEXT_RATIO);
    expect(contrastRatio(cssToken(from, to, "brass-bright"), board)).toBeGreaterThanOrEqual(
      AA_NON_TEXT_RATIO,
    );
  });

  // Custom rooms: every built-in seed duplicated into a custom slot, plus
  // stored chrome the reader picked (a too-close brass, a mid-tone board) —
  // the derived lit metal is walked clear of whatever band results.
  const customSeeds = [
    ...Object.entries(PRESET_SEEDS).map(([label, tokens]) => ({ label, tokens })),
    {
      label: "stored brass equal to the band",
      tokens: { ...PRESET_SEEDS.light, board: "#1d3128", brass: "#1d3128" },
    },
    {
      label: "mid-tone stored band",
      tokens: { ...PRESET_SEEDS.dark, board: "#5a6b62" },
    },
  ];
  it.each(customSeeds)(
    "custom room from $label: the band focus ring ≥ 3:1 on the band",
    ({ tokens }) => {
      const r = resolveCustomTheme(tokens);
      expect(contrastRatio(r["--brass-bright"], r["--board"])).toBeGreaterThanOrEqual(
        AA_NON_TEXT_RATIO,
      );
    },
  );
});
