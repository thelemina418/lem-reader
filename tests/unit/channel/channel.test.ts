// Issue #45 — the Channel rule: Next ONLY on the exact Next hostname
// (case- and port-insensitive); every other host is Production.
import { describe, expect, it } from "vitest";
import { channelForHostname, isLegacyDomain, versionLine } from "../../../src/channel/channel";

describe("channelForHostname", () => {
  it.each(["next.reader.thelemina.dev", "NEXT.reader.thelemina.dev:443"])("%s is Next", (host) => {
    expect(channelForHostname(host)).toBe("next");
  });

  it.each([
    "reader.thelemina.dev",
    "lem-reader.vercel.app",
    "lem-reader-abc123.vercel.app",
    "foo.next.reader.thelemina.dev",
    "localhost",
    "127.0.0.1",
  ])("%s is Production", (host) => {
    expect(channelForHostname(host)).toBe("production");
  });
});

describe("versionLine", () => {
  it("names the channel, version and commit on Next", () => {
    expect(versionLine("next", "2.1.0", "da62507")).toBe("Keepbook Next · 2.1.0 · da62507");
  });

  it("is the product name and version on Production", () => {
    expect(versionLine("production", "2.1.0", "da62507")).toBe("Keepbook 2.1.0");
  });
});

// Issue #46 — the Legacy-domain rule: ONLY the exact Legacy hostname, with
// the Channel rule's host normalization (case- and port-insensitive).
describe("isLegacyDomain", () => {
  it.each(["lem-reader.vercel.app", "LEM-READER.vercel.app:443"])("%s is Legacy", (host) => {
    expect(isLegacyDomain(host)).toBe(true);
  });

  it.each([
    "reader.thelemina.dev",
    "next.reader.thelemina.dev",
    "lem-reader-abc123.vercel.app",
    "localhost",
    "127.0.0.1",
  ])("%s is not Legacy", (host) => {
    expect(isLegacyDomain(host)).toBe(false);
  });
});
