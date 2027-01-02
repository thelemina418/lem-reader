// api-src/ingest-upload.ts — esbuild ENTRY; bundles to api/ingest-upload.js
// (build:api). The staged-upload token route (ADR 0026).
//
// A PDF/EPUB too large for a direct /api/ingest body (Vercel's 4.5MB request
// cap) is uploaded by the browser straight to a PRIVATE Vercel Blob store.
// This route never sees the file: it only signs a short-lived client token
// for ONE staged pathname, limited to the format's media type and byte cap,
// with a one-day TTL so an upload that never reaches /api/ingest expires by
// itself. /api/ingest then reads the object back by pathname and deletes it.
//
//   GET  → { staging: boolean } — whether this deployment can stage uploads
//          (a Blob store is connected: BLOB_READ_WRITE_TOKEN is set). The
//          client asks before staging and otherwise posts directly.
//   POST → @vercel/blob's handleUpload protocol (token generation only; no
//          upload-completed callback — /api/ingest is told the pathname by
//          the client, and nothing needs recording when the upload lands).
//
// Same bundling discipline as api-src/ingest.ts (scripts/build-api.mjs).
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { UPLOAD_RATE_LIMITS, createRateLimiter, guardUploadRequest } from "../server/ingestGuard";
import { stagedUploadTokenPolicy } from "../server/stagedUpload";

/** One limiter per function instance (issue #157, docs/ingest-limits.md). */
const limiter = createRateLimiter(UPLOAD_RATE_LIMITS);

/** How long a signed upload token stays usable. */
const TOKEN_LIFETIME_MS = 10 * 60 * 1000;

function stagingAvailable(): boolean {
  return (
    typeof process.env.BLOB_READ_WRITE_TOKEN === "string" &&
    process.env.BLOB_READ_WRITE_TOKEN !== ""
  );
}

export default {
  fetch: async (request: Request): Promise<Response> => {
    if (request.method === "GET") {
      return Response.json(
        { staging: stagingAvailable() },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (request.method !== "POST" || !stagingAvailable()) {
      return Response.json({ error: "Staged uploads are not available." }, { status: 404 });
    }
    // Issue #157 — a token stores up to 100 MB for up to a day, so it is given
    // only to the app's own page, and only so often.
    const refusal = guardUploadRequest(request, { limiter, now: Date.now });
    if (refusal) {
      return Response.json(refusal.body, { status: refusal.status, headers: refusal.headers });
    }
    let body: HandleUploadBody;
    try {
      body = (await request.json()) as HandleUploadBody;
    } catch {
      return Response.json({ error: "Malformed request." }, { status: 400 });
    }
    // Only token generation is served: the upload-completed callback is
    // never requested (no callbackUrl), so refuse anything else rather than
    // let handleUpload accept an unsigned event shape.
    if (body.type !== "blob.generate-client-token") {
      return Response.json({ error: "Unsupported upload event." }, { status: 400 });
    }
    try {
      const result = await handleUpload({
        request,
        body,
        onBeforeGenerateToken: async (pathname) => ({
          ...stagedUploadTokenPolicy(pathname),
          addRandomSuffix: true,
          allowOverwrite: false,
          ttlDays: 1,
          validUntil: Date.now() + TOKEN_LIFETIME_MS,
        }),
      });
      return Response.json(result);
    } catch {
      return Response.json({ error: "This upload was refused." }, { status: 400 });
    }
  },
};
