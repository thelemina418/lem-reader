// @vitest-environment node
// Issue #158 — Keepbook is installable. The web app manifest is a shipped
// file (public/manifest.webmanifest); these tests read it the way a browser
// does and pin what an install shows the reader.
import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { imageSize } from "image-size";

const root = new URL("../../../", import.meta.url);
const publicFile = (path: string) => new URL(`public${path}`, root);

type ManifestIcon = { src: string; sizes: string; type: string; purpose?: string };
type Manifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: ManifestIcon[];
};

const manifest = JSON.parse(
  readFileSync(publicFile("/manifest.webmanifest"), "utf-8"),
) as Manifest;

/** The literal value of a custom property in app.css's :root block. */
function rootToken(name: string): string {
  const css = readFileSync(new URL("src/app.css", root), "utf-8");
  const rootBlock = css.slice(css.indexOf(":root {"));
  const match = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(rootBlock);
  if (!match) throw new Error(`token ${name} not found`);
  return match[1]!;
}

describe("web app manifest", () => {
  it("names the app Keepbook and never the stored lem names (ADR 0020)", () => {
    expect(manifest.name).toBe("Keepbook");
    expect(manifest.short_name).toBe("Keepbook");
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(JSON.stringify(manifest)).not.toMatch(/lem/i);
  });

  it("launches the library at the root in its own window", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("takes its colours from the design tokens", () => {
    // The title bar matches the header band; the splash matches the page.
    expect(manifest.theme_color).toBe(rootToken("--board"));
    expect(manifest.background_color).toBe(rootToken("--surface"));
  });

  it("offers 192 and 512 px PNG icons for both any and maskable purposes", () => {
    for (const purpose of ["any", "maskable"]) {
      const sizes = manifest.icons
        .filter((icon) => (icon.purpose ?? "any") === purpose)
        .map((icon) => icon.sizes);
      expect(sizes, purpose).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    }
  });

  it("points every icon at a PNG file of the declared size", () => {
    for (const icon of manifest.icons) {
      expect(icon.type).toBe("image/png");
      const file = publicFile(icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      const { width, height, type } = imageSize(readFileSync(file));
      expect(type).toBe("png");
      expect(`${width}x${height}`, icon.src).toBe(icon.sizes);
    }
  });
});
