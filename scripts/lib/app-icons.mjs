// Issue #158 — the installed-app icons and the social-card image, drawn from
// the one brand mark (public/brand/lem.svg). DESIGN.md: "no second artwork is
// ever drawn for small sizes", so every image here is that drawing placed on
// the favicon's warm-paper tile. Pure data + string building; the file I/O
// and rasterising live in scripts/generate-app-icons.mjs.

/** The favicon's tile and ink (public/favicon.svg). */
export const PAPER = "#fbf8f3";
export const INK = "#1f1b16";

/** lem.svg's viewBox: the mark is 100 × 85 units. */
const MARK_VIEWBOX = "0 2.2 100 85";
const MARK_ASPECT = 85 / 100;

/**
 * Every raster written to public/icons. `markWidth` is the mark's width as a
 * fraction of the image width; the mark is always centred.
 *
 * - any: the favicon tile exactly (64-unit tile, rx 10, mark inset 3), with
 *   transparent rounded corners.
 * - maskable: full-bleed paper; the mark sits inside the centred safe-zone
 *   circle (radius 40% of the size) so any platform mask keeps it whole.
 * - apple: full-bleed paper; iOS rounds the corners itself and shows
 *   transparency as black.
 * - social: the Open Graph / Twitter card image (1200 × 630).
 */
export const APP_ICONS = [
  { file: "icon-192.png", purpose: "any", size: 192, markWidth: 58 / 64, tile: "rounded" },
  { file: "icon-512.png", purpose: "any", size: 512, markWidth: 58 / 64, tile: "rounded" },
  { file: "icon-maskable-192.png", purpose: "maskable", size: 192, markWidth: 0.56, tile: "full" },
  { file: "icon-maskable-512.png", purpose: "maskable", size: 512, markWidth: 0.56, tile: "full" },
  { file: "apple-touch-icon.png", purpose: "apple", size: 180, markWidth: 0.72, tile: "full" },
  {
    file: "og-image.png",
    purpose: "social",
    size: 1200,
    width: 1200,
    height: 630,
    markWidth: 0.34,
    tile: "full",
  },
];

/** The mark's box in image pixels: centred, at lem.svg's aspect ratio. */
export function markBox(icon) {
  const width = icon.width ?? icon.size;
  const height = icon.height ?? icon.size;
  const w = width * icon.markWidth;
  const h = w * MARK_ASPECT;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

/** lem.svg's drawing (its defs and paths) without the root element or comments. */
function markContent(brandSvg) {
  const open = brandSvg.indexOf(">", brandSvg.indexOf("<svg")) + 1;
  const close = brandSvg.lastIndexOf("</svg>");
  if (open <= 0 || close < open) throw new Error("brand SVG has no <svg> root");
  return brandSvg
    .slice(open, close)
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
}

/** The SVG source for one icon, ready to rasterise at its own pixel size. */
export function iconSvg(icon, brandSvg) {
  const width = icon.width ?? icon.size;
  const height = icon.height ?? icon.size;
  const box = markBox(icon);
  const tile =
    icon.tile === "rounded"
      ? `<rect width="${width}" height="${height}" rx="${(10 / 64) * width}" fill="${PAPER}" />`
      : `<rect width="${width}" height="${height}" fill="${PAPER}" />`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    tile,
    `<svg x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" viewBox="${MARK_VIEWBOX}">`,
    `<g fill="${INK}">${markContent(brandSvg)}</g>`,
    `</svg>`,
    `</svg>`,
    "",
  ].join("\n");
}
