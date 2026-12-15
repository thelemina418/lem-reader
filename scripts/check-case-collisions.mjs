#!/usr/bin/env node
// Refuses tracked paths that collide on a case-insensitive filesystem.
//
// The CI reference runner and hosted runners are Macs (APFS, case-insensitive):
// `pagePreflight.ts` beside `PagePreflight.tsx` resolves the extensionless
// import "./pagePreflight" to whichever file the filesystem finds first, so
// the app breaks there while Linux checkouts pass (#127, #209). Two kinds of
// collision are refused:
//   - two tracked paths equal ignoring case;
//   - two script modules in one folder whose extensionless import specifiers
//     are equal ignoring case (foo.ts vs Foo.tsx).
import { execFileSync } from "node:child_process";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const MODULE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const seen = new Map();
const problems = [];

function claim(key, file, kind) {
  const other = seen.get(key);
  if (other !== undefined && other !== file) {
    problems.push(`${kind}: ${other} <-> ${file}`);
  } else {
    seen.set(key, file);
  }
}

for (const file of files) {
  claim(`path:${file.toLowerCase()}`, file, "same path ignoring case");
  if (MODULE_EXT.test(file)) {
    claim(
      `module:${file.replace(MODULE_EXT, "").toLowerCase()}`,
      file,
      "same import specifier ignoring case",
    );
  }
}

if (problems.length > 0) {
  console.error("check-case-collisions: paths that collide on a case-insensitive filesystem:");
  for (const p of problems) console.error(`  ${p}`);
  console.error("Rename one of each pair (e.g. a pure module to fooModel.ts).");
  process.exit(1);
}
console.log(`check-case-collisions: ${files.length} tracked paths, no case collisions.`);
