// server/limits.ts
// Plan 07-03 Task 1 — the locked resource-cap constants every Wave-2+ server
// module imports. Values come from 07-RESEARCH.md §Timeout / Size-Cap Exact
// Numbers L612-620 and 07-CONTEXT.md `<decisions>` L43-49 (the human-locked
// resource caps). The PRIVATE_RANGES deny-list is the OWASP SSRF Cheat Sheet
// Case 2 minimum (CITED: 07-RESEARCH.md L401-406); the ip-address library
// checks resolved IPs against these CIDRs.
//
// This module is platform-agnostic /server code (D7-05 adapter boundary) — no
// /functions dependency, portable to any runtime.

/** Fetch timeout (AbortSignal.timeout cap). CONTEXT.md "~30s"; Workers CPU
 * limit is 30s on most plans. Generous enough for slow publishers; tight
 * enough to prevent the fetcher being weaponized as a DoS amplifier. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Maximum response body size. A real article HTML is 100KB–2MB; 5MB caps
 * pathological pages without rejecting legitimate long-form. Checked against
 * the Content-Length header BEFORE res.text() (Measure 7 — no body leak on
 * refusal). */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Redirect cap. OWASP recommends 3–5; 5 covers legitimate redirect chains
 * (e.g. medium.com → cdn) without enabling redirect-loops. Each hop is
 * re-validated through the full safeFetch pipeline (Measure 2). */
export const MAX_REDIRECTS = 5;

/** Content-type allowlist. CONTEXT.md lock. Only (text|application)/(xhtml+)html
 * is accepted; application/pdf, image/*, text/plain etc. are refused at the
 * boundary (Measure 12). */
export const ALLOWED_CONTENT_TYPES = ["text/html", "application/xhtml+xml"];

/** Private / reserved IP ranges — the OWASP SSRF Cheat Sheet Case 2 deny-list
 * minimum. The ip-address library's Address4/Address6.isInSubnet checks every
 * resolved IP against these CIDRs (Measure 4). Covers:
 *   - 10/8, 172.16/12, 192.168/16 (RFC 1918 private)
 *   - 169.254/16 (link-local + cloud-metadata)
 *   - 127/8 (loopback)
 *   - 0/8 (this-network)
 *   - 100.64/10 (CGNAT — RFC 6598)
 *   - 224/4 (multicast)
 *   - ::1/128, fc00::/7, fe80::/10, ff00::/8 (IPv6 reserved scopes)
 * CITED: 07-RESEARCH.md §SSRF Guard Implementation L401-406. */
export const PRIVATE_RANGES = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "127.0.0.0/8",
  "0.0.0.0/8",
  "100.64.0.0/10",
  "224.0.0.0/4",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
] as const;

/** Cloud-metadata hostnames — the explicit blocklist (Measure 5). AWS/GCP/Azure
 * metadata endpoints serve credentials to anyone who can reach them; blocking
 * the hostname BEFORE DNS resolution closes the cheapest SSRF exfil path.
 * CITED: 07-RESEARCH.md §SSRF Guard Implementation L407. */
export const METADATA_HOSTNAMES = [
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.amazonaws.com",
] as const;

/** The largest serialized ingest response a host may return. Vercel refuses
 * a function response over 4.5MB, which the client could only show as the
 * generic error; the Vercel adapter refuses a larger result with the
 * request's own `*-too-large` reason instead (ADR 0026). Headroom under
 * 4.5MB for headers. */
export const MAX_FUNCTION_RESPONSE_BYTES = 4_400_000;

// ── Phase 11 — PDF intake resource caps (Plan 11-01 Task 2; T-11-01 DoS) ─────
// Values from 11-PATTERNS.md §server/limits.ts + the planner resolutions of
// 11-RESEARCH Open Question 2 (timeout mirrors REQUEST_TIMEOUT_MS) and the
// ARCHITECTURE.md L781 "16 MB" mislabel correction (State of the Art).

