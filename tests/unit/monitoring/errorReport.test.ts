// Issue #164 — an error report never carries content. The report is built
// from an allowlist of fields; everything an error drags along (message,
// stack-frame URLs, own properties, cause) is dropped unless it is on it.
import { describe, expect, it } from "vitest";
import {
  buildErrorReport,
  clientOwnFile,
  ErrorReportSchema,
  serverOwnFile,
} from "../../../src/monitoring/errorReport";

// Content that must never leave the device or the server.
const ARTICLE_URL = "https://secret.example.org/private-essay?token=abc123";
const TITLE = "My Secret Article Title";
const TEXT = "the quiet opening paragraph of the article";
const NOTE = "a private note on a highlight";
const SENTINELS = [
  ARTICLE_URL,
  "secret.example.org",
  "private-essay",
  "token=abc123",
  TITLE,
  TEXT,
  NOTE,
];

function expectNoContent(value: unknown) {
  const json = JSON.stringify(value);
  for (const sentinel of SENTINELS) expect(json).not.toContain(sentinel);
}

const APP_ORIGIN = "https://reader.thelemina.dev";

/** An error that carries content everywhere an error can. */
function contentLadenError(): Error {
  const error = new TypeError(`Failed to read "${TITLE}" from ${ARTICLE_URL}: ${TEXT}`);
  error.stack = [
    `TypeError: Failed to read "${TITLE}" from ${ARTICLE_URL}: ${TEXT}`,
    `    at renderBlock (${APP_ORIGIN}/assets/index-B4x9_kQ1.js:12:345)`,
    `    at ${ARTICLE_URL}:1:20`,
    `    at eval (https://secret.example.org/assets/private-essay.js:3:4)`,
    `    at Object.highlight [as ${NOTE}] (${APP_ORIGIN}/assets/reader-Zz9.js?${TITLE}:7:8)`,
    `    at blob:${APP_ORIGIN}/0b6d-uuid:9:10`,
  ].join("\n");
  Object.assign(error, { url: ARTICLE_URL, title: TITLE, note: NOTE });
  (error as Error & { cause?: unknown }).cause = new Error(TEXT);
  return error;
}

const build = { version: "2.2.0", commit: "bc3fb55" };

describe("buildErrorReport", () => {
  it("reports the build version, the error kind and the app's own frames, and nothing else", () => {
    const report = buildErrorReport({
      source: "client",
      trigger: "uncaught-error",
      error: contentLadenError(),
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });

    expect(report).toEqual({
      v: 1,
      source: "client",
      trigger: "uncaught-error",
      version: "2.2.0",
      commit: "bc3fb55",
      kind: "TypeError",
      frames: [{ file: "index-B4x9_kQ1.js", line: 12, column: 345 }],
    });
    expectNoContent(report);
    expect(ErrorReportSchema.parse(report)).toEqual(report);
  });

  it("drops an own-origin frame whose URL carries a query string", () => {
    const error = new Error("x");
    error.stack = `Error: x\n    at f (${APP_ORIGIN}/assets/index-abc.js?q=${encodeURIComponent(TITLE)}:1:2)`;
    const report = buildErrorReport({
      source: "client",
      trigger: "uncaught-error",
      error,
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });
    expect(report.frames).toEqual([]);
  });

  it("reads Firefox/Safari-style frames", () => {
    const error = new RangeError("x");
    error.stack = `paginate@${APP_ORIGIN}/assets/index-abc.js:40:2\n@${ARTICLE_URL}:1:1`;
    const report = buildErrorReport({
      source: "client",
      trigger: "unhandled-rejection",
      error,
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });
    expect(report.kind).toBe("RangeError");
    expect(report.frames).toEqual([{ file: "index-abc.js", line: 40, column: 2 }]);
  });

  it("names a rejection that is not an Error without reading it", () => {
    const report = buildErrorReport({
      source: "client",
      trigger: "unhandled-rejection",
      error: { url: ARTICLE_URL, title: TITLE, text: TEXT },
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });
    expect(report.kind).toBe("NonError");
    expect(report.frames).toEqual([]);
    expectNoContent(report);
  });

  it("does not trust an error's name: an unknown name becomes Other", () => {
    const error = new Error("x");
    error.name = TITLE;
    const report = buildErrorReport({
      source: "client",
      trigger: "uncaught-error",
      error,
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });
    expect(report.kind).toBe("Other");
  });

  it("keeps only the function bundle's own frames on the ingest server", () => {
    const error = new Error(`fetch failed for ${ARTICLE_URL}`);
    error.stack = [
      `Error: fetch failed for ${ARTICLE_URL}`,
      "    at extract (file:///var/task/api/ingest.js:1200:15)",
      "    at /var/task/node_modules/jsdom/lib/api.js:3:4",
      `    at /tmp/${TITLE}.js:1:1`,
    ].join("\n");
    const report = buildErrorReport({
      source: "ingest",
      trigger: "ingest-failure",
      error,
      ownFile: serverOwnFile,
      ...build,
    });
    expect(report.frames).toEqual([{ file: "api/ingest.js", line: 1200, column: 15 }]);
    expectNoContent(report);
  });

  it("caps the number of frames", () => {
    const error = new Error("x");
    error.stack = Array.from(
      { length: 50 },
      (_, i) => `    at f (${APP_ORIGIN}/assets/index-abc.js:${i + 1}:1)`,
    ).join("\n");
    const report = buildErrorReport({
      source: "client",
      trigger: "uncaught-error",
      error,
      ownFile: clientOwnFile(APP_ORIGIN),
      ...build,
    });
    expect(report.frames).toHaveLength(10);
  });

  it("falls back to 'unknown' for a version or commit outside the allowed shape", () => {
    const report = buildErrorReport({
      source: "client",
      trigger: "uncaught-error",
      error: new Error("x"),
      ownFile: clientOwnFile(APP_ORIGIN),
      version: TITLE,
      commit: ARTICLE_URL,
    });
    expect(report.version).toBe("unknown");
    expect(report.commit).toBe("unknown");
    expect(ErrorReportSchema.safeParse(report).success).toBe(true);
  });
});

describe("ErrorReportSchema", () => {
  const valid = {
    v: 1,
    source: "client",
    trigger: "uncaught-error",
    version: "2.2.0",
    commit: "bc3fb55",
    kind: "TypeError",
    frames: [{ file: "index-abc.js", line: 1, column: 2 }],
  };

  it("accepts a well-formed report", () => {
    expect(ErrorReportSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ["an extra field", { ...valid, message: TEXT }],
    [
      "an extra frame field",
      { ...valid, frames: [{ file: "index-abc.js", line: 1, column: 2, url: ARTICLE_URL }] },
    ],
    [
      "a frame file that is a URL",
      { ...valid, frames: [{ file: ARTICLE_URL, line: 1, column: 2 }] },
    ],
    [
      "a frame file with a query",
      { ...valid, frames: [{ file: "index.js?t=x", line: 1, column: 2 }] },
    ],
    ["free text as the kind", { ...valid, kind: TITLE }],
    ["free text as the version", { ...valid, version: TITLE }],
  ])("refuses %s", (_label, report) => {
    expect(ErrorReportSchema.safeParse(report).success).toBe(false);
  });
});
