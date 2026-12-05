// server/slugify.ts
// Plan 07-03 Task 2 — D7-07 canonical-URL → slug identity. Implements the
// normalization rules from 07-RESEARCH.md §Slug Algorithm L488-527:
//   - IDN/punycode (URL.hostname yields xn--... for non-ASCII automatically)
//   - lowercase hostname
//   - strip default ports (:80 http, :443 https)
//   - strip fragment (#...)
//   - strip known tracking query params (utm_*/fbclid/gclid/ref/mc_cid/mc_eid)
//   - sort remaining query params alphabetically (?b=2&a=1 == ?a=1&b=2)
//   (the cleaning rules live in src/content/articleIdentity.ts, shared with
//   the client's dedupe-refuse)
//   - hash fallback (`u-<shorthash>`) when the humanish slug exceeds 80 chars
//     or violates the ArticleSchema.id `/^[a-z0-9-]+$/` regex
//
// Collision handling (D7-07, issue #143): two URLs share an id ONLY if they
// clean to the same canonical URL (= re-ingest, refused with "already in your
// library"). The humanish slug is built from host + path alone, so an address
// whose cleaned URL keeps a query gets `<humanish>-q-<12 hex>` — a SHA-256
// prefix of the cleaned URL — and /post?id=1, /post?id=2 and /post stay
// distinct. Query-less addresses keep the id they always had. Rows minted
// before #143 for query addresses carry the bare humanish id; addToLibrary
// recognises them on re-add (preQueryHashId) instead of migrating ids
// (docs/adr/0021-query-addresses-get-a-hashed-article-id.md).
//
// Known residuals (ADR 0021): the humanish slug folds `.`/`_`/`/` to `-` and
// lowercases the path, so e.g. /a.b and /a-b still share an id; and a
// pre-#143 row saved from /post?id=1 holds `example-com-post`, so adding the
// plain /post later is refused against it. Fixing either would re-key
// existing rows, so both are outside #143's scope.
//
// This module is platform-agnostic /server code (D7-05 adapter boundary).
import { createHash } from "node:crypto";
import { cleanArticleUrl, queryAddressId } from "../src/content/articleIdentity";
/** Maximum humanish-slug length. URLs whose humanish slug exceeds this fall
 * back to the hash form (RESEARCH.md L511). */
const MAX_SLUG_LENGTH = 80;
/** The ArticleSchema.id regex — every slug MUST satisfy this (single source
 * of truth mirrors src/content/schema.ts L227). */
const SLUG_REGEX = /^[a-z0-9-]+$/;
/**
 * slugifyUrl — canonical-URL → stable ASCII slug. The slug is the article's
 * durable identity (D7-07 save-once-read-forever dedupe key). Pure function;
 * no I/O except the deterministic node:crypto SHA-256 fallback.
 */
export function slugifyUrl(canonicalUrl) {
    // 1-5. Lowercase host, strip default port / fragment / tracking params,
    //      sort the remaining params (src/content/articleIdentity.ts).
    const parsed = cleanArticleUrl(canonicalUrl);
    // 6. Build the canonical cleaned URL string.
    const cleanedUrl = parsed.toString();
    const shorthash = createHash("sha256").update(cleanedUrl).digest("hex").slice(0, 12);
    // 7. Build a humanish slug: hostname (dots → hyphens) + path (slashes/dots/
    //    underscores → hyphens), lowercased, collapsed hyphens.
    const hostPart = parsed.hostname.replace(/\./g, "-");
    const pathPart = parsed.pathname
        .replace(/^\/+|\/+$/g, "") // strip leading/trailing slashes
        .replace(/[./_]+/g, "-") // slashes/dots/underscores → hyphen
        .replace(/-+/g, "-"); // collapse runs
    const humanish = (pathPart ? `${hostPart}-${pathPart}` : hostPart).toLowerCase();
    // 8. If the humanish slug satisfies the id regex AND fits the length cap,
    //    ship it — with the query hash when meaningful params remain (issue
    //    #143: the humanish slug never sees the query). The cap applies to the
    //    humanish part only, so the pre-#143 id stays recoverable by stripping
    //    the suffix (preQueryHashId).
    if (SLUG_REGEX.test(humanish) && humanish.length <= MAX_SLUG_LENGTH) {
        return parsed.search ? queryAddressId(humanish, shorthash) : humanish;
    }
    // 9. Hash fallback — `u-<12-char sha256 prefix>` of the cleaned URL (query
    //    included) when the humanish slug violates the regex/length.
    return `u-${shorthash}`;
}
