// api-src/ingest.ts — esbuild ENTRY; bundles to api/ingest.js (build:api).
// PRODUCTION — Quick task 260821-k6z. This is the D7-05 adapter-boundary
// port to Vercel: the production host moved off Cloudflare workerd per the
// 07-01 spike verdict (HYBRID CONTINGENCY, human-approved 2026-08-11) —
// jsdom hard-crashes on workerd (`ReferenceError: MessagePort is not
// defined`) and linkedom's DOMPurify binding no-ops the sanitizer (mXSS
// gate fails). Vercel Node functions run the extraction pipeline (jsdom +
// isomorphic-dompurify + Readability) natively, which is the whole reason
// for the host move (locked decision 1). Ingestion MUST work in production,
// so this port ships in the same change as the deploy prep (locked
// decision 2).
//
// THIS FILE is the esbuild entry (source), not the deployed file: it lives
// in `api-src/`, and `npm run build:api` bundles it (with ALL relative
// imports inlined) into `api/ingest.js` — gitignored build output that
// Vercel serves at /api/ingest on the DEFAULT Node.js runtime — never opt
// into edge (jsdom requires Node). The handler is the current-docs
// module-object web-standard form: a default export whose `fetch(request)`
// returns a `Response`. Zero npm dependencies — no @vercel/node import
// (that package only supplies VercelRequest/VercelResponse typings, which
// the web-standard form avoids).
//
// WHY FULLY PRE-BUNDLED (debug session vercel-ingest-500, 2026-08-21, fix 2):
// @vercel/node transpiles each traced TS file INDIVIDUALLY — it does not
// bundle relative imports. An extensionless relative specifier (the original
// `../server/ingestAdapter` import) survived into the emitted JS verbatim,
// and under `"type": "module"` Node ESM requires explicit extensions on
// relative imports (no CJS-style probing) → ERR_MODULE_NOT_FOUND at cold
// start → every /api/ingest request 500s (9× in prod logs, first deploy).
// Fix 1 (esbuild --packages=external) fixed that but regressed in prod: the
// function then resolved bare imports at RUNTIME against @vercel/nft's
// TRACED node_modules subset, where CJS `html-encoding-sniffer` (jsdom dep)
// require()s `@exodus/bytes/encoding-lite.js` — an ESM-only subpath (no
// `require` export condition) → ERR_REQUIRE_ESM cold-start crash. Fix 2
// bundles node_modules INTO api/ingest.js itself: esbuild resolves the
// CJS↔ESM seam at BUILD time via its interop shims, so runtime module
// resolution is eliminated entirely. Only jsdom's optional `canvas`
// native module stays `--external` (not installed; jsdom's try/catch
// degrade path handles the failed require). safeFetch's node:dns +
// ip-address SSRF pipeline runs with full Node API coverage
// (T-Q1-01 inherited mitigation, unchanged code path). LESSON from fix 1:
// verify packaged output in ISOLATION (no repo node_modules reachable) —
// a smoke run from the repo root masks traced-subset divergence.
//
// The Cloudflare spike/adapter artifacts STAY in-repo untouched per locked
// decision 3: `functions/api/ingest.ts` (the Pages Function shape) +
// `wrangler.toml` remain the documented workerd evidence. All THREE
// wrappers — the Cloudflare Pages Function, the Vite dev middleware
// (dev-server/ingest-middleware.ts, the Phase 7+ dev/e2e path), and this
// file — share the SAME `server/ingestAdapter.ts` helper, so the
// body-parse → delegate → status-map contract is byte-identical across all
// three runtimes. Only the I/O shape differs (D7-05: porting to
// Vercel/Netlify changes ONLY the adapter file).
//
// PLATFORM BODY CAP (T-Q1-02, resolved by ADR 0026): Vercel refuses a
// request body over 4.5MB (413 FUNCTION_PAYLOAD_TOO_LARGE) before this
// function runs, and PDF/EPUB travel base64-in-JSON. A file whose body would
// exceed DIRECT_UPLOAD_MAX_BODY_CHARS is uploaded by the browser to a
// private Vercel Blob store instead (token route: api-src/ingest-upload.ts),
// and this function receives `{ staged: { format, pathname } }`; the shared
// adapter reads the object back through `blobStagedUploads`, deletes it, and
// runs the same pipeline. Vercel's 4.5MB RESPONSE cap still applies to the
// ingest result (a 1,020-page book returns ~2.7MB); a larger result is
// refused with the request's `*-too-large` reason (capResponseSize).
//
// Deploys run from .github/workflows/deploy.yml (Next on push to main,
// Production promoted on release); see ops/release/README.md.
//
// ABUSE GUARD (issue #157): before the body is read, server/ingestGuard.ts
// refuses requests from other origins, clients over the documented rate
// limit (429 + Retry-After) and — when the build switched it on — requests
// Vercel BotID classifies as bots. Limits and the human setup steps:
// docs/ingest-limits.md.
import { del, get } from "@vercel/blob";
import { checkBotId } from "botid/server";
import { reportIngestFailure } from "../server/errorReporting";
import { capResponseSize, handleIngestBody } from "../server/ingestAdapter";
import {
  bodyFitsBucket,
  createIngestLimiters,
  guardIngestRequest,
  ingestBucketOf,
  type BotVerdict,
} from "../server/ingestGuard";
import { MAX_FUNCTION_RESPONSE_BYTES } from "../server/limits";
import type { StagedUploadStore } from "../server/stagedUpload";
import type { IngestionResponse } from "../src/ingestion/types";

