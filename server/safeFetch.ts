// server/safeFetch.ts
// Plan 07-03 Task 1 — the SSRF guard. Implements the 9 OWASP measures from
// 07-RESEARCH.md §SSRF Guard Implementation L396-465:
//   1. Scheme allowlist (http/https only)
//   2. Disable auto-redirect; re-validate every hop (recursive fetch)
//   3. DNS resolve via dns.promises.resolve4/6 + pin resolved IP via cf.resolveOverride
//   4. ip-address library checks every resolved IP (NOT exposed to encoding bypasses)
//   5. Cloud-metadata hostname blocklist (169.254.169.254 et al.)
//   6. (Egress allowlist owned by Cloudflare's network — application deny-list is the suspenders)
//   7. NO body read on validation refusal — IngestionError thrown, never upstream bytes
//   8. AbortSignal.timeout + content-length cap
//   9. (SSRF regression suite — tests/e2e/ingestion/ssrf-matrix.spec.ts, 07-07)
//
// DNS-PINNING DECISION (07-01 spike outcome, A1 PASS): Workers `fetch()`
// accepts the `cf: { resolveOverride }` option (verified against real workerd
// in the 07-01 jsdom-on-Workers spike). The pipeline pins the FIRST validated
// resolved IP via `cf.resolveOverride`, closing the DNS-rebinding TOCTOU
// window (T-7-10). In the Node unit-test runtime the standard fetch ignores
// the `cf` key, but the resolve+validate path still runs — the guard is
// faithful in both runtimes.
//
// Phase 20 (Plan 20-01 Task 2 — Pitfall 4): the 9-measure pre-body pipeline
// is extracted into the exported `safeFetchCore(rawUrl, profile)` — ONE
// pipeline, parameterized by a `{allowedContentTypes, timeoutMs, maxBytes,
// bodyKind}` profile, NEVER forked (D20-12 substrate). The document profile
// passes today's EXACT constants (ALLOWED_CONTENT_TYPES / REQUEST_TIMEOUT_MS /
// MAX_RESPONSE_BYTES) and reads text — its observable behavior is
// byte-identical to the pre-refactor single-profile safeFetch (same
// IngestionError reasons, same redirect recursion, same headers; the 19-vector
// tests/e2e/ingestion/ssrf-matrix.spec.ts is the pin). The image profile
// (server/fetchImageAsset.ts, 20-01 Task 3) reads arrayBuffer() and performs
// the post-read bytes.byteLength re-check — the 12-04 header-lie discipline
// (content-length can lie / be absent / be chunked).
//
// This module is platform-agnostic /server code (D7-05 adapter boundary).
import dns from "node:dns";
import { Address4, Address6 } from "ip-address";
import { IngestionError } from "./errors";
import {
  REQUEST_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  MAX_REDIRECTS,
  ALLOWED_CONTENT_TYPES,
  PRIVATE_RANGES,
  METADATA_HOSTNAMES,
  FEED_TIMEOUT_MS,
  FEED_MAX_BYTES,
  FEED_CONTENT_TYPES,
  JSON_LOOKUP_TIMEOUT_MS,
  JSON_LOOKUP_MAX_BYTES,
  JSON_LOOKUP_CONTENT_TYPES,
} from "./limits";

/** The fetched-document shape returned by safeFetch. `hash` is the SHA-256 of
 * the response body (V6 cryptography — Web Crypto subtle.digest), used for
 * `IngestionMeta.originalHtmlHash` traceability (07-02 schema). */
export interface FetchedContent {
  html: string;
  finalUrl: string;
  contentType: string;
  hash: string;
}

