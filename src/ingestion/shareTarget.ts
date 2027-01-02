// Issue #160 — Web Share Target. The manifest's share_target sends a GET to
// the app root with these query parameters (GET, not POST, so a share works
// without a service worker). The app reads the landing's query string once
// on mount, removes the share parameters from the address bar, and hands a
// usable link to the ordinary Add dialog — the same ingest guards and
// refusal copy as a pasted link.

/** The manifest's share_target.params: share field → query parameter. */
export const SHARE_PARAMS = {
  title: "share-title",
  text: "share-text",
  url: "share-url",
} as const;

/** What a landing's query string says about a share. */
export type SharedLink =
  /** Not a share landing: no share parameter is present. */
  | { kind: "none" }
  /** A share carrying a usable http(s) link. */
  | { kind: "url"; url: string }
  /** A share with no usable link (text only, or a non-web scheme). */
  | { kind: "no-url" };

const SHARE_KEYS = Object.values(SHARE_PARAMS);

// Punctuation that ends a sentence around a link in shared text
// ("Read this: https://example.com/a."). Closing brackets are handled apart.
const TRAILING_PUNCTUATION = /[.,;:!?'"]$/;

const BRACKET_PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * The link without the punctuation around it. A closing bracket is stripped
 * only when it is unbalanced within the link, so "(https://example.com/a)"
 * loses its ")" but "https://en.wikipedia.org/wiki/Foo_(bar)" keeps it.
 */
function trimTrailing(link: string): string {
  let trimmed = link;
  for (;;) {
    const last = trimmed.slice(-1);
    const open = BRACKET_PAIRS[last];
    if (open !== undefined) {
      if (count(trimmed, last) <= count(trimmed, open)) return trimmed;
    } else if (!TRAILING_PUNCTUATION.test(last)) {
      return trimmed;
    }
    trimmed = trimmed.slice(0, -1);
  }
}

/** The value as an http(s) URL, or null. */
function webUrl(candidate: string): string | null {
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? candidate : null;
  } catch {
    return null;
  }
}

/** The first http(s) link inside free text, or null. */
function firstLinkIn(text: string): string | null {
  for (const token of text.split(/\s+/)) {
    const start = token.search(/https?:\/\//i);
    if (start === -1) continue;
    const found = webUrl(trimTrailing(token.slice(start)));
    if (found !== null) return found;
  }
  return null;
}

/**
 * readSharedLink — the url field first, then the first link in the text,
 * then in the title (Android apps often put the link in text). Only the
 * link is kept: the shared title and the rest of the text are dropped on
 * purpose, because ingest takes the article's own title from the page.
 */
export function readSharedLink(search: string): SharedLink {
  const params = new URLSearchParams(search);
  if (!SHARE_KEYS.some((key) => params.has(key))) return { kind: "none" };
  const url = webUrl((params.get(SHARE_PARAMS.url) ?? "").trim());
  const found =
    url ??
    firstLinkIn(params.get(SHARE_PARAMS.text) ?? "") ??
    firstLinkIn(params.get(SHARE_PARAMS.title) ?? "");
  return found === null ? { kind: "no-url" } : { kind: "url", url: found };
}

/** The current address with the share parameters removed (for replaceState). */
export function sharedLinkCleanUrl(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  for (const key of SHARE_KEYS) params.delete(key);
  const rest = params.toString();
  return `${pathname}${rest === "" ? "" : `?${rest}`}${hash}`;
}

/** The calm landing copy when a share carries no usable link. */
export const SHARE_NO_URL_NOTICE =
  "Nothing was added. The shared item had no web address. To add an article, share its link or use Add to Library.";
