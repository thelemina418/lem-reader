import { describe, expect, it } from "vitest";
import {
  derivationRowCount,
  limitDerivation,
  type ReviewDerivation,
  type ReviewEntry,
  type ReviewSection,
} from "../../../src/routes/review/reviewFilter";
import type { CanonicalArticle } from "../../../src/content/types";

// Rows are opaque to the limit — identity is all it reads.
const entry = (id: string) => ({ id }) as unknown as ReviewEntry;
const section = (key: string, n: number): ReviewSection => ({
  key,
  article: { id: key } as unknown as CanonicalArticle,
  entries: Array.from({ length: n }, (_, i) => entry(`${key}-${i}`)),
});

describe("limitDerivation — the Notebook's Show more batch", () => {
  const derivation: ReviewDerivation = {
    sections: [section("a", 3), section("b", 4), section("c", 2)],
    orphanEntries: [entry("o-0"), entry("o-1")],
  };

  it("returns the derivation itself when it fits", () => {
    expect(limitDerivation(derivation, 11)).toBe(derivation);
    expect(limitDerivation(derivation, 50)).toBe(derivation);
  });

  it("keeps whole sections while they fit, then cuts the section the limit falls in", () => {
    const limited = limitDerivation(derivation, 5);
    expect(derivationRowCount(limited)).toBe(5);
    expect(limited.sections.map((s) => s.key)).toEqual(["a", "b"]);
    // A section that fits whole is the same object (memoized rows reuse it).
    expect(limited.sections[0]).toBe(derivation.sections[0]);
    expect(limited.sections[1]!.entries).toEqual(derivation.sections[1]!.entries.slice(0, 2));
    expect(limited.orphanEntries).toEqual([]);
  });

  it("reaches the orphan tail last", () => {
    const limited = limitDerivation(derivation, 10);
    expect(limited.sections).toEqual(derivation.sections);
    expect(limited.orphanEntries).toEqual([derivation.orphanEntries[0]]);
  });

  it("never emits an empty section at an exact boundary", () => {
    const limited = limitDerivation(derivation, 3);
    expect(limited.sections.map((s) => s.key)).toEqual(["a"]);
  });
});