/** SafeFetchProfile — the parameterization seam (20-RESEARCH Pattern 1).
 * `allowedContentTypes` is matched as a substring against the declared
 * content-type header (the image profile passes ["image/"] — advisory only;
 * the byte sniff in fetchImageAsset decides admission). `bodyKind` selects
 * the read: "text" → res.text() (document profile, byte-stable); "bytes" →
 * res.arrayBuffer() + post-read byteLength re-check against maxBytes.
 * `contentTypeGate` (quick task 260908-ef5) selects the gate MODE over the
 * declared header: "strict" (the absent-field default — the document profile
 * passes no gate, so its observable behavior stays byte-identical and the
 * 19-vector e2e matrix holds untouched) refuses any header failing the
 * substring test; "admit-opaque" additionally lets the exhaustive opaque set
 * (empty / application/octet-stream / binary/octet-stream) reach the body
 * read so the authoritative magic-byte sniff decides admission (D20-10 —
 * CDNs, S3, and signed URLs commonly serve real image bytes under opaque
 * binary headers). One pipeline, parameterized — never forked (D20-12).
 * `headers` (quick task 260908-ef5) carries optional per-profile extra
 * request headers (e.g. the image profile's browser-like Accept); they are
 * merged AFTER the User-Agent literal, and an absent field yields exactly
 * today's single-header shape — the document profile's request headers stay
 * byte-identical. Redirect recursion threads the profile, so extra headers
 * persist per hop (desired: CDN redirect chains expect the Referer). */
export interface SafeFetchProfile {
  allowedContentTypes: string[];
  timeoutMs: number;
  maxBytes: number;
  /** Issue #85 — "json" reads the body as a stream with a running byte
   * count, cancelling it the moment it passes maxBytes (a chunked response
   * with no Content-Length is cut off, never buffered whole), then decodes
   * UTF-8 and parses; unparseable JSON refuses fetch-failed/invalid-json. */
  bodyKind: "text" | "bytes" | "json";
  contentTypeGate?: "strict" | "admit-opaque";
  headers?: Record<string, string>;
}

/** The validated-response shape returned by safeFetchCore. `body` is a string
 * for the "text" profile, a Uint8Array for the "bytes" profile, and the
 * parsed (untrusted, unvalidated) value for the "json" profile. */
export interface SafeFetchResult {
  finalUrl: string;
  contentType: string;
  body: unknown;
}

/** Per-call options for safeFetchCore (issue #85). */
export interface SafeFetchOptions {
  /** External cancellation — the article's shared media deadline. Combined
   * with the profile's own per-request timeout; either one aborts. */
  signal?: AbortSignal;
}

// Pre-build the Address4/Address6 subnet matchers once (module-load time).
// PRIVATE_RANGES is readonly; map to mutable Address instances.
const PRIVATE_V4_RANGES: Address4[] = [];
const PRIVATE_V6_RANGES: Address6[] = [];
for (const cidr of PRIVATE_RANGES) {
  if (cidr.includes(":")) {
    PRIVATE_V6_RANGES.push(new Address6(cidr));
  } else {
    PRIVATE_V4_RANGES.push(new Address4(cidr));
  }
}

/**
 * Returns true if `ip` falls in any PRIVATE_RANGES CIDR. Handles:
 *   - plain IPv4 (10.0.0.1, 127.0.0.1, 100.64.0.1, ...)
 *   - plain IPv6 (::1, fd00::1, fe80::1, ...)
 *   - IPv4-mapped IPv6 (::ffff:a.b.c.d) — checks the embedded v4 form too
 * Uses the OWASP-recommended ip-address library (NOT exposed to hex/octal/
 * dword/URL encoding bypasses — those forms are normalized by the URL
 * constructor BEFORE reaching here).
 */
