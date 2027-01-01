// tests/unit/settings/spokenMarkers.test.ts
// Issue #197 — the read-aloud markers' looks (CONTEXT.md "Spoken word",
// "Spoken sentence"), resolved by src/settings/spokenMarkers.ts:
//   1. absence reads as the shipped look (spoken word = theme fill + 2px
//      accent underline; spoken sentence hidden, a theme fill);
//   2. the contrast walk: a highlight-color or custom FILL keeps ink at the
//      palette's text target (≥ 4.5:1; 7:1 under High Contrast) in every
//      built-in theme and appearance; an UNDERLINE clears the non-text
//      target against the surface;
//   3. the spoken word never loses its underline — "fill" thins it;
//   4. the theme's spoken-sentence band (a color-mix in app.css) keeps ink
//      at 4.5:1 in every preset palette.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HIGHLIGHT_COLOR_NAMES } from "../../../src/content/schema";
import type { ReaderSettings } from "../../../src/content/schema";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { AA_TEXT_RATIO, contrastRatio } from "../../../src/settings/customTheme";
import { STATIC_THEME_HIGHLIGHT_BASES } from "../../../src/settings/highlightTint";
import type { HighlightTintBases } from "../../../src/settings/highlightTint";
import {
  resolveSpokenMarkerOn,
  resolveSpokenMarkers,
  spokenMarkerCssVars,
} from "../../../src/settings/spokenMarkers";
import type { SpokenMarkerChoice } from "../../../src/settings/spokenMarkers";
import { paletteContrast } from "../../../src/settings/themeResolution";
import type { StaticPaletteId } from "../../../src/settings/themeResolution";
import { presetPaletteBlocks } from "./presetPalette";

const settings = (patch: Partial<ReaderSettings> = {}): ReaderSettings => ({
  ...DEFAULT_SETTINGS,
  ...patch,
});

/** Every built-in palette as a ground, with its own contrast targets. */
const GROUNDS = (Object.keys(STATIC_THEME_HIGHLIGHT_BASES) as StaticPaletteId[]).map(
  (palette) =>
    [
      palette,
      { ...STATIC_THEME_HIGHLIGHT_BASES[palette], targets: paletteContrast(palette) },
    ] as const,
);

const CUSTOM_PICKS = ["#2a8c82", "#ffff00", "#000000", "#ffffff", "#7a1f5c", "#3366ff"];

describe("absence reads as the shipped look", () => {
  it("resolves the theme's own colors, word fill + underline, sentence hidden", () => {
    const resolved = resolveSpokenMarkers(settings(), "light");
    expect(resolved.word).toEqual({
      style: "fill-underline",
      fill: undefined,
      underline: undefined,
    });
    expect(resolved.sentence).toEqual({ style: "fill", fill: undefined, underline: undefined });
    expect(resolved.sentenceVisible).toBe(false);
  });

  it("writes today's mark.spoken-word look: --spoken-highlight under a 2px accent underline", () => {
    const vars = spokenMarkerCssVars(resolveSpokenMarkers(settings(), "light"));
    expect(vars["--spoken-word-bg"]).toBe("var(--spoken-highlight)");
    expect(vars["--spoken-word-underline"]).toBe("var(--accent)");
    expect(vars["--spoken-word-underline-width"]).toBe("2px");
    expect(vars["--spoken-sentence-bg"]).toBe("var(--spoken-sentence-highlight)");
    expect(vars["--spoken-sentence-decoration"]).toBe("none");
  });
});

