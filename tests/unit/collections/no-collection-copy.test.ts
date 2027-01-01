// tests/unit/collections/no-collection-copy.test.ts
// Issue #246 — readers see "list", never "collection" (GLOSSARY "List":
// collection survives only in stored names). A cheap source scan: every
// .tsx under src, comments stripped, must carry no JSX text and no
// reader-facing attribute (aria-label, title, placeholder, aria-*
// descriptions) that says "collection". Class names, ids, imports, types,
// and store names are not reader copy and are not scanned. String copy
// built in .ts modules (announcements, import summaries) is pinned by its
// own surface tests.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

function stripComments(source: string): string {
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

describe("reader-visible copy says list, not collection (issue #246)", () => {
  const root = join(__dirname, "../../../src");
  it.each(tsxFiles(root).map((path) => [path.slice(root.length + 1), path]))(
    "%s",
    (_name, path) => {
      const source = stripComments(readFileSync(path, "utf8"));
      const jsxText = source.match(/>[^<>{}();=]*\bcollections?\b[^<>{}();=]*</gi) ?? [];
      const attributes =
        source.match(/\b(?:aria-label|title|placeholder|alt)=["{`][^"}`]*\bcollections?\b/gi) ?? [];
      expect([...jsxText, ...attributes]).toEqual([]);
    },
  );
});
