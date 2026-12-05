// src/content/articleIdentity.ts
// Issue #143 — the pure URL-identity rules shared by the server's slugifyUrl
// (which mints url article ids) and the client's dedupe-refuse (which must
// recognise rows minted under the pre-#143 id scheme). No I/O; hashing uses
// Web Crypto, which both Node 22 and the browser provide. Decision record:
// docs/adr/0021-query-addresses-get-a-hashed-article-id.md.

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

/** The suffix a query address's id carries: `-q-<12 hex>`, a SHA-256
 * prefix of its cleaned address (issue #143). */
const QUERY_ID_SUFFIX = /-q-([a-f0-9]{12})$/;

/** queryAddressId — the one home of the `<humanish>-q-<hash>` format.
 * `addressHash` is addressHash()'s value for the cleaned address. */
export function queryAddressId(humanish: string, addressHash: string): string {
  return `${humanish}-q-${addressHash}`;
}

/** addressHash — the 12-hex SHA-256 prefix of a cleaned address string. */
async function addressHash(cleanedUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cleanedUrl));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

/**
 * preQueryHashId — the id the pre-#143 scheme minted for the same address
 * as `id`, plus the address hash `id` carries; null when `id` has no query
 * suffix (its scheme never changed). Before #143 the query never reached
 * the id, so the old id is the new id minus its suffix. Several addresses
 * shared that old id, so it is only a CANDIDATE: a row holding it is the
 * same article only when one of its addresses hashes to `addressHash`.
 */
export function preQueryHashId(id: string): { oldId: string; addressHash: string } | null {
  const match = QUERY_ID_SUFFIX.exec(id);
  if (!match) return null;
  return { oldId: id.slice(0, match.index), addressHash: match[1]! };
}

/**
 * isAddressOf — whether `url`, once cleaned, is the address whose hash is
 * `expectedHash`. A URL that does not parse is no address (false).
 */
export async function isAddressOf(url: string, expectedHash: string): Promise<boolean> {
  const cleaned = cleanArticleUrlString(url);
  return cleaned !== null && (await addressHash(cleaned)) === expectedHash;
}
