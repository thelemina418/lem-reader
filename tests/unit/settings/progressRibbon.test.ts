// tests/unit/settings/progressRibbon.test.ts
// Issue #168 — the progress ribbon's device settings (GLOSSARY "Progress
// ribbon"):
//   1. Schema: the four fields are additive optionals — a pre-#168 row parses
//      byte-unchanged (no key minted, no schemaVersion bump), the closed sets
//      reject garbage, and a Custom color without its hex is corrupt.
//   2. Resolution: absence reads as Medium / Theme default / shown; hidden
//      gives the space back (height 0).
//   3. The contrast walk: every non-theme color clears 3:1 non-text against
//      every static theme surface (and a derived custom-slot surface) — and
//      4.5:1 under High Contrast (issue #170); a pick that already passes is
//      kept exactly.
//   4. applyTheme writes --ribbon-height / --ribbon-fill / the hidden flag.
//   5. Issue #196: the 2–32px slider thickness (absence reads the legacy
//      step, else 4px) and Top / Bottom placement — additive optionals too;
//      applyTheme splits the height into --ribbon-top / --ribbon-bottom.
import { describe, expect, it } from "vitest";
import {
  HIGHLIGHT_COLOR_NAMES,
  ReaderSettingsSchema,
  type ReaderSettings,
} from "../../../src/content/schema";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { migrateReaderSettings } from "../../../src/settings/settingsMigration";
import {
  AA_NON_TEXT_RATIO,
  contrastRatio,
  seedCustomTheme,
} from "../../../src/settings/customTheme";
import { STATIC_THEME_HIGHLIGHT_BASES, highlightBases } from "../../../src/settings/highlightTint";
import {
  resolveProgressRibbon,
  ribbonFillOn,
  ribbonPreviewSurfaces,
} from "../../../src/settings/progressRibbon";
import { applyTheme } from "../../../src/settings/applyTheme";

// Issue #169 — every hand-authored theme × appearance (and the palette it
// paints), with the non-text floor the ribbon walk holds there (#170).
const STATIC_VERSIONS = [
  ["reading-room", "light", "light", AA_NON_TEXT_RATIO],
  ["reading-room", "dark", "dark", AA_NON_TEXT_RATIO],
  ["paper", "light", "sepia", AA_NON_TEXT_RATIO],
  ["paper", "dark", "paper-dark", AA_NON_TEXT_RATIO],
  ["marxism", "light", "marxism-light", AA_NON_TEXT_RATIO],
  ["marxism", "dark", "marxism-dark", AA_NON_TEXT_RATIO],
  ["high-contrast", "light", "high-contrast-light", 4.5],
  ["high-contrast", "dark", "high-contrast-dark", 4.5],
] as const;

function settings(patch: Partial<ReaderSettings>): ReaderSettings {
  return { ...DEFAULT_SETTINGS, ...patch };
}

describe("progress ribbon settings schema (additive, no version bump)", () => {
  it("a pre-#168 row parses without minting any ribbon key", () => {
    const parsed = ReaderSettingsSchema.parse(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
    for (const key of [
      "progressRibbonThickness",
      "progressRibbonColor",
      "progressRibbonCustomColor",
      "progressRibbonVisible",
      "progressRibbonThicknessPx",
      "progressRibbonPlacement",
    ]) {
      expect(Object.hasOwn(parsed, key)).toBe(false);
    }
    expect(parsed.schemaVersion).toBe(DEFAULT_SETTINGS.schemaVersion);
  });

  it("the migration seam passes ribbon fields through untouched", () => {
    const row = {
      ...DEFAULT_SETTINGS,
      progressRibbonThickness: "bold",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#AABBCC",
      progressRibbonVisible: false,
    };
    expect(migrateReaderSettings(row)).toBe(row);
    expect(ReaderSettingsSchema.parse(row)).toMatchObject({
      progressRibbonThickness: "bold",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#AABBCC",
      progressRibbonVisible: false,
    });
  });

  it.each([
    ["an unknown thickness", { progressRibbonThickness: "huge" }],
    ["an unknown color source", { progressRibbonColor: "purple" }],
    ["a non-hex custom color", { progressRibbonCustomColor: "teal" }],
    ["a non-boolean visibility", { progressRibbonVisible: "no" }],
    ["Custom without its hex", { progressRibbonColor: "custom" }],
    ["a thickness under 2px", { progressRibbonThicknessPx: 1 }],
    ["a thickness over 32px", { progressRibbonThicknessPx: 33 }],
    ["a fractional thickness", { progressRibbonThicknessPx: 4.5 }],
    ["an unknown placement", { progressRibbonPlacement: "left" }],
  ])("rejects %s", (_label, patch) => {
    expect(ReaderSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...patch }).success).toBe(false);
  });

  it("accepts every highlight color name and keeps a dormant custom hex", () => {
    for (const name of HIGHLIGHT_COLOR_NAMES) {
      const result = ReaderSettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        progressRibbonColor: name,
        progressRibbonCustomColor: "#123456",
      });
      expect(result.success).toBe(true);
    }
  });
});

