// server/ingestGuard.ts
// Issue #157 — the abuse guard in front of POST /api/ingest. Every ingest can
// spend ~30 s of server time, and local-only readers add articles without an
// account, so the endpoint is protected by three checks that never put a
// login wall or a visible challenge in front of a reader:
//
//   1. ORIGIN — the request must come from the app's own page: an `Origin`
//      header whose host is the host the request was sent to, and (when the
//      browser sends it) `Sec-Fetch-Site: same-origin`. A script with no
//      Origin, or another site's page, is refused.
//   2. RATE LIMIT — per client (the platform-reported client IP), a sliding
//      window: INGEST_RATE_LIMITS below, and a separate FEED_RATE_LIMITS
//      allowance for Discover's feed lookups, documented in
//      docs/ingest-limits.md.
//   3. BOT CHECK — an injected verdict (Vercel BotID on the deployed
//      function, see api-src/ingest.ts). If the check itself errors the
//      request is let through: a misconfigured check must not lock every
//      reader out, and the origin and rate-limit guards still hold.
//
// Refusals are typed IngestionResponse envelopes (`request-unverified` or
// `rate-limited` + retryAfterSeconds) so the add-article flow shows calm copy
// that says when to try again — never a generic server error.
//
// The limiter is in memory, per function instance. It bounds a client that
// lands on one instance (Fluid Compute reuses instances across requests); the
// platform-wide limit is a Vercel WAF rule a person configures — see
// docs/ingest-limits.md.
import type { IngestionResponse } from "../src/ingestion/types";

/** One sliding-window rule: at most `limit` requests per `windowMs`. */
export interface RateRule {
  limit: number;
  windowMs: number;
}

/**
 * INGEST_RATE_LIMITS — per client, for everything except feed lookups (see
 * FEED_RATE_LIMITS). 30 a minute leaves room for a burst of adds; 300 an
 * hour is far beyond a reading habit but stops a steady drip of scripted
 * requests. Keep docs/ingest-limits.md in step.
 */
export const INGEST_RATE_LIMITS: readonly RateRule[] = [
  { limit: 30, windowMs: 60_000 },
  { limit: 300, windowMs: 60 * 60_000 },
];

/**
 * FEED_RATE_LIMITS — per client, for feed lookups only (Discover's
 * subscribe and refresh, sent with `x-ingest-kind: feed`). Opening Discover
 * refreshes every subscription, so feed lookups get their own allowance and
 * never spend the reader's adds. A feed lookup is one bounded fetch and
 * parse (no extraction), so the allowance is larger. 120 a minute covers
 * opening Discover with 120 subscriptions; 1200 an hour stops a scripted
 * drip. Keep docs/ingest-limits.md in step.
 */
export const FEED_RATE_LIMITS: readonly RateRule[] = [
  { limit: 120, windowMs: 60_000 },
  { limit: 1200, windowMs: 60 * 60_000 },
];

/**
 * UPLOAD_RATE_LIMITS — per client, for upload tokens (POST /api/ingest-upload,
 * ADR 0026). Each token lets its holder store one file, up to 100 MB, for up
 * to a day, so the allowance is tighter than for adds. Only a PDF or EPUB over
 * about 3 MB needs one; 10 a minute and 30 an hour still fits adding a shelf
 * of books. Keep docs/ingest-limits.md in step.
 */
export const UPLOAD_RATE_LIMITS: readonly RateRule[] = [
  { limit: 10, windowMs: 60_000 },
  { limit: 30, windowMs: 60 * 60_000 },
];

/** Which allowance a request counts against. */
export type IngestBucket = "add" | "feed";

/** The bucket a request names; anything but `x-ingest-kind: feed` is an add. */
export function ingestBucketOf(request: Request): IngestBucket {
  return request.headers.get("x-ingest-kind")?.trim().toLowerCase() === "feed" ? "feed" : "add";
}

/**
 * bodyFitsBucket — checked once the body is parsed. A request that spent the
 * feed allowance must be a feed lookup and nothing else, so the header cannot
 * buy extra article adds. An add may carry any body (the schema decides).
 */
export function bodyFitsBucket(bucket: IngestBucket, body: unknown): boolean {
  if (bucket === "add") return true;
  if (typeof body !== "object" || body === null) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === "feedUrl";
}

/** One limiter per bucket. */
export type IngestLimiters = Record<IngestBucket, RateLimiter>;

export function createIngestLimiters(): IngestLimiters {
  return { add: createRateLimiter(INGEST_RATE_LIMITS), feed: createRateLimiter(FEED_RATE_LIMITS) };
}