function isPrivateIp(ip: string): boolean {
  // Try IPv4 first.
  try {
    const v4 = new Address4(ip);
    return PRIVATE_V4_RANGES.some((range) => v4.isInSubnet(range));
  } catch {
    // not a valid IPv4 — fall through to IPv6
  }
  try {
    const v6 = new Address6(ip);
    if (PRIVATE_V6_RANGES.some((range) => v6.isInSubnet(range))) return true;
    // IPv4-mapped IPv6 (::ffff:a.b.c.d) — the embedded IPv4 may be private
    // even though the v6 wrapper is not in any v6 range. Check the v4 form.
    if (v6.isMapped4 && v6.isMapped4()) {
      const embedded = v6.to4(); // Address4 or null
      if (embedded) {
        return PRIVATE_V4_RANGES.some((range) => embedded.isInSubnet(range));
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** SHA-256 hex digest of `text`, prefixed with the algorithm (V6 — Web Crypto). */
async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `sha256:${hex}`;
}

// Quick task 260908-ef5 — the opaque-header predicate for the "admit-opaque"
// gate mode. Normalizes by taking the media type before the first semicolon,
// trimming + lowercasing, then admits ONLY the exhaustive three-member set
// {empty, application/octet-stream, binary/octet-stream} — exhaustive
// membership, no catch-all. Everything else (text/html challenge pages,
// application/json, text/plain, application/pdf, ...) stays OUT: those are
// clearly-non-image declarations that keep the early calm pre-read refusal.
// Rationale (D20-10): CDNs, S3, and signed URLs frequently serve real image
// bytes under an opaque binary header or none at all; the magic-byte sniff in
// fetchImageAsset remains the sole admission authority — headers lie; bytes
// do not.
function isOpaqueContentType(contentType: string): boolean {
  const mediaType = contentType.split(";")[0]!.trim().toLowerCase();
  if (mediaType === "") return true;
  if (mediaType === "application/octet-stream") return true;
  if (mediaType === "binary/octet-stream") return true;
  return false;
}

/**
 * resolveValidatedHost — the shared pre-fetch host validation (Measures 5, 3,
 * 4): metadata-hostname blocklist → DNS resolve4/6 → ip-address deny-list on
 * EVERY resolved IP. Returns the validated IP list (v4 first — the caller
 * pins allIps[0], byte-identical to the pre-refactor v4[0] ?? v6[0] pin).
 * Throws IngestionError BEFORE any fetch (Measure 7 discipline). Extracted
 * verbatim from safeFetchCore so non-pipeline fetchers (the InnerTube POSTs
 * of server/youtubeTranscript.ts, whose constant endpoints bypass safeFetchCore
 * because it is GET-shaped) run the SAME validation — one guard shape, never
 * a fork of the checks (issue #35 AC: private/internal endpoints refused on
 * all outbound requests).
 */
export async function resolveValidatedHost(hostname: string): Promise<string[]> {
  // Measure 5 — cloud-metadata hostname blocklist. Checked BEFORE DNS so the
  // cheapest metadata-exfil path (169.254.169.254 et al.) never reaches fetch.
  if (METADATA_HOSTNAMES.includes(hostname as (typeof METADATA_HOSTNAMES)[number])) {
    throw new IngestionError("ssrf-blocked-metadata");
  }

  // Measure 3 — DNS RESOLVE (resolve4/resolve6 work on Workers via DoH to
  // 1.1.1.1; see 07-RESEARCH.md L377-379). If both empty, the hostname is
  // unresolvable → fetch-failed (do not leak internal DNS state).
  const [v4, v6] = await Promise.all([
    dns.promises.resolve4(hostname).catch(() => [] as string[]),
    dns.promises.resolve6(hostname).catch(() => [] as string[]),
  ]);
  const allIps = [...v4, ...v6];
  if (allIps.length === 0) {
    throw new IngestionError("fetch-failed", "dns-unresolved");
  }

  // Measure 4 — validate EVERY resolved IP against PRIVATE_RANGES via the
  // ip-address library. ANY private IP refuses the fetch (do not fall back to
  // a public one — an attacker controlling DNS could rotate which IP we hit).
  for (const ip of allIps) {
    if (isPrivateIp(ip)) {
      throw new IngestionError("ssrf-blocked-private-ip");
    }
  }
  return allIps;
}

/**
 * safeFetchCore — the parameterized 9-measure SSRF-safe pipeline. Runs
 * scheme → metadata-hostname → DNS-resolve → ip-address deny-list →
 * pinning/timeout → manual-redirect-per-hop → content-length cap →
 * content-type gate → body read, then returns the profile-shaped result.
 * Throws IngestionError BEFORE any body read on validation failure (Measure
 * 7 — no upstream body leaks). Recurses through redirects, re-validating
 * DNS + IP on every hop (Measure 2) under the SAME profile. The `hopDepth`
 * parameter is internal; callers pass only the URL + profile.
 */
export async function safeFetchCore(
  rawUrl: string,
  profile: SafeFetchProfile,
  hopDepth = 0,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  // Measure 1 — SCHEME allowlist (http/https only; rejects file/gopher/data/
  // dict/ftp/smb). The URL constructor ALSO normalizes IPv4 encoding bypasses
  // (0x7f000001 / dword / octal → dotted-decimal), so hostname is canonical
  // before the metadata + DNS checks see it.
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new IngestionError("fetch-failed", "invalid-url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new IngestionError("ssrf-blocked-scheme");
  }

  // Measures 5+3+4 — metadata blocklist → resolve → deny-list (the shared
  // pre-fetch host validation above; observable behavior is identical).
  const allIps = await resolveValidatedHost(parsed.hostname);

  // Measure 3 (DNS pinning) + Measure 8 (timeout) + Measure 2 (manual redirect).
  // 07-01 spike A1 PASS: Workers fetch() honors cf.resolveOverride; we pin the
  // first validated IP so a DNS-rebinding attacker cannot TOCTOU us between
  // resolve and fetch. The Node unit-test fetch ignores the `cf` key.
  const pinnedIp = allIps[0];
  // Quick task 260908-ef5 — profile headers merge AFTER the User-Agent
  // literal. An absent `headers` field yields exactly today's single-header
  // shape, so the document profile's request headers are byte-identical
  // (the 19-vector e2e matrix pin holds untouched).
  // Issue #85 — an external signal (the shared article deadline) aborts the
  // request alongside the profile's own timeout. Absent, the signal is the
  // timeout alone, exactly as before.
  const timeout = AbortSignal.timeout(profile.timeoutMs);
  const fetchOptions: RequestInit & { cf?: { resolveOverride: string } } = {
    redirect: "manual",
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    // No cookies and no referrer, stated rather than assumed (server fetch
    // keeps no cookie jar and sends no Referer unless a profile adds one —
    // the image profile's article-origin Referer is a header, not this).
    credentials: "omit",
    referrerPolicy: "no-referrer",
    headers: {
      "User-Agent": "LemReader/2.0 (+https://reader.thelemina.dev/#/terms)",
      ...(profile.headers ?? {}),
    },
  };
  if (pinnedIp) {
    fetchOptions.cf = { resolveOverride: pinnedIp };
  }

  // A deadline already spent (e.g. while DNS resolved) sends no request.
  if (options.signal?.aborted === true) {
    throw new IngestionError("fetch-failed", "aborted");
  }
  const res = await fetch(rawUrl, fetchOptions as RequestInit);

  // Measure 2 — per-hop redirect re-validation. fetch(redirect: "manual")
  // returns the 3xx; we resolve the Location header and recurse through the
  // FULL pipeline (scheme + metadata + DNS + IP). Capped at MAX_REDIRECTS.
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    if (hopDepth >= MAX_REDIRECTS) {
      throw new IngestionError("fetch-failed", "redirect-loop");
    }
    const location = res.headers.get("location");
    if (!location) {
      throw new IngestionError("fetch-failed", "redirect-without-location");
    }
    // Resolve relative redirects against the response URL (RFC 7231 §7.1.2).
    const absoluteLocation = new URL(location, res.url).toString();
    return safeFetchCore(absoluteLocation, profile, hopDepth + 1, options);
  }

  // Measure 7+8 — size cap BEFORE the body read. Refuses huge responses
  // without ever reading the upstream body (T-7-12 — no body leak on refusal).
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > profile.maxBytes) {
    throw new IngestionError("response-too-large");
  }

  // Measure 12 — content-type gate, profile-parameterized. The document
  // profile passes ALLOWED_CONTENT_TYPES (only (text|application)/(xhtml+)html
  // is article-shaped); the image profile passes ["image/"] — advisory only,
  // the sniff in fetchImageAsset decides actual admission (D20-10: headers
  // lie; bytes do not). Quick task 260908-ef5 makes the advisory claim real:
  // substringAllowed keeps the existing substring test unchanged, while
  // opaqueAdmitted lets ONLY the exhaustive opaque set (empty /
  // application/octet-stream / binary/octet-stream) through when the profile
  // selects the "admit-opaque" mode — an absent field means "strict", so the
  // document profile's refusal behavior is byte-identical and the 19-vector
  // tests/e2e/ingestion/ssrf-matrix.spec.ts pin holds with zero edits.
  // Clearly-non-image declarations (text/html challenge pages,
  // application/json, text/plain, application/pdf) fail both arms under both
  // modes and keep the early calm pre-read refusal.
  const contentType = res.headers.get("content-type") ?? "";
  const substringAllowed = profile.allowedContentTypes.some((t) => contentType.includes(t));
  const opaqueAdmitted =
    profile.contentTypeGate === "admit-opaque" && isOpaqueContentType(contentType);
  if (!substringAllowed && !opaqueAdmitted) {
    throw new IngestionError("unsupported-content-type");
  }

  // All validation passed — read the body (the ONLY body read).
  if (profile.bodyKind === "bytes") {
    // Image profile (Phase 20): read bytes, then RE-CHECK the actual length —
    // the 12-04 discipline. The content-length header can lie, be absent, or
    // arrive chunked; bytes.byteLength is the truth. T-20-04 mitigation.
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > profile.maxBytes) {
      throw new IngestionError("response-too-large");
    }
    return { finalUrl: res.url, contentType, body: bytes };
  }
  if (profile.bodyKind === "json") {
    const bytes = await readCapped(res, profile.maxBytes);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
    } catch {
      throw new IngestionError("fetch-failed", "invalid-json");
    }
    return { finalUrl: res.url, contentType, body: parsed };
  }
  // Document profile — byte-stable with the pre-refactor single-profile path.
  const html = await res.text();
  return { finalUrl: res.url, contentType, body: html };
}

