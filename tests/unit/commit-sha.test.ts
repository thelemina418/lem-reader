// Issue #45 — the built-in short commit SHA: the deploy workflow's build
// variable, then `git rev-parse --short HEAD`, then "dev"; always 7 chars
// when a SHA is found, and resolving NEVER throws (it must not fail a build).
import { describe, expect, it } from "vitest";
import { resolveCommitSha } from "../../scripts/lib/commit-sha.mjs";

const FULL = "da62507c1e9b4f2a8d3e6c5b7a9f0e1d2c3b4a59";
const noGit = () => {
  throw new Error("not a git repository");
};

describe("resolveCommitSha", () => {
  it("prefers the LEM_COMMIT_SHA build variable, truncated to 7", () => {
    expect(resolveCommitSha({ env: { LEM_COMMIT_SHA: FULL }, gitShortHead: () => "1234567" })).toBe(
      "da62507",
    );
  });

  it("falls back to git when the variable is unset or blank", () => {
    expect(resolveCommitSha({ env: {}, gitShortHead: () => "abcdef0123\n" })).toBe("abcdef0");
    expect(resolveCommitSha({ env: { LEM_COMMIT_SHA: "  " }, gitShortHead: () => "abcdef0" })).toBe(
      "abcdef0",
    );
  });

  it("falls back to dev when git fails", () => {
    expect(resolveCommitSha({ env: {}, gitShortHead: noGit })).toBe("dev");
  });

  it("skips a value that is not a commit SHA", () => {
    expect(resolveCommitSha({ env: { LEM_COMMIT_SHA: "main" }, gitShortHead: noGit })).toBe("dev");
    expect(resolveCommitSha({ env: {}, gitShortHead: () => "" })).toBe("dev");
  });
});
