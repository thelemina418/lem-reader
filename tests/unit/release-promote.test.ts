// tests/unit/release-promote.test.ts — the release gate behind
// scripts/release-promote.mjs (lem-reader #44, ADR 0013): a published
// Release promotes the exact Next deployment built from the tagged commit,
// or fails loudly and promotes nothing.
import { describe, expect, it } from "vitest";
import { checkRelease, selectDeployment } from "../../scripts/lib/release-promote.mjs";

const release = (over: Partial<Parameters<typeof checkRelease>[0]> = {}) => ({
  tag: "v2.1.0",
  packageVersion: "2.1.0",
  draft: false,
  prerelease: false,
  ...over,
});

describe("checkRelease", () => {
  it("promotes a published release whose tag is v + package.json version", () => {
    expect(checkRelease(release())).toEqual({ action: "promote" });
  });

  it("skips a draft", () => {
    expect(checkRelease(release({ draft: true }))).toMatchObject({ action: "skip" });
  });

  it("skips a pre-release", () => {
    expect(checkRelease(release({ prerelease: true }))).toMatchObject({ action: "skip" });
  });

  it.each(["2.1.0", "v2.1", "v2.1.0-rc.1", "v02.1.0x", "release-2.1.0"])(
    "fails on the malformed tag %s",
    (tag) => {
      expect(() => checkRelease(release({ tag }))).toThrow(/not a vX\.Y\.Z tag/);
    },
  );

  it("fails when the tag is not v + package.json version", () => {
    expect(() => checkRelease(release({ tag: "v2.1.1" }))).toThrow(
      'tag v2.1.1 does not match package.json version "2.1.0" at the tagged commit',
    );
  });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";
const dep = (over: Record<string, unknown> = {}) => ({
  uid: "dpl_a",
  url: "lem-reader-a.vercel.app",
  readyState: "READY",
  target: "production",
  meta: { gitSha: SHA },
  ...over,
});

describe("selectDeployment", () => {
  it("returns the one ready Next deployment recorded for the SHA", () => {
    const other = dep({ uid: "dpl_b", meta: { gitSha: "f".repeat(40) } });
    const building = dep({ uid: "dpl_c", readyState: "BUILDING" });
    expect(selectDeployment([other, dep(), building], SHA)).toMatchObject({ uid: "dpl_a" });
  });

  it("fails when Next never built the SHA", () => {
    const other = dep({ meta: { gitSha: "f".repeat(40) } });
    expect(() => selectDeployment([other, dep({ readyState: "ERROR" })], SHA)).toThrow(
      `no ready Next deployment has gitSha ${SHA}; Next never built this commit, so nothing is promoted`,
    );
  });

  it("fails when more than one Next deployment claims the SHA", () => {
    const twin = dep({ uid: "dpl_b", url: "lem-reader-b.vercel.app" });
    expect(() => selectDeployment([dep(), twin], SHA)).toThrow(
      /2 ready Next deployments have gitSha .*: lem-reader-a\.vercel\.app, lem-reader-b\.vercel\.app/,
    );
  });
});
