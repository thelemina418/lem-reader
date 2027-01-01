// tests/unit/reader/readerShortcuts.test.ts
// Issue #323 — the Keyboard shortcuts table: what each surface shows, the
// platform's key names, and a drift check against the keys the reader's
// buttons announce (aria-keyshortcuts): a button that names a key the
// dialog leaves out fails here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CORRECTION_SHORTCUTS } from "../../../src/reader/correctionShortcuts";
import {
  keyForPlatform,
  readerShortcutGroups,
  SHORTCUTS_KEY,
  type ShortcutContext,
} from "../../../src/reader/readerShortcuts";

const titles = (context: ShortcutContext) => readerShortcutGroups(context).map((g) => g.title);
const allKeys = (context: ShortcutContext) =>
  readerShortcutGroups(context).flatMap((g) =>
    g.shortcuts.flatMap((s) => [...s.keys, ...(s.then ?? [])]),
  );

describe("readerShortcutGroups", () => {
  it("shows the page keys only in paged reading", () => {
    expect(titles({ surface: "reading", paged: true })[0]).toBe("Turning pages");
    expect(titles({ surface: "reading", paged: false })).not.toContain("Turning pages");
  });

  it("lists the reading groups in a calm fixed order", () => {
    expect(titles({ surface: "reading", paged: true })).toEqual([
      "Turning pages",
      "Reading",
      "Highlighting",
      "Block stepping",
      "Highlights and notes",
      "An open highlight",
      "Adjusting a highlight",
    ]);
  });

  it("shows the Correction view's own list while the view is up, plus ?", () => {
    const [group, ...rest] = readerShortcutGroups({ surface: "correction", paged: true });
    expect(rest).toEqual([]);
    expect(group!.shortcuts.slice(0, CORRECTION_SHORTCUTS.length)).toEqual(CORRECTION_SHORTCUTS);
    expect(group!.shortcuts.at(-1)!.keys).toEqual([SHORTCUTS_KEY]);
  });

  it("shows only Printed pages' keys while that view is up", () => {
    expect(titles({ surface: "printed-pages", paged: false })).toEqual(["Printed pages"]);
  });

  it("offers ? on every surface", () => {
    for (const surface of ["reading", "correction", "printed-pages"] as const) {
      expect(allKeys({ surface, paged: true })).toContain("?");
    }
  });

  it("never lists one label twice in a group (labels are React keys)", () => {
    for (const surface of ["reading", "correction", "printed-pages"] as const) {
      for (const group of readerShortcutGroups({ surface, paged: true })) {
        const labels = group.shortcuts.map((s) => s.label);
        expect(new Set(labels).size, group.title).toBe(labels.length);
      }
    }
  });
});

describe("keyForPlatform", () => {
  it("names Ctrl chords as Cmd on a Mac only", () => {
    expect(keyForPlatform("Ctrl+Shift+Z", true)).toBe("⌘Shift+Z");
    expect(keyForPlatform("Ctrl+Z", false)).toBe("Ctrl+Z");
    expect(keyForPlatform("C", true)).toBe("C");
  });
});

describe("drift: every key a reader button announces is in the dialog", () => {
  const root = join(__dirname, "../../../src");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : path.endsWith(".tsx") ? [path] : [];
    });
  const sources = [...files(join(root, "reader")), join(root, "routes/ArticleView.tsx")];
  // Literal values only; computed ones ({...}) come from the same tables.
  const announced = new Set(
    sources.flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/aria-keyshortcuts="([^"]+)"/g)].flatMap((m) =>
        m[1]!.split(" "),
      ),
    ),
  );
  const shown = new Set(
    (["reading", "correction", "printed-pages"] as const).flatMap((surface) =>
      allKeys({ surface, paged: true }),
    ),
  );
  const asShown = (key: string) => (key === "Escape" ? "Esc" : /^[1-9]$/.test(key) ? "1–9" : key);

  it("finds the announced keys", () => {
    expect(announced.size).toBeGreaterThan(5);
  });

  it.each([...announced])("%s", (key) => {
    expect(shown).toContain(asShown(key));
  });
});