describe("resolveProgressRibbon", () => {
  it("absence reads as 4px, Top, Theme default, shown", () => {
    expect(resolveProgressRibbon(DEFAULT_SETTINGS, "light")).toEqual({
      visible: true,
      thicknessPx: 4,
      placement: "top",
      heightPx: 4,
      fill: undefined,
    });
  });

  it.each([
    ["thin", 2],
    ["medium", 4],
    ["bold", 6],
  ] as const)("a stored legacy %s step reads as %ipx (issue #196)", (thickness, px) => {
    expect(
      resolveProgressRibbon(settings({ progressRibbonThickness: thickness }), "light").heightPx,
    ).toBe(px);
  });

  it.each([2, 12, 32])("the slider's %ipx is the height", (px) => {
    const r = resolveProgressRibbon(settings({ progressRibbonThicknessPx: px }), "light");
    expect(r.thicknessPx).toBe(px);
    expect(r.heightPx).toBe(px);
  });

  it("the slider's value wins over a stored legacy step", () => {
    const r = resolveProgressRibbon(
      settings({ progressRibbonThickness: "bold", progressRibbonThicknessPx: 20 }),
      "light",
    );
    expect(r.heightPx).toBe(20);
  });

  it("Bottom placement reads back; hidden keeps the chosen thickness for Show", () => {
    const r = resolveProgressRibbon(
      settings({
        progressRibbonPlacement: "bottom",
        progressRibbonThicknessPx: 24,
        progressRibbonVisible: false,
      }),
      "light",
    );
    expect(r.placement).toBe("bottom");
    expect(r.thicknessPx).toBe(24);
    expect(r.heightPx).toBe(0);
  });

  it("hidden removes the space whatever the thickness", () => {
    const r = resolveProgressRibbon(
      settings({ progressRibbonVisible: false, progressRibbonThickness: "bold" }),
      "light",
    );
    expect(r.visible).toBe(false);
    expect(r.heightPx).toBe(0);
  });
});

