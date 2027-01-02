// api-src/report.ts — esbuild ENTRY; bundles to api/report.js (build:api),
// served by Vercel at POST /api/report on the default Node.js runtime.
//
// Issue #164 — the app's own error-report endpoint. Uncaught client errors
// are posted here (src/monitoring/clientReporting.ts) and logged to the
// function log only if they are exactly the allowlisted ErrorReport shape.
// A first-party endpoint instead of a monitoring SDK, so no third-party
// script ever loads in the app. What is collected: docs/error-reports.md.
//
// Same web-standard handler form as api-src/ingest.ts: a default export
// whose `fetch(request)` returns a `Response`.
import { handleReportRequest } from "../server/errorReporting";

export default {
  fetch: (request: Request): Promise<Response> => handleReportRequest(request),
};