/**
 * Build-time switch (scripts/lib/bot-check.mjs, define-replaced by
 * scripts/build-api.mjs). Undefined outside the bundle (unit tests), where the
 * check stays off.
 */
declare const __BOT_CHECK__: boolean | undefined;
const botCheckEnabled = typeof __BOT_CHECK__ !== "undefined" && __BOT_CHECK__;

/** One limiter per bucket per function instance (Fluid Compute reuses instances). */
const limiters = createIngestLimiters();

async function botCheck(): Promise<BotVerdict> {
  if (!botCheckEnabled) return { isBot: false };
  const { isBot } = await checkBotId();
  return { isBot };
}

/** The staged-upload store on Vercel Blob (private store, uncached reads). */
const blobStagedUploads: StagedUploadStore = {
  async read(pathname) {
    const result = await get(pathname, { access: "private", useCache: false });
    return result?.statusCode === 200 ? result.stream : null;
  },
  async delete(pathname) {
    await del(pathname);
  },
};

export default {
  fetch: async (request: Request): Promise<Response> => {
    const refusal = await guardIngestRequest(request, {
      limiters,
      now: Date.now,
      botCheck,
    });
    if (refusal) {
      return Response.json(refusal.body, { status: refusal.status, headers: refusal.headers });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, reason: "server-error" } satisfies IngestionResponse, {
        status: 400,
      });
    }
    // A request that spent the feed allowance must be a feed lookup, so the
    // header cannot buy extra article adds (server/ingestGuard.ts).
    if (!bodyFitsBucket(ingestBucketOf(request), body)) {
      return Response.json(
        { ok: false, reason: "request-unverified" } satisfies IngestionResponse,
        { status: 403 },
      );
    }
    // Issue #164 — server-error failures are logged as an allowlisted
    // report (server/errorReporting.ts), never with the request or message.
    const result = await handleIngestBody(
      body,
      { signal: request.signal, onServerError: reportIngestFailure },
      blobStagedUploads,
    );
    // Vercel refuses a response over 4.5MB, which the reader could only see as
    // the generic error; refuse an oversized result with its own reason.
    const { status, json } = capResponseSize(body, result, MAX_FUNCTION_RESPONSE_BYTES);
    return new Response(json, { status, headers: { "Content-Type": "application/json" } });
  },
};
