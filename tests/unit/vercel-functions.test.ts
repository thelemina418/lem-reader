// tests/unit/vercel-functions.test.ts — issue #235 (ADR 0028): the ingest
// function's memory is declared, not left to the platform default, because
// it is sized against PDF_MAX_BYTES. One instance can serve more than one
// request at once, and a 100 MB PDF peaks at a few times its size (staged
// bytes, then pdf.js's working set). Change both together, with the
// memory figures re-measured (scripts/measure-ingest-memory.ts).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PDF_MAX_BYTES } from "../../src/ingestion/types";

const config = JSON.parse(readFileSync(path.resolve(__dirname, "../../vercel.json"), "utf8")) as {
  functions?: Record<string, { memory?: number }>;
};

describe("vercel.json functions (issue #235)", () => {
  it("gives the ingest function 2048 MB, sized for the 100 MB PDF cap", () => {
    expect(PDF_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(config.functions?.["api/ingest.js"]?.memory).toBe(2048);
  });
});
