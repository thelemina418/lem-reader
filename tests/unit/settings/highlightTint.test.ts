// tests/unit/settings/highlightTint.test.ts
// Issue #196 — the custom highlight color's readable rendering.
//
// Three layers of pure-math proof (the highlight-color-contrast.test.ts
// discipline, extended to reader-chosen colors):
//   1. THE PIN — STATIC_THEME_HIGHLIGHT_BASES mirrors app.css's eight static
//      [data-theme] blocks byte-for-byte (surface + ink). A CSS token change
//      that forgets this map fails here; a map change that forgets the CSS
//      cannot pass, because the pin reads the file.
//   2. THE GUARANTEE — readableHighlightTint keeps ink-on-tint ≥ AA (4.5:1)
//      for every swept chosen color × every theme base family: the eight
//      static bases, the derived custom-slot bases (preset seeds, saturated,
//      and the degenerate broken ink/surface pair), and the defence-in-depth
//      fallback. Issue #170: under High Contrast the same walk holds 7:1.
//   3. THE CONTRACT — the tint is deterministic, preserves the chosen hue
//      (recognizability), preserves readable source colors exactly while
//      the named fills keep their calm 0.10, and highlightBases
//      resolves custom slots through the SAME derivation
//      applyTheme writes inline (preview = live document by construction).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AA_TEXT_RATIO,
  PRESET_SEEDS,
  contrastRatio,
  readableHighlightTint,
  resolveCustomTheme,
} from "../../../src/settings/customTheme";
import { HIGH_CONTRAST, STANDARD_CONTRAST } from "../../../src/settings/themeResolution";
import {
  customHighlightTint,
  highlightBases,
  STATIC_THEME_HIGHLIGHT_BASES,
} from "../../../src/settings/highlightTint";
import { presetPaletteBlocks } from "./presetPalette";
import type { CustomThemeVersion, ReaderSettings } from "../../../src/content/schema";

/** Test-side OKLCH probe (the Björn Ottosson reference matrices customTheme
 * implements) — the hue-preservation assertions read the tint's polar
 * coordinates without the module exporting its internal color space. */
/** Issue #171 — settings showing ONE named custom theme whose both
 * versions are `version`. */
function oneCustomTheme(
  version: CustomThemeVersion,
): Pick<ReaderSettings, "theme" | "customThemes" | "customThemeId"> {
  return {
    theme: "custom",
    customThemes: [
      {
        id: "ct-test",
        name: "Test",
        duplicatedFrom: "reading-room",
        light: version,
        dark: version,
      },
    ],
    customThemeId: "ct-test",
  };
}

function hexToOkLchOk(hex: string): { l: number; c: number; h: number } {
  const n = Number.parseInt(hex.slice(1), 16);
  const srgbToLinear = (c: number) =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const r = srgbToLinear(((n >> 16) & 0xff) / 255);
  const g = srgbToLinear(((n >> 8) & 0xff) / 255);
  const b = srgbToLinear((n & 0xff) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bChroma = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(a, bChroma),
    h: (Math.atan2(bChroma, a) * 180) / Math.PI,
  };
}

/** Reader-chosen sweep: gamut extremes, near-grays, the editor's seed, a
 * mid saturated hue, and a color equal to a theme surface (the invisible-fill
 * edge — the lightness band must still lift it out). */
const CHOSEN_SWEEP = [
  "#ff0000",
  "#00ff7f",
  "#123456",
  "#e9c46a",
  "#808080",
  "#7a1f5c",
  "#000000",
  "#ffffff",
  "#f0e8d5",
];