describe("the spoken word always keeps an underline (WCAG 1.4.1)", () => {
  it("Fill is a fill plus a thin underline; Underline drops the fill only", () => {
    const fill = spokenMarkerCssVars(
      resolveSpokenMarkers(settings({ spokenWordStyle: "fill" }), "light"),
    );
    expect(fill["--spoken-word-underline-width"]).toBe("1px");
    expect(fill["--spoken-word-bg"]).toBe("var(--spoken-highlight)");
    const underline = spokenMarkerCssVars(
      resolveSpokenMarkers(settings({ spokenWordStyle: "underline" }), "light"),
    );
    expect(underline["--spoken-word-bg"]).toBe("transparent");
    expect(underline["--spoken-word-underline-width"]).toBe("2px");
  });

  it("an underline-only word inside the sentence shows the sentence's band beneath", () => {
    const vars = spokenMarkerCssVars(
      resolveSpokenMarkers(
        settings({ spokenWordStyle: "underline", spokenSentenceStyle: "fill" }),
        "light",
      ),
    );
    expect(vars["--spoken-word-in-sentence-bg"]).toBe("var(--spoken-sentence-highlight)");
  });

  it("an underline-only sentence draws an underline and no band", () => {
    const vars = spokenMarkerCssVars(
      resolveSpokenMarkers(settings({ spokenSentenceStyle: "underline" }), "light"),
    );
    expect(vars["--spoken-sentence-bg"]).toBe("transparent");
    expect(vars["--spoken-sentence-decoration"]).toBe("underline");
  });
});

describe("the fill walk keeps ink readable in every built-in theme (incl. High Contrast)", () => {
  const choices: SpokenMarkerChoice[] = [
    ...HIGHLIGHT_COLOR_NAMES.map((color): SpokenMarkerChoice => ({
      style: "fill",
      color,
      customColor: undefined,
    })),
    ...CUSTOM_PICKS.map((hex): SpokenMarkerChoice => ({
      style: "fill",
      color: "custom",
      customColor: hex,
    })),
  ];

  for (const [palette, ground] of GROUNDS) {
    const textTarget = Math.max(AA_TEXT_RATIO, ground.targets.text);
    it.each(choices.map((c) => [c.customColor ?? c.color, c] as const))(
      `${palette}: ink on the %s fill ≥ ${textTarget}:1; its underline clears ${ground.targets.nonText}:1`,
      (_label, choice) => {
        const resolved = resolveSpokenMarkerOn(choice, ground as HighlightTintBases);
        expect(resolved.fill).toBeDefined();
        expect(contrastRatio(resolved.fill!, ground.ink)).toBeGreaterThanOrEqual(textTarget);
        expect(contrastRatio(resolved.underline!, ground.surface)).toBeGreaterThanOrEqual(
          ground.targets.nonText,
        );
      },
    );
  }

  it("High Contrast walks to its stricter 7:1 text target", () => {
    const ground = GROUNDS.find(([p]) => p === "high-contrast-light")![1];
    const resolved = resolveSpokenMarkerOn(
      { style: "fill", color: "yellow", customColor: undefined },
      ground,
    );
    expect(contrastRatio(resolved.fill!, ground.ink)).toBeGreaterThanOrEqual(7);
  });

  it("keeps the reader's pick across theme and appearance (only the paint is walked)", () => {
    const s = settings({ spokenWordColor: "custom", spokenWordCustomColor: "#2a8c82" });
    const light = resolveSpokenMarkers(s, "light");
    const dark = resolveSpokenMarkers(s, "dark");
    expect(light.word.fill).not.toBe(dark.word.fill);
    expect(s.spokenWordCustomColor).toBe("#2a8c82");
  });
});

describe("the theme's spoken-sentence band (app.css color-mix) keeps ink ≥ 4.5:1", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app.css"), "utf-8");
  const blocks = presetPaletteBlocks(css);
  const rootRange = blocks.daylight!;
  const token = (range: readonly [number, number], prop: string): string | undefined =>
    new RegExp(`${prop}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css.slice(range[0], range[1]))?.[1];
  /** color-mix(in srgb, a 50%, b): the gamma-encoded channel midpoint. */
  const mixHalf = (a: string, b: string): string => {
    const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    return `#${[0, 1, 2]
      .map((i) =>
        Math.round((ch(a, i) + ch(b, i)) / 2)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  };

  it("declares the band once, as the 50% mix of --spoken-highlight and --surface", () => {
    expect(css).toContain(
      "--spoken-sentence-highlight: color-mix(in srgb, var(--spoken-highlight) 50%, var(--surface));",
    );
  });

  for (const [theme, range] of Object.entries(blocks)) {
    it(`${theme}: ink on the sentence band ≥ 4.5:1`, () => {
      const pick = (prop: string) => token(range, prop) ?? token(rootRange, prop)!;
      const band = mixHalf(pick("--spoken-highlight"), pick("--surface"));
      expect(contrastRatio(band, pick("--ink"))).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
    });
  }
});