// The decoded-byte cap lives in src/ingestion/types.ts (PDF_MAX_BYTES) because
// the /src→/server import direction is forbidden — the client picker needs the
// same constant. Imported + re-exported here so server modules import every cap
// from ONE module (server/limits.ts), per the Wave-2+ convention above.
import { PDF_MAX_BYTES } from "../src/ingestion/types";
export { PDF_MAX_BYTES };

/** Maximum page count of an admitted PDF (T-11-01 DoS cap). Raised from 500
 * to 1500 when a real 1,020-page history (4.7MB, text layer intact) was
 * refused: it converts in ~12.5s to a ~2.7MB response. 1500 still bounds
 * extraction work, and keeps a typical book's response under Vercel's 4.5MB
 * response-body cap (a denser book over it refuses with `pdf-too-large` via
 * MAX_FUNCTION_RESPONSE_BYTES rather than failing). A document over this refuses with `pdf-too-large`
 * BEFORE parsing begins. */
export const PDF_MAX_PAGES = 1500;

/** PDF extraction timeout. Originally 30s to mirror REQUEST_TIMEOUT_MS and the
 * Workers CPU limit; production now runs on Vercel Node functions (300s
 * default duration), and a book near PDF_MAX_PAGES needs more than 30s on a
 * cold, shared function CPU (the 1,020-page reference book takes ~12.5s on a
 * fast dev machine). 120s leaves that headroom while still refusing a
 * pathological document well inside the function's own limit. */
export const PDF_EXTRACTION_TIMEOUT_MS = 120_000;

/** MAX_IMAGE_PIXELS — the pdf.js image-decompression bomb cap. PROVENANCE
 * CORRECTION: this is TOTAL PIXELS (width×height ≈ 16 megapixels), NOT bytes —
 * correcting the ARCHITECTURE.md L781 "16 MB" label per 11-RESEARCH.md §State
 * of the Art. A modest pixel count decompresses to enormous byte counts (the
 * classic zip-bomb analog: a tiny PNG declaring a 65,000×65,000 canvas); the
 * pdf.js `EvaluatorOptions.maxImagePixels` option counts PIXELS, and 16,777,216
 * (4096×4096) is its default ceiling — re-stated here explicitly so the cap is
 * auditable alongside every other server limit. */
export const MAX_IMAGE_PIXELS = 16_777_216;

// ── Phase 12 — EPUB intake resource caps (Plan 12-01 Task 2; T-12-01 DoS) ─────
// Values from 12-PATTERNS.md §dev-server/ingest-middleware.ts + server/limits.ts
// and the planner resolutions of 12-RESEARCH assumption A2 (caps mirror the
// PDF precedent) + Pitfall 2 (transport cap derives from the max of both).

// The EPUB decoded-byte cap lives in src/ingestion/types.ts (EPUB_MAX_BYTES)
// for the same /src→/server import-direction reason as PDF_MAX_BYTES above —
// the client picker needs the same constant. Imported + re-exported here so
// server modules keep importing every cap from ONE module.
import { EPUB_MAX_BYTES } from "../src/ingestion/types";
export { EPUB_MAX_BYTES };

/** Maximum chapter (article) count of an admitted EPUB (assumption A2 sanity
 * ceiling; T-12-01 DoS cap). A real book never approaches 1000 chapters; an
 * EPUB whose TOC/spine derives more refuses with `epub-too-large` before
 * per-chapter work begins. */
export const EPUB_MAX_CHAPTERS = 1000;

/** EPUB extraction timeout (AbortSignal cap) — mirrors REQUEST_TIMEOUT_MS and
 * PDF_EXTRACTION_TIMEOUT_MS above: the EPUB unzip + XML parse + per-chapter
 * sanitize/walk is CPU-bound, so the same wall-clock generosity/tightness
 * tradeoff applies (12-RESEARCH Open Question 2's PDF resolution, EPUB
 * edition). */
export const EPUB_EXTRACTION_TIMEOUT_MS = 30_000;

