#!/usr/bin/env node
// Issue #158 — regenerate the installed-app icons and the social-card image
// in public/icons from the brand mark (public/brand/lem.svg).
//
//   npm run icons
//
// Rasterising uses `rsvg-convert` (librsvg: `pacman -S librsvg`,
// `brew install librsvg`, `apt install librsvg2-bin`). The PNGs are committed,
// so only a change to the mark or to scripts/lib/app-icons.mjs needs a re-run;
// builds and CI never call this script.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { APP_ICONS, iconSvg } from "./lib/app-icons.mjs";

const brand = readFileSync(new URL("../public/brand/lem.svg", import.meta.url), "utf-8");
const outDir = new URL("../public/icons/", import.meta.url);
mkdirSync(outDir, { recursive: true });

for (const icon of APP_ICONS) {
  const out = new URL(icon.file, outDir).pathname;
  const result = spawnSync("rsvg-convert", ["--format=png", `--output=${out}`], {
    input: iconSvg(icon, brand),
  });
  if (result.error) {
    console.error(
      "rsvg-convert not found. Install librsvg (see the header of this script) and re-run.",
    );
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`rsvg-convert failed for ${icon.file}:\n${result.stderr}`);
    process.exit(1);
  }
  console.log(`wrote public/icons/${icon.file}`);
}