/** How many clients the in-memory limiter tracks before evicting the oldest. */
const MAX_TRACKED_CLIENTS = 10_000;

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Record one request for `key` at `now`, or refuse it if a rule is full. */
  take(key: string, now: number): RateDecision;
}

export function createRateLimiter(rules: readonly RateRule[] = INGEST_RATE_LIMITS): RateLimiter {
  const longestWindow = Math.max(...rules.map((r) => r.windowMs));
  // key → ascending request timestamps within the longest window.
  const seen = new Map<string, number[]>();

  return {
    take(key, now) {
      const stamps = (seen.get(key) ?? []).filter((t) => t > now - longestWindow);
      let retryAfterMs = 0;
      for (const rule of rules) {
        const inWindow = stamps.filter((t) => t > now - rule.windowMs);
        if (inWindow.length >= rule.limit) {
          // The slot frees when the oldest request that fills the rule ages out.
          const freesAt = inWindow[inWindow.length - rule.limit]! + rule.windowMs;
          retryAfterMs = Math.max(retryAfterMs, freesAt - now);
        }
      }
      if (retryAfterMs > 0) {
        seen.set(key, stamps);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }
      stamps.push(now);
      seen.delete(key); // re-insert so Map order tracks recency
      seen.set(key, stamps);
      if (seen.size > MAX_TRACKED_CLIENTS) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      return { ok: true };
    },
  };
}

export interface BotVerdict {
  isBot: boolean;
}

export interface IngestGuardDeps {
  limiters: IngestLimiters;
  now: () => number;
  /** The bot verdict for this request; may throw (then the request passes). */
  botCheck: (request: Request) => Promise<BotVerdict>;
}

export interface IngestRefusal {
  status: number;
  headers: Record<string, string>;
  body: IngestionResponse;
}

function hostOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
}

/** Is this the app's own page calling its own endpoint? */
export function isSameOrigin(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return false;
  const originHost = hostOf(request.headers.get("origin"));
  if (originHost === null) return false;
  const requestHosts = [
    request.headers.get("x-forwarded-host"),
    request.headers.get("host"),
    hostOf(request.url),
  ]
    .filter((h): h is string => typeof h === "string" && h.length > 0)
    .map((h) => h.trim().toLowerCase());
  return requestHosts.includes(originHost);
}

/**
 * The client a request counts against. On Vercel `x-real-ip` and
 * `x-forwarded-for` are set by the platform (client values are overwritten).
 */
export function clientKey(request: Request): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  // Honest drop: with no client IP every such request shares ONE bucket, so
  // they can refuse each other. Vercel always sets x-real-ip on the deployed
  // function, so this only happens off-platform; one shared bucket fails
  // closed there instead of handing each IP-less request a fresh allowance.
  return forwarded || "unknown-client";
}

const unverified: IngestRefusal = {
  status: 403,
  headers: {},
  body: { ok: false, reason: "request-unverified" },
};

/** The origin check, then the client's allowance; null when both pass. */
function checkOriginAndRate(
  request: Request,
  limiter: RateLimiter,
  now: number,
): IngestRefusal | null {
  if (!isSameOrigin(request)) return unverified;
  const decision = limiter.take(clientKey(request), now);
  if (decision.ok) return null;
  return {
    status: 429,
    headers: { "retry-after": String(decision.retryAfterSeconds) },
    body: { ok: false, reason: "rate-limited", retryAfterSeconds: decision.retryAfterSeconds },
  };
}

/**
 * guardUploadRequest — the guard in front of the upload-token route: the
 * origin check and UPLOAD_RATE_LIMITS. No bot check here: the file is only
 * ever read through /api/ingest, which runs it.
 */
export function guardUploadRequest(
  request: Request,
  deps: { limiter: RateLimiter; now: () => number },
): IngestRefusal | null {
  return checkOriginAndRate(request, deps.limiter, deps.now());
}

/**
 * guardIngestRequest — null when the request may proceed to ingest, or the
 * typed refusal to send. Cheapest check first; a cross-site request never
 * spends the client's allowance or a bot-check call.
 */
export async function guardIngestRequest(
  request: Request,
  deps: IngestGuardDeps,
): Promise<IngestRefusal | null> {
  const refusal = checkOriginAndRate(request, deps.limiters[ingestBucketOf(request)], deps.now());
  if (refusal) return refusal;

  let verdict: BotVerdict;
  try {
    verdict = await deps.botCheck(request);
  } catch (e) {
    console.error("[ingest] bot check unavailable; request allowed", e);
    return null;
  }
  return verdict.isBot ? unverified : null;
}