/** Per-entry decompressed bomb cap for EPUB archive entries (T-12-01). A
 * single XHTML document over 64MB inside a ≤10MB zip is pathological; this
 * is the Phase 9 MAX_ENTRY_ORIGINAL_SIZE discipline (fflate filter skips
 * over-cap entries BEFORE inflation — over-cap entries are never inflated)
 * at an EPUB-appropriate constant. Enforced in 12-02's epubToBooks. */
export const EPUB_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** Maximum raw JSON body size accepted by the ingest middleware for the
 * binary upload paths. The request carries base64-in-JSON (~33% inflation
 * over the decoded cap) plus JSON envelope overhead (keys, filename, quotes)
 * — Pitfall 7 of 11-RESEARCH.md + Pitfall 2 of 12-RESEARCH.md: the
 * middleware must refuse on `content-length` BEFORE readBody accumulates,
 * and this is the number it checks against. Derived from the LARGER of the
 * two decoded caps so whichever format diverges upward stays admissible —
 * numerically identical today (equal 10MB caps) but structurally correct
 * for future divergence. The +2048 slack absorbs the envelope; the
 * Math.ceil rounds the 4/3 base64 ratio up so a maximum-size valid upload
 * is never refused by the transport guard. */
export const MAX_INGEST_BODY_BYTES =
  Math.ceil((Math.max(PDF_MAX_BYTES, EPUB_MAX_BYTES) * 4) / 3) + 2048;

// ── Phase 20 — image asset caps (Plan 20-01 Task 1; IMG-02) ──────────────────
// The eight shared image caps live in src/ingestion/types.ts for the same
// /src→/server import-direction reason as PDF_MAX_BYTES/EPUB_MAX_BYTES above —
// the client asset surfaces need the same constants. Imported + re-exported
// here so server modules keep importing every cap from ONE module (the
// three-enforcement-point pattern). MAX_ASSET_PIXELS deliberately equals the
// MAX_IMAGE_PIXELS pdf.js cap above — one auditable bomb-cap family.
import {
  MAX_ASSET_BYTES,
  MAX_ASSET_PIXELS,
  ASSET_FETCH_TIMEOUT_MS,
  ASSET_STAGE_DEADLINE_MS,
  ASSET_FETCH_CONCURRENCY,
  MAX_FIGURES_PER_ARTICLE,
  MAX_ARTICLE_ASSET_BYTES,
  MAX_ASSET_RESPONSE_BYTES,
} from "../src/ingestion/types";
export {
  MAX_ASSET_BYTES,
  MAX_ASSET_PIXELS,
  ASSET_FETCH_TIMEOUT_MS,
  ASSET_STAGE_DEADLINE_MS,
  ASSET_FETCH_CONCURRENCY,
  MAX_FIGURES_PER_ARTICLE,
  MAX_ARTICLE_ASSET_BYTES,
  MAX_ASSET_RESPONSE_BYTES,
};

// ── Transcript intake caps (issue #35; decision source #27 / ADR 0002) ───────
// Per-call guards for the InnerTube transcript client (server/
// youtubeTranscript.ts), following the existing limits conventions: each
// value mirrors the document-fetch discipline (REQUEST_TIMEOUT_MS /
// MAX_RESPONSE_BYTES) at a per-call granularity — every outbound call
// (player POST, next POST, signed caption GET) is bounded individually.

/** Transcript fetch timeout (AbortSignal cap) — mirrors REQUEST_TIMEOUT_MS
 * ("~30s per call", issue #35): Workers CPU limit is 30s on most plans and
 * each of the client's calls is an independent network round-trip, so the
 * same wall-clock generosity/tightness tradeoff applies. */
export const TRANSCRIPT_TIMEOUT_MS = 30_000;

/** Maximum response body size per transcript-client call — mirrors
 * MAX_RESPONSE_BYTES (5MB). A player response runs ~250KB, a WEB `next`
 * response ~1-2MB; the ANDROID `next` variant measured 14MB live on
 * 2026-09-16, which is exactly the pathological shape this cap refuses. */
