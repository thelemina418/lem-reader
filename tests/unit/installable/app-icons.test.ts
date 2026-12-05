// @vitest-environment node
// Issue #158 — the installed-app icons are drawn from the one brand mark
// (public/brand/lem.svg, DESIGN.md "The brand mark") by
// scripts/generate-app-icons.mjs. The layouts are pure data, pinned here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_ICONS, iconSvg, markBox } from "../../../scripts/lib/app-icons.mjs";

const brandSvg = readFileSync(new URL("../../../public/brand/lem.svg", import.meta.url), "utf-8");

describe("app icon layouts", () => {
  it("keeps every maskable mark inside the 80% safe-zone circle", () => {
    // W3C manifest spec: a maskable icon's safe zone is the centred circle
    // whose radius is 40% of the icon size. Every corner of the mark's box
    // must sit inside it, so any platform mask leaves the whole mark visible.
    const maskable = APP_ICONS.filter((icon) => icon.purpose === "maskable");
    expect(maskable.map((icon) => icon.size).sort()).toEqual([192, 512]);
    for (const icon of maskable) {
      const box = markBox(icon);
      const c = icon.size / 2;
      const corners = [
        [box.x, box.y],
        [box.x + box.width, box.y],
        [box.x, box.y + box.height],
        [box.x + box.width, box.y + box.height],
      ];
      for (const [x, y] of corners) {
        expect(Math.hypot(x! - c, y! - c), icon.file).toBeLessThanOrEqual(0.4 * icon.size);
      }
    }
  });

  it("paints maskable, Apple and social images edge to edge with no transparent corners", () => {
    for (const icon of APP_ICONS.filter((i) => i.purpose !== "any")) {
      const svg = iconSvg(icon, brandSvg);
      expect(svg, icon.file).toMatch(
        new RegExp(
          `<rect width="${icon.width ?? icon.size}" height="${icon.height ?? icon.size}" fill=`,
        ),
      );
    }
  });

  it("draws the brand mark itself, not a second artwork", () => {
    const svg = iconSvg(APP_ICONS[0]!, brandSvg);
    // The book outline and the hexagram cut-out from lem.svg, unchanged.
    expect(svg).toContain("M3 10.4C20 1.6 40 4.8 50 20.8");
    expect(svg).toContain("M50 21.2L71.65 58.7L28.35 33.7");
    expect(svg).toContain('viewBox="0 2.2 100 85"');
  });

  it("matches the favicon tile for the any-purpose icons", () => {
    // public/favicon.svg: a 64-unit tile, rx 10, the mark inset by 3.
    const any = APP_ICONS.find((icon) => icon.purpose === "any" && icon.size === 512)!;
    const svg = iconSvg(any, brandSvg);
    expect(svg).toContain(`rx="${(10 / 64) * 512}"`);
    expect(markBox(any).width).toBeCloseTo((58 / 64) * 512);
  });
});
