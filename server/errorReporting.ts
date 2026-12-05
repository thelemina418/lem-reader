// server/errorReporting.ts
// Issue #164 — the server half of error monitoring. Reports are written to
// the function log as one line each, `keepbook-error-report {json}`, where
// the host keeps them (Vercel runtime logs). Nothing is sent to a third
// party. The only thing ever logged is an ErrorReport that passed
// ErrorReportSchema: never an error message, a request body, a URL or a
// header. What is collected: docs/error-reports.md.
import { resolveAppCommit, resolveAppVersion } from "../src/channel/channel";
import {
  buildErrorReport,
  ErrorReportSchema,
  serverOwnFile,
  type ErrorReport,
} from "../src/monitoring/errorReport";

/** Every report line starts with this, so the log can be searched for them. */
export const ERROR_REPORT_LOG_PREFIX = "keepbook-error-report ";

/** A real report is a few hundred bytes; anything far larger is refused
 * before it is parsed. */
export const MAX_REPORT_BODY_BYTES = 4096;

export type LogLine = (line: string) => void;

const logToConsole: LogLine = (line) => console.error(line);

function logReport(report: ErrorReport, log: LogLine): void {
  log(ERROR_REPORT_LOG_PREFIX + JSON.stringify(report));
}

/**
 * Log an ingest-server failure (a request answered with "server-error").
 * Only the allowlisted report is logged; the error itself is not.
 */
export function reportIngestFailure(error: unknown, log: LogLine = logToConsole): void {
  try {
    logReport(
      buildErrorReport({
        source: "ingest",
        trigger: "ingest-failure",
        error,
        ownFile: serverOwnFile,
        version: resolveAppVersion(),
        commit: resolveAppCommit(),
      }),
      log,
    );
  } catch {
    // Reporting must never change the ingest response.
  }
}

/**
 * The /api/report contract: a POST whose body is exactly one client
 * ErrorReport. Anything else is refused and nothing of it is logged — a
 * body off the allowlist is never "cleaned up" and kept.
 */
export async function handleReportRequest(
  request: Request,
  log: LogLine = logToConsole,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_REPORT_BODY_BYTES) return new Response(null, { status: 413 });

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_REPORT_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = ErrorReportSchema.safeParse(body);
  // Ingest reports come only from the server itself, never over the wire.
  if (!parsed.success || parsed.data.source !== "client") {
    return new Response(null, { status: 400 });
  }
  logReport(parsed.data, log);
  return new Response(null, { status: 204 });
}
