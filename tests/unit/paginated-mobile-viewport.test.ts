import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const cssPath = resolve(process.cwd(), "src/app.css");
const css = readFileSync(cssPath, "utf8");

describe("paginated mobile viewport geometry", () => {
  it("uses the dynamic viewport for both the page frame and matching header cap", () => {
    // The budget is declared ONCE with the dvh re-point feature-gated
    // (@supports — a custom-property value is never parse-invalid, so the
    // old source-order fallback trick would break var() consumers on legacy
    // engines), and the header cap spends the SAME property — the two
    // formulas cannot drift. Issue #168: the progress ribbon's height
    // (--ribbon-height, 0 when hidden) is part of the budget. Issue #195:
    // the header's share is --header-h (48px, 0px in Full-page reading).
    const flat = css.replace(/\s+/g, " ");
    expect(flat).toContain(
      "--paginated-budget: calc(100vh - var(--header-h) - var(--ribbon-height) - 2 * var(--space-2xl));",
    );
    expect(flat).toContain(
      "--paginated-budget: calc( 100dvh - var(--header-h) - var(--ribbon-height) - 2 * var(--space-2xl) );",
    );
    expect(flat).toContain("--header-h: 48px;");
    expect(flat).toContain(":root[data-full-page] { --header-h: 0px; }");
    expect(css).toContain("height: var(--paginated-budget);");
    expect(css).toContain("max-height: calc(var(--paginated-budget) * 0.25);");
  });
});