export const TRANSCRIPT_MAX_BYTES = 5 * 1024 * 1024;

// ── Feed intake caps (issue #121 — the Discover subscription candidate) ─────
// The bounded-XML discipline applied to RSS/Atom: the fetch profile mirrors
// the document-fetch constants; the XML/item bounds live in
// src/content/schema.ts (MAX_FEED_ITEMS / MAX_FEED_TEXT_CHARS — the record
// schemas enforce them at every read) and are imported + re-exported here
// so server modules keep importing every cap from ONE module (the
// PDF_MAX_BYTES three-enforcement-point pattern).

// The record-level feed bounds live in src/content/schema.ts for the same
// /src→/server import-direction reason as PDF_MAX_BYTES above. Imported +
// re-exported here so server/parseFeed imports every cap from ONE module.
import { MAX_FEED_ITEMS, MAX_FEED_TEXT_CHARS } from "../src/content/schema";
export { MAX_FEED_ITEMS, MAX_FEED_TEXT_CHARS };

/** Feed fetch timeout (AbortSignal cap) — mirrors REQUEST_TIMEOUT_MS: a
 * feed is one network round-trip like a document fetch, so the same
 * generosity/tightness tradeoff applies. */
export const FEED_TIMEOUT_MS = 30_000;

/** Maximum feed response body size — mirrors MAX_RESPONSE_BYTES (5MB).
 * Real feeds run 10KB–1MB (bounded preview windows); 5MB caps pathological
 * XML without rejecting legitimate feeds. Checked against Content-Length
 * BEFORE the body read (Measure 7 — no body leak on refusal). */
export const FEED_MAX_BYTES = 5 * 1024 * 1024;

/** Content-type allowlist for the feed fetch profile — ANY XML subtype.
 * Substring-matched against the declared header (the SafeFetchProfile
 * contract): `+xml` covers application/rss+xml, application/atom+xml, and
 * every other RFC 3023 XML subtype registration; the two plain
 * registrations (`application/xml`, `text/xml`) are listed explicitly since
 * neither contains the `+xml` suffix. HTML challenge pages, JSON, and
 * octet-stream refuse pre-read (the Discover surface carries the feed-aware
 * copy). */
export const FEED_CONTENT_TYPES = ["+xml", "application/xml", "text/xml"];

// ── Embed stage — provider lookups (spec #81 / issue #85) ──────────────────

/** Per-lookup timeout for a provider's oEmbed JSON. Short on purpose: a
 * lookup is an optional enrichment, and the embed stage shares the article's
 * media deadline with the asset stage. */
export const JSON_LOOKUP_TIMEOUT_MS = 5_000;

/** Byte cap on a provider's oEmbed JSON. Real responses run 0.5–4KB (the
 * X/Mastodon `html` field is the largest); 64KB refuses anything else.
 * Enforced on Content-Length AND while reading, so a chunked response with
 * no Content-Length is cut off once it passes the cap. */
export const JSON_LOOKUP_MAX_BYTES = 64 * 1024;

/** Content-type allowlist for the JSON lookup profile (substring-matched):
 * `application/json` plus every `+json` subtype (`application/json+oembed`
 * is what some oEmbed providers declare). */
export const JSON_LOOKUP_CONTENT_TYPES = ["application/json", "+json"];

/** At most this many provider lookups per article; past it, remaining cards
 * keep what the page's own markup made them. */
export const MAX_EMBED_LOOKUPS_PER_ARTICLE = 50;

/** Lookups run this many at a time. */
export const EMBED_LOOKUP_CONCURRENCY = 4;

/** The embed stage's share of the article's media deadline (the one
 * deadline the embed and asset stages run under — ASSET_STAGE_DEADLINE_MS
 * overall). The embed stage stops by this point, aborting lookups still in
 * flight, so the asset stage always keeps the rest of the deadline. */
export const EMBED_STAGE_SHARE_MS = 15_000;