/** Read a response body with a running byte count, cancelling the stream
 * (and refusing response-too-large) as soon as it passes `maxBytes`. A
 * response with no stream body falls back to arrayBuffer + re-check. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const stream = res.body;
  if (stream === null || stream === undefined) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new IngestionError("response-too-large");
    return bytes;
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new IngestionError("response-too-large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * safeFetch — the SSRF-safe DOCUMENT fetcher (the document profile wrapper
 * over safeFetchCore). Observable behavior is byte-identical to the
 * pre-Phase-20 single-profile implementation (Pitfall 4): same constants
 * (ALLOWED_CONTENT_TYPES / REQUEST_TIMEOUT_MS / MAX_RESPONSE_BYTES), same
 * IngestionError reasons, same redirect recursion, same headers, text body.
 */
export async function safeFetch(rawUrl: string, hopDepth = 0): Promise<FetchedContent> {
  const result = await safeFetchCore(
    rawUrl,
    {
      allowedContentTypes: ALLOWED_CONTENT_TYPES,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
      bodyKind: "text",
    },
    hopDepth,
  );
  // Document profile invariant: the core returns a string body for "text".
  const html = result.body as string;
  const hash = await sha256Hex(html);
  return {
    html,
    finalUrl: result.finalUrl,
    contentType: result.contentType,
    hash,
  };
}

