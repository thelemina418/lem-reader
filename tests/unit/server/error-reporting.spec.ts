// Issue #164 — the server half of error monitoring:
//   - POST /api/report (api-src/report.ts) logs a client report only when it
//     is exactly the allowlisted shape; anything else is refused unlogged.
//   - /api/ingest (api-src/ingest.ts) logs ingest-server failures as the
//     same allowlisted report, never the error's message or the request.
// Both write to the function log (console.error), which is where the
// platform keeps them. The pipeline is mocked: only the wrappers are tested.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../server/ingest", () => ({ ingest: vi.fn() }));

import { ingest } from "../../../server/ingest";
import ingestHandler from "../../../api-src/ingest";
import reportHandler from "../../../api-src/report";
import { ERROR_REPORT_LOG_PREFIX, MAX_REPORT_BODY_BYTES } from "../../../server/errorReporting";
import { ErrorReportSchema } from "../../../src/monitoring/errorReport";

const ingestMock = vi.mocked(ingest);

const ARTICLE_URL = "https://secret.example.org/private-essay?token=abc123";
const TITLE = "My Secret Article Title";
const TEXT = "the quiet opening paragraph";
const SENTINELS = [ARTICLE_URL, "secret.example.org", "private-essay", "abc123", TITLE, TEXT];

let logged: string[];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  ingestMock.mockReset();
});
afterEach(() => vi.restoreAllMocks());

function expectNoContentLogged() {
  const all = logged.join("\n");
  for (const s of SENTINELS) expect(all).not.toContain(s);
}

/** The reports in the log, parsed back through the schema. */
function loggedReports() {
  return logged
    .filter((line) => line.startsWith(ERROR_REPORT_LOG_PREFIX))
    .map((line) => ErrorReportSchema.parse(JSON.parse(line.slice(ERROR_REPORT_LOG_PREFIX.length))));
}

const validReport = {
  v: 1,
  source: "client",
  trigger: "uncaught-error",
  version: "2.2.0",
  commit: "bc3fb55",
  kind: "TypeError",
  frames: [{ file: "index-abc.js", line: 3, column: 9 }],
};

// Issue #157 — /api/ingest refuses requests without the app's own Origin.
const APP_ORIGIN = { origin: "https://reader.thelemina.dev" };

function post(path: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://reader.thelemina.dev${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", referer: ARTICLE_URL, ...headers },
    body,
  });
}

describe("POST /api/report", () => {
  it("logs a well-formed report and answers 204", async () => {
    const res = await reportHandler.fetch(post("/api/report", JSON.stringify(validReport)));
    expect(res.status).toBe(204);
    expect(loggedReports()).toEqual([validReport]);
    expectNoContentLogged();
  });

  it("refuses a report with a field off the allowlist and logs nothing", async () => {
    const res = await reportHandler.fetch(
      post(
        "/api/report",
        JSON.stringify({ ...validReport, message: TEXT, url: ARTICLE_URL, title: TITLE }),
      ),
    );
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("refuses a frame that names an article URL and logs nothing", async () => {
    const res = await reportHandler.fetch(
      post(
        "/api/report",
        JSON.stringify({ ...validReport, frames: [{ file: ARTICLE_URL, line: 1, column: 1 }] }),
      ),
    );
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("refuses malformed JSON and logs nothing", async () => {
    const res = await reportHandler.fetch(post("/api/report", `{"title":"${TITLE}"`));
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("refuses an oversized body", async () => {
    const res = await reportHandler.fetch(
      post(
        "/api/report",
        JSON.stringify({ ...validReport, pad: "x".repeat(MAX_REPORT_BODY_BYTES) }),
      ),
    );
    expect(res.status).toBe(413);
    expect(logged).toEqual([]);
  });

  it("refuses anything but POST", async () => {
    const res = await reportHandler.fetch(new Request("https://reader.thelemina.dev/api/report"));
    expect(res.status).toBe(405);
    expect(logged).toEqual([]);
  });

  it("refuses a report claiming to come from the ingest server", async () => {
    const res = await reportHandler.fetch(
      post(
        "/api/report",
        JSON.stringify({ ...validReport, source: "ingest", trigger: "ingest-failure" }),
      ),
    );
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });
});

function contentError(): Error {
  const error = new TypeError(`Could not parse "${TITLE}" at ${ARTICLE_URL}: ${TEXT}`);
  error.stack = [
    `TypeError: Could not parse "${TITLE}" at ${ARTICLE_URL}: ${TEXT}`,
    "    at extract (file:///var/task/api/ingest.js:1200:15)",
    `    at fetchArticle (${ARTICLE_URL}:1:1)`,
  ].join("\n");
  Object.assign(error, { input: { url: ARTICLE_URL } });
  return error;
}

describe("/api/ingest failure reports", () => {
  const body = JSON.stringify({ url: ARTICLE_URL });

  it("reports an error the pipeline turned into server-error, without content", async () => {
    ingestMock.mockImplementation(async (_request, options) => {
      options?.onServerError?.(contentError());
      return { ok: false, reason: "server-error" };
    });

    const res = await ingestHandler.fetch(post("/api/ingest", body, APP_ORIGIN));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, reason: "server-error" });

    const reports = loggedReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      v: 1,
      source: "ingest",
      trigger: "ingest-failure",
      kind: "TypeError",
      frames: [{ file: "api/ingest.js", line: 1200, column: 15 }],
    });
    expect(typeof reports[0]?.version).toBe("string");
    expectNoContentLogged();
  });

  it("reports a throw that escapes the pipeline and answers server-error", async () => {
    ingestMock.mockRejectedValue(contentError());

    const res = await ingestHandler.fetch(post("/api/ingest", body, APP_ORIGIN));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, reason: "server-error" });
    expect(loggedReports()).toHaveLength(1);
    expectNoContentLogged();
  });

  it("does not report an honest refusal (the reader's input, not a failure)", async () => {
    ingestMock.mockResolvedValue({ ok: false, reason: "ssrf-blocked-metadata" });
    await ingestHandler.fetch(post("/api/ingest", body, APP_ORIGIN));
    expect(logged).toEqual([]);
  });
});