describe("STATIC_THEME_HIGHLIGHT_BASES pins app.css (issue #196)", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app.css"), "utf-8");
  const blocks = presetPaletteBlocks(css);

  it("mirrors every static theme's --surface and --ink byte-for-byte", () => {
    for (const [theme, [from, to]] of Object.entries(blocks)) {
      // The :root "daylight" block is the pre-hydration default palette, not
      // a settings literal (every reader theme is set by applyTheme) — the
      // pin covers exactly the settings-owned palettes.
      if (theme === "daylight") continue;
      const block = css.slice(from, to);
      const surface = /--surface:\s*(#[0-9a-fA-F]{6})\s*;/.exec(block)?.[1];
      const ink = /--ink:\s*(#[0-9a-fA-F]{6})\s*;/.exec(block)?.[1];
      expect(surface, `${theme} --surface extracted`).toBeDefined();
      expect(ink, `${theme} --ink extracted`).toBeDefined();
      const mapped =
        STATIC_THEME_HIGHLIGHT_BASES[theme as keyof typeof STATIC_THEME_HIGHLIGHT_BASES];
      if (!mapped) throw new Error(`no bases mapped for ${theme}`);
      expect(mapped.surface).toBe(surface);
      expect(mapped.ink).toBe(ink);
    }
  });

  it("covers exactly the eight static palettes (the custom slots are derived, never literal)", () => {
    expect(Object.keys(STATIC_THEME_HIGHLIGHT_BASES).sort()).toEqual(
      [
        "dark",
        "high-contrast-dark",
        "high-contrast-light",
        "light",
        "marxism-dark",
        "marxism-light",
        "paper-dark",
        "sepia",
      ].sort(),
    );
  });

  // Issue #169 — every theme × appearance resolves to bases the reader
  // actually sees, with the palette's contrast targets (issue #170).
  it.each([
    ["reading-room", "light", "light", STANDARD_CONTRAST],
    ["reading-room", "dark", "dark", STANDARD_CONTRAST],
    ["paper", "light", "sepia", STANDARD_CONTRAST],
    ["paper", "dark", "paper-dark", STANDARD_CONTRAST],
    ["marxism", "light", "marxism-light", STANDARD_CONTRAST],
    ["marxism", "dark", "marxism-dark", STANDARD_CONTRAST],
    ["high-contrast", "light", "high-contrast-light", HIGH_CONTRAST],
    ["high-contrast", "dark", "high-contrast-dark", HIGH_CONTRAST],
  ] as const)("%s × %s reads the %s palette's bases", (theme, appearance, palette, targets) => {
    expect(highlightBases({ theme }, appearance)).toEqual({
      ...STATIC_THEME_HIGHLIGHT_BASES[palette],
      targets,
    });
  });
});

describe("readableHighlightTint keeps ink-on-tint ≥ AA in every theme family (issue #196)", () => {
  const baseFamilies: { label: string; bases: { surface: string; ink: string } }[] = [
    ...Object.entries(STATIC_THEME_HIGHLIGHT_BASES).map(([label, bases]) => ({
      label: `static ${label}`,
      bases,
    })),
    // The derived custom slots — the SAME resolveCustomTheme applyTheme
    // writes inline, across the seed families the named-fill audit uses.
    ...Object.entries(PRESET_SEEDS).map(([label, tokens]) => ({
      label: `custom-slot ${label} seed`,
      bases: highlightBases(
        {
          ...oneCustomTheme({ baseTheme: label as keyof typeof PRESET_SEEDS, tokens }),
        },
        "light",
      ),
    })),
    {
      label: "custom-slot saturated seed",
      bases: highlightBases(
        {
          ...oneCustomTheme({
            baseTheme: "dark",
            tokens: {
              surface: "#7a1f5c",
              surfaceRaised: "#8a2f6c",
              ink: "#ffffff",
              accent: "#ff0000",
              hairline: "#b06a9a",
            },
          }),
        },
        "dark",
      ),
    },
    {
      label: "custom-slot degenerate broken ink/surface pair",
      bases: highlightBases(
        {
          ...oneCustomTheme({
            baseTheme: "light",
            tokens: {
              surface: "#555555",
              surfaceRaised: "#666666",
              ink: "#444444",
              accent: "#556677",
              hairline: "#888888",
            },
          }),
        },
        "light",
      ),
    },
  ];

  for (const { label, bases } of baseFamilies) {
    it.each(CHOSEN_SWEEP)(`${label}: ink on the derived tint of %s ≥ 4.5:1`, (chosen) => {
      const tint = customHighlightTint(chosen, bases);
      expect(tint).toBeDefined();
      expect(contrastRatio(bases.ink, tint as string)).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
    });
  }
});

describe("High Contrast walks custom tints to ink-on-fill ≥ 7:1 (issue #170)", () => {
  for (const appearance of ["light", "dark"] as const) {
    const bases = highlightBases({ theme: "high-contrast" }, appearance);

    it.each(CHOSEN_SWEEP)(`high-contrast ${appearance}: ink on the tint of %s ≥ 7:1`, (chosen) => {
      const tint = customHighlightTint(chosen, bases) as string;
      expect(contrastRatio(bases.ink, tint)).toBeGreaterThanOrEqual(HIGH_CONTRAST.text);
    });
  }

  it("a pick readable at AA but not at 7:1 is kept on a standard ground and walked under High Contrast", () => {
    // Same ink, two targets: the walk is parameterized, not duplicated.
    const ink = STATIC_THEME_HIGHLIGHT_BASES["high-contrast-light"].ink;
    const surface = STATIC_THEME_HIGHLIGHT_BASES["high-contrast-light"].surface;
    const pick = "#e07a5f"; // terracotta: ~6:1 against near-black ink
    expect(contrastRatio(pick, ink)).toBeGreaterThanOrEqual(AA_TEXT_RATIO);
    expect(contrastRatio(pick, ink)).toBeLessThan(HIGH_CONTRAST.text);
    expect(readableHighlightTint(pick, surface, ink)).toBe(pick);
    const strict = readableHighlightTint(pick, surface, ink, HIGH_CONTRAST.text);
    expect(strict).not.toBe(pick);
    expect(contrastRatio(strict, ink)).toBeGreaterThanOrEqual(HIGH_CONTRAST.text);
    // The hue survives the stricter walk (the reader's identity color).
    const dh = Math.abs(((hexToOkLchOk(pick).h - hexToOkLchOk(strict).h + 540) % 360) - 180);
    expect(dh).toBeLessThanOrEqual(10);
  });

  it("the stricter walk keeps a pick that already clears 7:1 exactly", () => {
    const { ink, surface } = STATIC_THEME_HIGHLIGHT_BASES["high-contrast-light"];
    expect(readableHighlightTint("#FFF3B0", surface, ink, HIGH_CONTRAST.text)).toBe("#fff3b0");
  });
});

describe("custom color fidelity and unchanged named chroma (ADR 0008 amended 2026-11-11)", () => {
  // The OKLCH→sRGB round trip shaves ≤ ~0.001 chroma (gamut mapping at the
  // banded lightness) — every cap assertion carries that slack.
  const ROUND_TRIP_SLACK = 0.001;
  // Custom colors have no aesthetic cap; only named fills retain one.
  /** The named fills' cap (resolveCustomTheme) — unchanged by issue #221. */
  const NAMED_CAP = 0.1;

  const capFamilies: { label: string; bases: { surface: string; ink: string } }[] = [
    ...["light", "dark", "sepia"].map((label) => ({
      label: `static ${label}`,
      bases: STATIC_THEME_HIGHLIGHT_BASES[label as "light"],
    })),
    ...Object.entries(PRESET_SEEDS).map(([label, tokens]) => ({
      label: `custom-slot ${label} seed`,
      bases: highlightBases(
        {
          ...oneCustomTheme({ baseTheme: label as keyof typeof PRESET_SEEDS, tokens }),
        },
        "light",
      ),
    })),
  ];

  for (const { label, bases } of capFamilies) {
    it.each(CHOSEN_SWEEP)(
      `${label}: preserves readable source %s exactly, otherwise adjusts it`,
      (chosen) => {
        const tint = customHighlightTint(chosen, bases) as string;
        // Issue #171 — a version duplicated from High Contrast keeps its
        // stricter text target, so "readable" means that target there.
        const target = (bases as { targets?: { text: number } }).targets?.text ?? AA_TEXT_RATIO;
        if (contrastRatio(chosen, bases.ink) >= target) {
          expect(tint).toBe(chosen.toLowerCase());
        } else {
          expect(tint).not.toBe(chosen.toLowerCase());
          expect(contrastRatio(tint, bases.ink)).toBeGreaterThanOrEqual(target);
        }
      },
    );
  }

  it.each(capFamilies.map(({ label }) => label))(
    "%s: a saturated pick lifts above the named band (the cap is real, not the named 0.10)",
    (label) => {
      const { bases } = capFamilies.find((f) => f.label === label) as {
        bases: { surface: string; ink: string };
      };
      const tint = customHighlightTint("#00ff7f", bases) as string;
      expect(hexToOkLchOk(tint).c).toBeGreaterThan(NAMED_CAP);
    },
  );

  it("preserves vivid green and the reported yellow without mandatory muting", () => {
    for (const label of ["static light", "static sepia"]) {
      const { bases } = capFamilies.find((f) => f.label === label) as {
        bases: { surface: string; ink: string };
      };
      for (const source of ["#00ff7f", "#eeff00"]) {
        expect(customHighlightTint(source, bases)).toBe(source);
      }
    }
  });

  it.each(Object.keys(PRESET_SEEDS))(
    "custom-slot %s seed: the named fills keep the unchanged calm 0.10 band",
    (label) => {
      const resolved = resolveCustomTheme(PRESET_SEEDS[label as keyof typeof PRESET_SEEDS]);
      for (const name of ["yellow", "green", "blue", "pink"] as const) {
        const fill = resolved[`--highlight-${name}`];
        expect(hexToOkLchOk(fill).c).toBeLessThanOrEqual(NAMED_CAP + ROUND_TRIP_SLACK);
      }
    },
  );
});

describe("readableHighlightTint contract (issue #196)", () => {
  const bases = STATIC_THEME_HIGHLIGHT_BASES.sepia;

  it("is deterministic — same chosen hex + bases, same tint", () => {
    const a = customHighlightTint("#7a1f5c", bases);
    const b = customHighlightTint("#7a1f5c", bases);
    expect(a).toBe(b);
  });

  it.each(CHOSEN_SWEEP)(
    "preserves the chosen hue family for %s when lightness must change",
    (chosen) => {
      const tint = customHighlightTint(chosen, bases) as string;
      const chosenLch = hexToOkLchOk(chosen);
      const tintLch = hexToOkLchOk(tint);
      // Near-gray chosen colors carry no meaningful hue to preserve; every
      // chromatic choice must render in its own hue family (±10° — the OKLCH
      // hue wrap handled by angular distance).
      if (chosenLch.c < 0.02) return;
      const dh = Math.abs(((chosenLch.h - tintLch.h + 540) % 360) - 180);
      expect(dh).toBeLessThanOrEqual(10);
    },
  );

  it("derives through the custom slots with the SAME values applyTheme writes inline", () => {
    // highlightBases resolves the active slot through resolveCustomTheme —
    // the exact palette applyTheme writes onto documentElement — so the
    // editor preview and the live document cannot disagree.
    const tokens = PRESET_SEEDS.dark;
    const resolved = resolveCustomTheme(tokens);
    const bases = highlightBases(oneCustomTheme({ baseTheme: "dark", tokens }), "dark");
    expect(bases.surface).toBe(resolved["--surface"]);
    expect(bases.ink).toBe(resolved["--ink"]);
  });

  it("a custom version duplicated from High Contrast keeps its stricter targets (#171)", () => {
    const hc = oneCustomTheme({
      baseTheme: "high-contrast-light",
      tokens: PRESET_SEEDS["high-contrast-light"],
    });
    expect(highlightBases(hc, "light").targets).toEqual(HIGH_CONTRAST);
    const plain = oneCustomTheme({ baseTheme: "light", tokens: PRESET_SEEDS.light });
    expect(highlightBases(plain, "light").targets).toEqual(STANDARD_CONTRAST);
  });

  it("falls back to Reading Room's matching version when the device's custom theme is missing (defence in depth — the read seams settle it first)", () => {
    const missing = { theme: "custom" as const, customThemes: [], customThemeId: "ct-gone" };
    expect(highlightBases(missing, "light")).toEqual({
      ...STATIC_THEME_HIGHLIGHT_BASES.light,
      targets: STANDARD_CONTRAST,
    });
    expect(highlightBases(missing, "dark")).toEqual({
      ...STATIC_THEME_HIGHLIGHT_BASES.dark,
      targets: STANDARD_CONTRAST,
    });
  });

  it("customHighlightTint is undefined-safe (no custom color, or no bases — provider-less tests)", () => {
    expect(customHighlightTint(undefined, bases)).toBeUndefined();
    expect(customHighlightTint("#e9c46a", undefined)).toBeUndefined();
  });
});
