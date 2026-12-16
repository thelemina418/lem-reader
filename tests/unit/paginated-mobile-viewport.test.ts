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
    // bar's share joins it in --top-chrome-h, and main's top inset (a small
    // breath + the 44px orientation row) is spent in the same budget.
    const flat = css.replace(/\s+/g, " ");
    expect(flat).toContain(
      "--paginated-budget: calc( 100vh - var(--top-chrome-h) - var(--ribbon-height) - var(--space-sm) - var(--touch) - var(--space-2xl) );",
    );
    expect(flat).toContain(
      "--paginated-budget: calc( 100dvh - var(--top-chrome-h) - var(--ribbon-height) - var(--space-sm) - var(--touch) - var(--space-2xl) );",
    );
    expect(flat).toContain(
      "padding-block: calc(var(--space-sm) + var(--ribbon-top) + var(--touch)) calc(var(--space-2xl) + var(--ribbon-bottom));",
    );
    expect(flat).toContain("--header-h: 48px;");
    expect(flat).toContain("--reader-bar-size: 48px;");
    expect(flat).toContain("--top-chrome-h: calc(var(--header-h) + var(--reader-bar-h));");
    expect(flat).toContain(":root:has(.reader-bar) { --reader-bar-h: var(--reader-bar-size); }");
    expect(flat).toContain(":root[data-full-page] { --header-h: 0px; --reader-bar-h: 0px; }");
    expect(css).toContain("height: var(--paginated-budget);");
  });
});
