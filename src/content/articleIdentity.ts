// src/content/articleIdentity.ts
// Issue #143 — the pure URL-identity rules shared by the server's slugifyUrl
// (which mints url article ids) and the client's dedupe-refuse (which must
// recognise rows minted under the pre-#143 id scheme). No I/O, no crypto:
// importable from both sides of the ingest boundary.

/** Known tracking / marketing params stripped before identity derivation so
 * one article's marketing variants share one id (FEATURES.md Anti-Feature:
 * "URL-normalize before de-dup"). */
const TRACKING_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "mc_cid",
  "mc_eid",
];

/**
 * cleanArticleUrl — the canonical form of an article address: lowercase host
 * (IDN → punycode via URL), default port dropped, fragment dropped, tracking
 * params dropped, remaining params sorted by key. Two addresses are the same
 * article address exactly when their cleaned forms are equal.
 */
export function cleanArticleUrl(url: string): URL {
  const parsed = new URL(url);
  parsed.hostname = parsed.hostname.toLowerCase();
  if (
    (parsed.protocol === "http:" && parsed.port === "80") ||
    (parsed.protocol === "https:" && parsed.port === "443")
  ) {
    parsed.port = "";
  }
  parsed.hash = "";
  for (const key of TRACKING_PARAMS) {
    parsed.searchParams.delete(key);
  }
  // Stable sort by key only: repeated keys keep their relative order, which
  // is meaningful (?tag=a&tag=b is not ?tag=b&tag=a).
  const sorted = Array.from(parsed.searchParams.entries()).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  parsed.search = "";
  for (const [k, v] of sorted) {
    parsed.searchParams.append(k, v);
  }
  return parsed;
}

/** cleanArticleUrl as a string, or null when the input is not a URL. */
export function cleanArticleUrlString(url: string): string | null {
  try {
    return cleanArticleUrl(url).toString();
  } catch {
    return null;
  }
}

/** The suffix a query-bearing address's id carries: `-q-<12 hex>`, a
 * SHA-256 prefix of the cleaned URL (issue #143). */
export const QUERY_ID_SUFFIX = /-q-[a-f0-9]{12}$/;

/**
 * preQueryHashId — the id the pre-#143 scheme minted for the same address
 * as `id`, or null when `id` carries no query suffix (its scheme never
 * changed). Before #143 the query never reached the id, so the old id is
 * the new id minus its suffix. The result is only a CANDIDATE: under the old
 * scheme several addresses shared it, so callers must confirm the row's
 * address before treating it as the same article.
 */
export function preQueryHashId(id: string): string | null {
  return QUERY_ID_SUFFIX.test(id) ? id.replace(QUERY_ID_SUFFIX, "") : null;
}
