// tests/unit/portability/import-refusal-copy.test.ts
// The import refusal copy is load-bearing reader-facing text (the 09-06 e2e
// asserts the older lines); issue #235 adds the over-cap kept-file line,
// pinned here byte for byte.
import { describe, expect, it } from "vitest";
import { importRefusalCopy } from "../../../src/portability/importRefusalCopy";

describe("importRefusalCopy", () => {
  it("reports a kept PDF over the cap as too large for this version, not as corruption", () => {
    const copy = importRefusalCopy({ kind: "kept-file-too-large", byteLength: 140 * 1024 * 1024 });
    expect(copy).toBe(
      "This bundle holds a 140 MB PDF, larger than this version of Keepbook accepts (100 MB). Reload Keepbook to update it, then try again. Nothing was imported.",
    );
    expect(copy).not.toMatch(/corrupt/i);
  });

  it("keeps the corrupted line for real integrity failures", () => {
    expect(importRefusalCopy({ kind: "corrupted", failedBlocks: ["keptFiles"] })).toBe(
      "This bundle may be corrupted — 1 record types failed integrity checking. Nothing was imported.",
    );
  });
});
