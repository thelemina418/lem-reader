import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const cssPath = resolve(process.cwd(), "src/app.css");
const css = readFileSync(cssPath, "utf8");

describe("paginated mobile viewport geometry", () => {
  it("uses the dynamic viewport for the page frame and spends main's insets exactly", () => {
    // The budget is declared ONCE with the dvh re-point feature-gated
    // (@supports — a custom-property value is never parse-invalid, so the
    // old source-order fallback trick would break var() consumers on legacy
    // engines). Issue #168: the progress ribbon's height (--ribbon-height, 0
    // when hidden) is part of the budget. Issue #195: the header's share is
    // --header-h (48px, 0px in Full-page reading). Issue #212: the reader
    // bar's share joins it in --top-chrome-h. The page footer: main's top
    // inset is a breath under the bar (the indicator and the section name
    // moved to the footer in the bottom inset), spent in the same budget.
    const flat = css.replace(/\s+/g, " ");
    expect(flat).toContain(
      "--paginated-budget: max( 1px, calc(100vh - var(--top-chrome-h) - var(--ribbon-height) - var(--page-top) - var(--page-foot)) );",
    );
    expect(flat).toContain(
      "--paginated-budget: max( 1px, calc(100dvh - var(--top-chrome-h) - var(--ribbon-height) - var(--page-top) - var(--page-foot)) );",
    );
    expect(flat).toContain(
      "padding-block: calc(var(--page-top) + var(--ribbon-top)) calc(var(--page-foot) + var(--ribbon-bottom));",
    );
    // The insets themselves: 32px at the foot with a mouse on a wide window,
    // 48px on phones and touch screens, where 44px targets sit in it.
    expect(flat).toContain("--page-top: 8px; --page-foot: 48px;");
    expect(flat).toContain(
      "@media (min-width: 640px) and (pointer: fine) { :root { --page-foot: 32px; } }",
    );
    expect(flat).toContain("--header-h: 48px;");
    expect(flat).toContain("--reader-bar-size: 48px;");
    expect(flat).toContain("--top-chrome-h: calc(var(--header-h) + var(--reader-bar-h));");
    expect(flat).toContain(":root:has(.reader-bar) { --reader-bar-h: var(--reader-bar-size); }");
    expect(flat).toContain(":root[data-full-page] { --header-h: 0px; --reader-bar-h: 0px; }");
    expect(css).toContain("height: var(--paginated-budget);");
    // Floored at 1px (both the base budget above and the read-aloud
    // shrink): a window too short for any page still gives the engine a
    // page height, so it falls back honestly instead of never starting.
    expect(css).toContain(
      "height: max(1px, calc(var(--paginated-budget) - var(--readaloud-intrusion)));",
    );
  });
});
