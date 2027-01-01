// tests/unit/about-pages.test.ts
// Issue #161 — the about pages (privacy policy, terms of use, support) are
// closed-literal hash routes. Unknown about-ish segments keep the existing
// unknown-route → library fallback.
import { describe, expect, it } from "vitest";
import { parseHash } from "../../src/App";

describe("parseHash — about pages (#161)", () => {
  it("maps #/privacy, #/terms and #/support to their about page", () => {
    window.location.hash = "#/privacy";
    expect(parseHash()).toEqual({ name: "about", page: "privacy" });
    window.location.hash = "#/terms";
    expect(parseHash()).toEqual({ name: "about", page: "terms" });
    window.location.hash = "#/support";
    expect(parseHash()).toEqual({ name: "about", page: "support" });
  });

  it("does not treat near-misses as about pages", () => {
    for (const hash of ["#/privacy/", "#/terms?x=1", "#/Support", "#/about"]) {
      window.location.hash = hash;
      expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
    }
  });
});
