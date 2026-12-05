// tests/unit/vercel-headers.test.ts — the host-keyed response headers in
// vercel.json (lem-reader #44, ADR 0013). One build serves every channel, so
// the headers that tell crawlers which address is which are keyed on the
// request host, never baked into the build. No host redirects anywhere: the
// library lives in per-origin IndexedDB.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

interface HeaderRule {
  source: string;
  has?: Array<{ type: string; key?: string; value?: string }>;
  headers: Array<{ key: string; value: string }>;
}

const config = JSON.parse(readFileSync(path.resolve(__dirname, "../../vercel.json"), "utf8")) as {
  headers?: HeaderRule[];
  redirects?: unknown[];
};

/** The BotID proxy path (issue #157, ADR 0023) carries its own path-keyed
 * header rule; every other header rule is host-keyed. */
const BOTID_PROXY = "/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3";
const hostRules = (config.headers ?? []).filter((rule) => !rule.source.startsWith(BOTID_PROXY));

/** Headers Vercel would attach to a request for `host` + `pathname`. Covers
 * exactly the rule shapes the config is allowed to use: a catch-all source
 * and an exact `host` condition (anything else fails the shape test). */
function headersFor(host: string, pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of hostRules) {
    if (rule.source !== "/(.*)" || !pathname.startsWith("/")) continue;
    if (!(rule.has ?? []).every((c) => c.type === "host" && c.value === host)) continue;
    for (const h of rule.headers) out[h.key.toLowerCase()] = h.value;
  }
  return out;
}

describe("vercel.json host-keyed headers", () => {
  it("uses only catch-all rules with a single exact host condition", () => {
    for (const rule of hostRules) {
      expect(rule.source).toBe("/(.*)");
      expect(rule.has).toHaveLength(1);
      expect(rule.has?.[0]).toMatchObject({ type: "host" });
      expect(rule.has?.[0]?.value).toMatch(/^[a-z0-9.-]+$/);
    }
  });

  it.each(["/", "/library", "/api/ingest", "/assets/index.js"])(
    "keeps Next out of search indexes (%s)",
    (pathname) => {
      expect(headersFor("next.reader.thelemina.dev", pathname)).toEqual({
        "x-robots-tag": "noindex",
      });
    },
  );

  it("points the legacy domain at the primary address as canonical", () => {
    expect(headersFor("lem-reader.vercel.app", "/")).toEqual({
      link: '<https://reader.thelemina.dev/>; rel="canonical"',
    });
  });

  it("sends neither header on Production's primary address", () => {
    expect(headersFor("reader.thelemina.dev", "/")).toEqual({});
  });

  it("redirects no host", () => {
    expect(config.redirects ?? []).toEqual([]);
  });
});
