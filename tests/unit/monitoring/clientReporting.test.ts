// Issue #164 — uncaught client errors are reported to the app's own
// endpoint, with the build version, and without content or the page URL.
import { describe, expect, it, vi } from "vitest";
import {
  installErrorReporting,
  postErrorReport,
  REPORT_ENDPOINT,
  MAX_REPORTS_PER_PAGE,
} from "../../../src/monitoring/clientReporting";
import { ErrorReportSchema, type ErrorReport } from "../../../src/monitoring/errorReport";

const APP_ORIGIN = "https://reader.thelemina.dev";
const ARTICLE_URL = "https://secret.example.org/private-essay?token=abc123";
const TITLE = "My Secret Article Title";
const TEXT = "the quiet opening paragraph";

function setup() {
  const target = new EventTarget();
  const sent: ErrorReport[] = [];
  const uninstall = installErrorReporting({
    target,
    appOrigin: APP_ORIGIN,
    version: "2.2.0",
    commit: "bc3fb55",
    send: (report) => sent.push(report),
  });
  return { target, sent, uninstall };
}

function contentError(): Error {
  const error = new TypeError(`${TITLE}: ${TEXT}`);
  error.stack = `TypeError: ${TITLE}\n    at f (${APP_ORIGIN}/assets/index-abc.js:3:9)\n    at ${ARTICLE_URL}:1:1`;
  return error;
}

function errorEvent(error: unknown): Event {
  // ErrorEvent in the DOM; its filename is the page or script URL.
  return Object.assign(new Event("error"), {
    error,
    message: `Uncaught ${TITLE}`,
    filename: ARTICLE_URL,
    lineno: 1,
    colno: 1,
  });
}

function rejectionEvent(reason: unknown): Event {
  return Object.assign(new Event("unhandledrejection"), { reason });
}

describe("installErrorReporting", () => {
  it("reports an uncaught error with the build version and no content", () => {
    const { target, sent } = setup();
    target.dispatchEvent(errorEvent(contentError()));

    expect(sent).toEqual([
      {
        v: 1,
        source: "client",
        trigger: "uncaught-error",
        version: "2.2.0",
        commit: "bc3fb55",
        kind: "TypeError",
        frames: [{ file: "index-abc.js", line: 3, column: 9 }],
      },
    ]);
    const json = JSON.stringify(sent);
    for (const s of [ARTICLE_URL, "secret.example.org", TITLE, TEXT]) expect(json).not.toContain(s);
  });

  it("reports an unhandled promise rejection", () => {
    const { target, sent } = setup();
    target.dispatchEvent(rejectionEvent(contentError()));
    expect(sent[0]?.trigger).toBe("unhandled-rejection");
    expect(sent[0]?.kind).toBe("TypeError");
  });

  it("reports an error event without an error object (e.g. a script error) as NonError", () => {
    const { target, sent } = setup();
    target.dispatchEvent(errorEvent(null));
    expect(sent[0]?.kind).toBe("NonError");
    expect(ErrorReportSchema.safeParse(sent[0]).success).toBe(true);
  });

  it("sends the same failure once and stops after a per-page cap", () => {
    const { target, sent } = setup();
    target.dispatchEvent(errorEvent(contentError()));
    target.dispatchEvent(errorEvent(contentError()));
    expect(sent).toHaveLength(1);

    for (let i = 0; i < MAX_REPORTS_PER_PAGE + 5; i++) {
      const error = new Error("x");
      error.stack = `Error: x\n    at f (${APP_ORIGIN}/assets/index-abc.js:${100 + i}:1)`;
      target.dispatchEvent(errorEvent(error));
    }
    expect(sent).toHaveLength(MAX_REPORTS_PER_PAGE);
  });

  it("stops reporting once uninstalled", () => {
    const { target, sent, uninstall } = setup();
    uninstall();
    target.dispatchEvent(errorEvent(contentError()));
    expect(sent).toEqual([]);
  });

  it("never lets a failing send throw back into the page", () => {
    const target = new EventTarget();
    installErrorReporting({
      target,
      appOrigin: APP_ORIGIN,
      version: "2.2.0",
      commit: "bc3fb55",
      send: () => {
        throw new Error("offline");
      },
    });
    expect(() => target.dispatchEvent(errorEvent(contentError()))).not.toThrow();
  });
});

describe("postErrorReport", () => {
  it("posts to the app's own endpoint with no query, referrer or credentials", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const report = ErrorReportSchema.parse({
      v: 1,
      source: "client",
      trigger: "uncaught-error",
      version: "2.2.0",
      commit: "bc3fb55",
      kind: "Error",
      frames: [],
    });
    postErrorReport(report, fetchMock);
    await Promise.resolve();

    expect(REPORT_ENDPOINT).toBe("/api/report");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/report");
    expect(init).toMatchObject({
      method: "POST",
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(init.body as string)).toEqual(report);
  });

  it("swallows a transport failure", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const report = ErrorReportSchema.parse({
      v: 1,
      source: "client",
      trigger: "uncaught-error",
      version: "2.2.0",
      commit: "bc3fb55",
      kind: "Error",
      frames: [],
    });
    expect(() => postErrorReport(report, fetchMock)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
