// src/monitoring/clientReporting.ts
// Issue #164 — report uncaught client errors to the app's OWN endpoint
// (/api/report). No third-party script or SDK is loaded, ever, so nothing
// outside the app runs while an article is being read (the ADR 0015 rule).
// Reports are built by buildErrorReport from an allowlist of fields; the
// page URL never travels (no Referer, no query string, no credentials).
// What is collected: docs/error-reports.md.
import { buildErrorReport, clientOwnFile, type ErrorReport } from "./errorReport";

/** The app's own report endpoint. Relative and query-free on purpose. */
export const REPORT_ENDPOINT = "/api/report";

/** Most reports one page load sends; an error loop must not flood the
 * endpoint. Later errors on the same page are not reported. */
export const MAX_REPORTS_PER_PAGE = 5;

export interface ErrorReportingOptions {
  /** Where uncaught errors surface — `window` in the app. */
  target: EventTarget;
  appOrigin: string;
  version: string;
  commit: string;
  send: (report: ErrorReport) => void;
}

/**
 * Listen for uncaught errors and unhandled rejections and send one report
 * per distinct failure, up to MAX_REPORTS_PER_PAGE. Returns an uninstaller.
 */
export function installErrorReporting(options: ErrorReportingOptions): () => void {
  const ownFile = clientOwnFile(options.appOrigin);
  const seen = new Set<string>();
  let sentCount = 0;

  const report = (trigger: ErrorReport["trigger"], error: unknown) => {
    try {
      const built = buildErrorReport({
        source: "client",
        trigger,
        error,
        ownFile,
        version: options.version,
        commit: options.commit,
      });
      const key = JSON.stringify([built.trigger, built.kind, built.frames]);
      // A repeat of a failure already sent, or a report past the cap, is
      // dropped on purpose: one report per failure is enough to see it.
      if (seen.has(key) || sentCount >= MAX_REPORTS_PER_PAGE) return;
      seen.add(key);
      sentCount += 1;
      options.send(built);
    } catch {
      // Reporting must never become a second failure in the page.
    }
  };

  const onError = (event: Event) => report("uncaught-error", (event as ErrorEvent).error);
  const onRejection = (event: Event) =>
    report("unhandled-rejection", (event as PromiseRejectionEvent).reason);

  options.target.addEventListener("error", onError);
  options.target.addEventListener("unhandledrejection", onRejection);
  return () => {
    options.target.removeEventListener("error", onError);
    options.target.removeEventListener("unhandledrejection", onRejection);
  };
}

/** Send a report to REPORT_ENDPOINT. Fire-and-forget; failures are ignored
 * (an offline reader simply sends nothing). */
export function postErrorReport(report: ErrorReport, fetchImpl: typeof fetch = fetch): void {
  try {
    fetchImpl(REPORT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
      credentials: "omit",
      // The page URL is not sent as a Referer.
      referrerPolicy: "no-referrer",
    }).catch(() => {});
  } catch {
    // fetch threw synchronously (e.g. unavailable); nothing to do.
  }
}