describe("ribbon color contrast walk (3:1 non-text)", () => {
  const PICKS: Array<Partial<ReaderSettings>> = [
    ...HIGHLIGHT_COLOR_NAMES.map((name) => ({ progressRibbonColor: name })),
    // Too light for light pages, too dark for dark pages, and mid grey.
    ...["#fff7c2", "#101010", "#808080", "#5bcefa", "#e9c46a"].map((hex) => ({
      progressRibbonColor: "custom" as const,
      progressRibbonCustomColor: hex,
    })),
  ];

  for (const [theme, appearance, palette, floor] of STATIC_VERSIONS) {
    it(`every pick clears ${floor}:1 on the ${theme} ${appearance} surface`, () => {
      for (const pick of PICKS) {
        const s = settings({ theme, ...pick });
        const fill = resolveProgressRibbon(s, appearance).fill;
        expect(fill).toMatch(/^#[0-9a-f]{6}$/);
        const ratio = contrastRatio(fill!, STATIC_THEME_HIGHLIGHT_BASES[palette].surface);
        expect(ratio, `${JSON.stringify(pick)} on ${theme} ${appearance}`).toBeGreaterThanOrEqual(
          floor,
        );
      }
    });
  }

  it("walks against a custom slot's derived surface", () => {
    const s = settings({
      theme: "custom",
      customThemes: [
        {
          id: "ct-test",
          name: "Test",
          duplicatedFrom: "reading-room",
          light: seedCustomTheme("light"),
          dark: seedCustomTheme("dark"),
        },
      ],
      customThemeId: "ct-test",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#202020",
    });
    const fill = resolveProgressRibbon(s, "dark").fill!;
    expect(contrastRatio(fill, highlightBases(s, "dark").surface)).toBeGreaterThanOrEqual(
      AA_NON_TEXT_RATIO,
    );
  });

  it("keeps a custom hex that already passes exactly (stored once, walked only when needed)", () => {
    const s = settings({
      theme: "reading-room",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#1A4D8F",
    });
    expect(resolveProgressRibbon(s, "light").fill).toBe("#1a4d8f");
  });

  it("one stored hex walks differently per appearance", () => {
    const pick = { progressRibbonColor: "custom" as const, progressRibbonCustomColor: "#1a4d8f" };
    const light = ribbonFillOn(settings(pick), STATIC_THEME_HIGHLIGHT_BASES.light)!;
    const dark = ribbonFillOn(settings(pick), STATIC_THEME_HIGHLIGHT_BASES.dark)!;
    expect(light).not.toBe(dark);
    expect(contrastRatio(light, STATIC_THEME_HIGHLIGHT_BASES.light.surface)).toBeGreaterThanOrEqual(
      3,
    );
    expect(contrastRatio(dark, STATIC_THEME_HIGHLIGHT_BASES.dark.surface)).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("the theme default paints no override", () => {
    expect(
      ribbonFillOn(settings({ progressRibbonColor: "theme" }), { surface: "#ffffff" }),
    ).toBeUndefined();
  });

  it("previews the theme's own Light and Dark versions (issue #169)", () => {
    const surfaces = (theme: ReaderSettings["theme"]) => {
      const p = ribbonPreviewSurfaces(settings({ theme }));
      return { light: p.light.surface, dark: p.dark.surface };
    };
    expect(surfaces("paper")).toEqual({
      light: STATIC_THEME_HIGHLIGHT_BASES.sepia.surface,
      dark: STATIC_THEME_HIGHLIGHT_BASES["paper-dark"].surface,
    });
    expect(surfaces("marxism")).toEqual({
      light: STATIC_THEME_HIGHLIGHT_BASES["marxism-light"].surface,
      dark: STATIC_THEME_HIGHLIGHT_BASES["marxism-dark"].surface,
    });
    expect(surfaces("high-contrast")).toEqual({
      light: STATIC_THEME_HIGHLIGHT_BASES["high-contrast-light"].surface,
      dark: STATIC_THEME_HIGHLIGHT_BASES["high-contrast-dark"].surface,
    });
  });

  it("High Contrast previews carry the stricter target (issue #170)", () => {
    const pick = settings({
      theme: "high-contrast",
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#808080",
    });
    const { light, dark } = ribbonPreviewSurfaces(pick);
    expect(light.targets?.nonText).toBe(4.5);
    for (const ground of [light, dark]) {
      expect(contrastRatio(ribbonFillOn(pick, ground)!, ground.surface)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("the same pick walks further under High Contrast than on a standard ground", () => {
    // One light ground, two targets: a mid pick that clears 3:1 can still
    // fall short of 4.5:1, and the stricter walk carries it on.
    const pick = settings({
      progressRibbonColor: "custom",
      progressRibbonCustomColor: "#8a8a8a",
    });
    const standard = ribbonFillOn(pick, { surface: "#fcfbf8" })!;
    const strict = ribbonFillOn(pick, {
      surface: "#fcfbf8",
      targets: { text: 7, nonText: 4.5 },
    })!;
    expect(contrastRatio(standard, "#fcfbf8")).toBeLessThan(4.5);
    expect(contrastRatio(strict, "#fcfbf8")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("applyTheme writes the ribbon", () => {
  it("writes height, fill, and the hidden flag; the theme fill removes the override", () => {
    const root = document.documentElement;
    applyTheme(settings({ progressRibbonThickness: "bold", progressRibbonColor: "blue" }), "light");
    expect(root.style.getPropertyValue("--ribbon-height")).toBe("6px");
    expect(root.style.getPropertyValue("--ribbon-fill")).toMatch(/^#[0-9a-f]{6}$/);
    expect(root.dataset.progressRibbon).toBe("shown");

    applyTheme(settings({ progressRibbonVisible: false }), "light");
    expect(root.style.getPropertyValue("--ribbon-height")).toBe("0px");
    expect(root.style.getPropertyValue("--ribbon-fill")).toBe("");
    expect(root.dataset.progressRibbon).toBe("hidden");

    applyTheme(DEFAULT_SETTINGS, "light");
    expect(root.style.getPropertyValue("--ribbon-height")).toBe("4px");
    expect(root.dataset.progressRibbon).toBe("shown");
  });

  it("splits the height by placement (issue #196)", () => {
    const root = document.documentElement;
    applyTheme(settings({ progressRibbonThicknessPx: 32 }), "light");
    expect(root.dataset.progressRibbonPlacement).toBe("top");
    expect(root.style.getPropertyValue("--ribbon-height")).toBe("32px");
    expect(root.style.getPropertyValue("--ribbon-top")).toBe("32px");
    expect(root.style.getPropertyValue("--ribbon-bottom")).toBe("0px");

    applyTheme(
      settings({ progressRibbonThicknessPx: 32, progressRibbonPlacement: "bottom" }),
      "light",
    );
    expect(root.dataset.progressRibbonPlacement).toBe("bottom");
    expect(root.style.getPropertyValue("--ribbon-height")).toBe("32px");
    expect(root.style.getPropertyValue("--ribbon-top")).toBe("0px");
    expect(root.style.getPropertyValue("--ribbon-bottom")).toBe("32px");

    applyTheme(
      settings({ progressRibbonPlacement: "bottom", progressRibbonVisible: false }),
      "light",
    );
    expect(root.style.getPropertyValue("--ribbon-bottom")).toBe("0px");
  });
});
