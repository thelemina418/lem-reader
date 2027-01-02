// server/ingestAdapter.ts
// Plan 07-06 — the shared body→ingest→response helper used by BOTH
//   - `functions/api/ingest.ts` (the future-shape Cloudflare Pages Function
//     adapter, preserved per D7-05 — but per the 07-01 HYBRID CONTINGENCY
//     spike verdict extraction does NOT run on workerd; this Pages Function
//     is the production-future shape, NOT the Phase 7 dev/e2e path)
//   - `dev-server/ingest-middleware.ts` (the Vite Node dev middleware that
//     actually serves /api/ingest for Phase 7 dev + e2e — jsdom + DOMPurify
//     + Readability all run natively in Node)
//
// Both wrappers call this single helper so the body-parse → delegate →
// status-map contract is byte-identical across the two runtimes. The helper
// is platform-agnostic: it takes an already-parsed body (object | null),
// delegates to `ingest()` (the platform-agnostic orchestrator from 07-05),
// and returns `{ status, body }` for the wrapper to serialize.
//
// Status mapping (mirrors 07-06-PLAN.md §must_haves truths):
//   - ok:true  → HTTP 200 + the full IngestionResponse (article + confidence)
//   - ok:false → HTTP 400 + the typed IngestionResponse (reason)
//   - non-object / null body → HTTP 400 + { ok: false, reason: "server-error" }
//
// Threat register: T-7-23 (Repudiation) is owned by server/ingest.ts (every
// throw is wrapped to a typed IngestionResponse). T-7-25 (Tampering, malformed
// IngestionResponse) is mitigated downstream by IngestionClient's
// ArticleSchema.parse re-validation (STATE-04 defense-in-depth on the read).
import { IngestionError } from "./errors";
import { ingest, type IngestOptions, type UploadBytesRequest } from "./ingest";
import { isStagedUploadBody, resolveStagedUpload, type StagedUploadStore } from "./stagedUpload";
import type {
  IngestionFailureReason,
  IngestionRequest,
  IngestionResponse,
} from "../src/ingestion/types";

export interface IngestAdapterResult {
  status: number;
  body: IngestionResponse;
}

/**
 * handleIngestBody — turn an inbound request body into `{ status, body }`.
 *
 * Pre-conditions: the wrapper has already pulled the raw bytes off the wire
 * (Pages Function: `await context.request.json()`; Vite middleware:
 * `JSON.parse(await readBody(req))`). Both wrappers hand the parsed value
 * (or null) here.
 *
 * Post-conditions: returns a 200/400 status + an IngestionResponse suitable
 * for `Response.json(body, { status })` (Pages Function) or
 * `res.statusCode = status; res.json(body)` (Vite middleware).
 *
 * `options.signal` is the inbound request's abort signal (Request.signal,
 * or the dev middleware's close-driven controller), passed to `ingest`.
 *
 * `stagedUploads` is the object store a host with staged uploads provides
 * (ADR 0026 — production's Vercel Blob). A `{ staged }` body is read back
 * into the orchestrator's bytes request first; a host without a store
 * refuses it as `server-error` (the client only stages when the host says
 * staging is available).
 */
export async function handleIngestBody(
  body: unknown,
  options: IngestOptions = {},
  stagedUploads?: StagedUploadStore,
): Promise<IngestAdapterResult> {
  // Body-shape guard: a non-object body cannot be an IngestionRequest; the
  // orchestrator would throw, which the catch in `ingest()` wraps to the
  // generic "server-error". Short-circuit here so we don't pay the cost and
  // the response is deterministic.
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    return {
      status: 400,
      body: { ok: false, reason: "server-error" },
    };
  }

  if (isStagedUploadBody(body)) {
    if (stagedUploads === undefined) {
      return { status: 400, body: { ok: false, reason: "server-error" } };
    }
    try {
      body = await resolveStagedUpload(body, stagedUploads);
    } catch (err) {
      const reason = err instanceof IngestionError ? err.reason : "server-error";
      return { status: 400, body: { ok: false, reason } };
    }
  }

  // Spec #81 — the wrapper's request abort signal (the client went away)
  // stops the article's media work; the ingest itself still completes.
  // Issue #164 — a throw that escapes the pipeline (its own catch-all
  // covers the stages, not its input check) is answered like every other
  // pipeline bug: the calm server-error envelope, reported through
  // `onServerError`. Left uncaught, the platform would log the raw error,
  // whose message may carry the article's URL or text.
  let result: IngestionResponse;
  try {
    result = await ingest(body as IngestionRequest | UploadBytesRequest, options);
  } catch (error) {
    options.onServerError?.(error);
    return { status: 400, body: { ok: false, reason: "server-error" } };
  }
  return result.ok ? { status: 200, body: result } : { status: 400, body: result };
}

/**
 * capResponseSize — refuse a result whose serialized body would exceed
 * `maxBytes` (a host's response cap) with the request's own size refusal:
 * `pdf-too-large` / `epub-too-large` for an upload (direct or staged),
 * `response-too-large` otherwise. Returns the serialized body so the caller
 * does not stringify twice.
 */
export function capResponseSize(
  requestBody: unknown,
  result: IngestAdapterResult,
  maxBytes: number,
): { status: number; json: string } {
  const json = JSON.stringify(result.body);
  if (Buffer.byteLength(json, "utf8") <= maxBytes) return { status: result.status, json };
  const refusal: IngestionResponse = { ok: false, reason: tooLargeReasonFor(requestBody) };
  return { status: 400, json: JSON.stringify(refusal) };
}

function tooLargeReasonFor(body: unknown): IngestionFailureReason {
  if (typeof body === "object" && body !== null) {
    const staged = (body as { staged?: { format?: unknown } }).staged;
    const format = staged?.format ?? ("pdf" in body ? "pdf" : "epub" in body ? "epub" : null);
    if (format === "pdf") return "pdf-too-large";
    if (format === "epub") return "epub-too-large";
  }
  return "response-too-large";
}