/**
 * safeFeedFetch — the SSRF-safe FEED fetcher (issue #121; the third
 * SafeFetchProfile over the ONE pipeline — never a fork, D20-12). Same 9
 * measures, same per-hop redirect re-validation, same pre-read
 * content-length cap and Measure-7 no-body-read-on-refusal guarantee; the
 * profile differs only in its constants: the XML-subtype content-type
 * allowlist (FEED_CONTENT_TYPES), FEED_TIMEOUT_MS, and FEED_MAX_BYTES,
 * reading text. The result is the raw XML string — parsing/admission is
 * server/parseFeed's job (headers lie; the parse decides the feed is real).
 */
export async function safeFeedFetch(rawUrl: string): Promise<SafeFetchResult> {
  return await safeFetchCore(rawUrl, {
    allowedContentTypes: FEED_CONTENT_TYPES,
    timeoutMs: FEED_TIMEOUT_MS,
    maxBytes: FEED_MAX_BYTES,
    bodyKind: "text",
  });
}

/**
 * safeJsonFetch — the SSRF-safe JSON LOOKUP fetcher (issue #85; provider
 * oEmbed lookups in the embed stage). The fourth SafeFetchProfile over the
 * ONE pipeline: same scheme/metadata/DNS/private-IP refusal, per-hop
 * redirect re-validation and IP pin; a JSON content-type gate, a short
 * per-request timeout, and a small byte cap enforced on Content-Length AND
 * while reading. `signal` is the article's shared media deadline. Returns
 * the parsed body — untrusted data the caller validates field by field.
 * Throws IngestionError like every profile; lookups catch and fall back.
 */
export async function safeJsonFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<unknown> {
  const result = await safeFetchCore(
    rawUrl,
    {
      allowedContentTypes: JSON_LOOKUP_CONTENT_TYPES,
      timeoutMs: JSON_LOOKUP_TIMEOUT_MS,
      maxBytes: JSON_LOOKUP_MAX_BYTES,
      bodyKind: "json",
      headers: { Accept: "application/json" },
    },
    0,
    options,
  );
  return result.body;
}
