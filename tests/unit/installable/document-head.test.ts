// @vitest-environment node
// Issue #158 — index.html's head makes Keepbook installable (manifest, Apple
// touch icon, theme colour) and gives a shared link a proper card (meta
// description, Open Graph, Twitter). Parsed from the shipped file.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { imageSize } from "image-size";

const root = new URL("../../../", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf-8");
const head = new JSDOM(html).window.document.head;
const manifest = JSON.parse(
  readFileSync(new URL("public/manifest.webmanifest", root), "utf-8"),
) as { description: string; theme_color: string };

const attr = (selector: string, name: string) => head.querySelector(selector)?.getAttribute(name);
const meta = (key: string) =>
  attr(`meta[name="${key}"], meta[property="${key}"]`, "content") ?? undefined;
const publicFile = (path: string) => new URL(`public${path}`, root);

/** Social cards fetch from the production address (ADR 0013, README). */
const PRODUCTION = "https://reader.thelemina.dev/";

describe("document head", () => {
  it("links the manifest and the Apple touch icon", () => {
    expect(attr('link[rel="manifest"]', "href")).toBe("/manifest.webmanifest");
    const apple = attr('link[rel="apple-touch-icon"]', "href")!;
    expect(apple).toBe("/icons/apple-touch-icon.png");
    const { width, height } = imageSize(readFileSync(publicFile(apple)));
    expect(`${width}x${height}`).toBe("180x180");
  });

  it("sets the browser theme colour to the manifest's", () => {
    expect(meta("theme-color")).toBe(manifest.theme_color);
  });

  it("describes Keepbook the same way everywhere", () => {
    expect(meta("description")).toBe(manifest.description);
    expect(meta("og:description")).toBe(manifest.description);
    expect(meta("twitter:description")).toBe(manifest.description);
  });

  it("titles the shared card Keepbook", () => {
    expect(head.querySelector("title")?.textContent).toBe("Keepbook");
    expect(meta("og:title")).toBe("Keepbook");
    expect(meta("og:site_name")).toBe("Keepbook");
    expect(meta("twitter:title")).toBe("Keepbook");
    expect(meta("og:type")).toBe("website");
    expect(meta("og:url")).toBe(PRODUCTION);
  });

  it("gives the shared card a large 1200 × 630 image at an absolute address", () => {
    const image = meta("og:image")!;
    expect(image).toBe(`${PRODUCTION}icons/og-image.png`);
    expect(meta("twitter:image")).toBe(image);
    expect(meta("twitter:card")).toBe("summary_large_image");
    expect(meta("og:image:width")).toBe("1200");
    expect(meta("og:image:height")).toBe("630");
    expect(meta("og:image:alt")).toBeTruthy();
    const file = publicFile(new URL(image).pathname);
    expect(existsSync(file)).toBe(true);
    const { width, height } = imageSize(readFileSync(file));
    expect(`${width}x${height}`).toBe("1200x630");
  });

  it("never shows the stored lem names to readers (ADR 0020)", () => {
    const visible = [...head.querySelectorAll("meta[content], title")]
      .map((el) => el.getAttribute("content") ?? el.textContent ?? "")
      .join("\n");
    expect(visible).not.toMatch(/lem reader/i);
  });
});
