// Issue #154 — `package.json` `homepage` names the Production domain, the same
// URL the Legacy domain points search engines at through its canonical `Link`
// header in `vercel.json`. Keeps the package metadata from drifting back to
// the legacy `lem-reader.vercel.app` address.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const readJson = (file: string) => JSON.parse(readFileSync(resolve(root, file), "utf8"));

type HeaderRule = { headers: { key: string; value: string }[] };

describe("package.json homepage", () => {
  it("is the Production domain", () => {
    expect(readJson("package.json").homepage).toBe("https://reader.thelemina.dev/");
  });

  it("matches the canonical URL vercel.json declares", () => {
    const rules: HeaderRule[] = readJson("vercel.json").headers;
    const canonical = rules
      .flatMap((rule) => rule.headers)
      .find((header) => header.key === "Link" && header.value.includes('rel="canonical"'));
    const url = canonical?.value.match(/^<([^>]+)>/)?.[1];

    expect(url).toBeDefined();
    expect(readJson("package.json").homepage).toBe(url);
  });
});
