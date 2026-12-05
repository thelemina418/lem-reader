// tests/unit/vercel-botid-rewrites.test.ts — issue #157, ADR 0023. Vercel
// BotID's client fetches its challenge script and posts its signals to a
// fixed path on the app's own origin; for a non-Next app, vercel.json must
// proxy that path to Vercel or every protected add is refused. The path is
// read from the installed client so a `botid` bump that moves it fails here.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");

const config = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")) as {
  rewrites?: Array<{ source: string; destination: string }>;
  headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
};

const clientBundle = readFileSync(
  path.join(root, "node_modules/botid/dist/client/core/index.mjs"),
  "utf8",
);
const proxyPrefix = /"(\/[0-9a-f-]{36}\/[0-9a-f-]{36})"/.exec(clientBundle)?.[1];

describe("vercel.json BotID proxy rewrites", () => {
  it("finds the proxy path in the installed BotID client", () => {
    expect(proxyPrefix).toBeDefined();
    expect(clientBundle).toContain(`${proxyPrefix}/a-4-a/c.js`);
  });

  it("proxies the challenge script, listed before the catch-all", () => {
    const rewrites = config.rewrites ?? [];
    expect(rewrites[0]).toEqual({
      source: `${proxyPrefix}/a-4-a/c.js`,
      destination: "https://api.vercel.com/bot-protection/v1/challenge",
    });
    expect(rewrites[1]).toEqual({
      source: `${proxyPrefix}/:path*`,
      destination: "https://api.vercel.com/bot-protection/v1/proxy/:path*",
    });
  });

  it("rewrites nothing outside the BotID proxy path", () => {
    for (const rule of config.rewrites ?? []) {
      expect(rule.source.startsWith(`${proxyPrefix}/`)).toBe(true);
    }
  });

  it("keeps the proxied responses out of other sites' frames", () => {
    const rule = (config.headers ?? []).find((h) => h.source === `${proxyPrefix}/:path*`);
    expect(rule?.headers).toEqual([{ key: "X-Frame-Options", value: "SAMEORIGIN" }]);
  });
});
