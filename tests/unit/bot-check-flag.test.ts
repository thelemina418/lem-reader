// Issue #157 — whether a build turns on the BotID bot check. The client
// bundle (which attaches the check's headers) and the /api/ingest bundle
// (which demands them) read this ONE decision at build time, so a deploy can
// never ship one half without the other.
import { describe, expect, it } from "vitest";
import { resolveBotCheck } from "../../scripts/lib/bot-check.mjs";

describe("resolveBotCheck", () => {
  it("is off unless a person switches it on (local, dev, e2e, container and unconfigured deploys)", () => {
    expect(resolveBotCheck({ env: {} })).toBe(false);
    expect(resolveBotCheck({ env: { VERCEL: "1" } })).toBe(false);
    expect(resolveBotCheck({ env: { KEEPBOOK_BOT_CHECK: "" } })).toBe(false);
    expect(resolveBotCheck({ env: { KEEPBOOK_BOT_CHECK: "0" } })).toBe(false);
  });

  it("is on when the build sets KEEPBOOK_BOT_CHECK=1", () => {
    expect(resolveBotCheck({ env: { KEEPBOOK_BOT_CHECK: "1" } })).toBe(true);
    expect(resolveBotCheck({ env: { KEEPBOOK_BOT_CHECK: " 1\n" } })).toBe(true);
  });
});
