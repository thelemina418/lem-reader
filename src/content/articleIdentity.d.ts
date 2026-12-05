/**
 * cleanArticleUrl — the canonical form of an article address: lowercase host
 * (IDN → punycode via URL), default port dropped, fragment dropped, tracking
 * params dropped, remaining params sorted by key. Two addresses are the same
 * article address exactly when their cleaned forms are equal.
 */
export declare function cleanArticleUrl(url: string): URL;
/** cleanArticleUrl as a string, or null when the input is not a URL. */
export declare function cleanArticleUrlString(url: string): string | null;
/** queryAddressId — the one home of the `<humanish>-q-<hash>` format.
 * `addressHash` is addressHash()'s value for the cleaned address. */
export declare function queryAddressId(humanish: string, addressHash: string): string;
/**
 * preQueryHashId — the id the pre-#143 scheme minted for the same address
 * as `id`, plus the address hash `id` carries; null when `id` has no query
 * suffix (its scheme never changed). Before #143 the query never reached
 * the id, so the old id is the new id minus its suffix. Several addresses
 * shared that old id, so it is only a CANDIDATE: a row holding it is the
 * same article only when one of its addresses hashes to `addressHash`.
 */
export declare function preQueryHashId(id: string): {
    oldId: string;
    addressHash: string;
} | null;
/**
 * isAddressOf — whether `url`, once cleaned, is the address whose hash is
 * `expectedHash`. A URL that does not parse is no address (false).
 */
export declare function isAddressOf(url: string, expectedHash: string): Promise<boolean>;
