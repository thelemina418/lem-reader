// Spec #68 / #69 / #71 — the ONE "same text as before?" check.
//
// Every stored record that addresses the article's text by coordinates — a
// reading position (and the position table's key), a highlight, the
// work-structure snapshot, pagination's trusted scope, an imported row —
// carries the text stamp it was saved against. It is trusted directly only
// when that stamp matches the article being shown; otherwise the caller
// falls back to re-matching by quote (the existing cross-revision path).
//
// The stamp is the original's monotonic ingest revision (D-06) plus, since
// #71, a fingerprint of the applied corrections (spec #68 "Coordinates,
// highlights and position"), plus since #144 the text identity (below). An
// uncorrected article has NO fingerprint — its stamp is `{ revision, text }`.
// The correction engine registers the fingerprint of every corrected
// article it builds (`registerCorrectionsFingerprint`); records carry it as
// their `fingerprint` field. Consumers must never compare revisions
// directly for "same text" purposes.
//
// #78 — PDF repair rewrites the original's block kinds WITHOUT bumping the
// revision (it changes structure, not words). A repaired original carries
// its own `repairStamp` (a fingerprint of the repaired blocks) on the row,
// and that stamp rides the same `fingerprint` field of the records saved
// against it, so a repaired original is never mistaken for the one before
// the repair (or after recovery). A corrected article built over a repaired
// original folds the repair stamp into its corrections fingerprint.
//
// #144 — `revision` is a PER-DEVICE counter: two independent ingests of the
// same address (two devices, or a site edited between saves) can both be
// revision 1 with different words. So the stamp also carries the TEXT
// IDENTITY of the original: a fingerprint of its D-05 text, which holds
// across devices (ADR 0018). A corrected article carries its original's
// identity (corrections and repair change blocks, never words — and the
// fingerprint above already tells those substrates apart). A record saved
// before identities existed carries none and is compared as before, by
// revision and fingerprint: it was saved on this device. Every row arriving
// from elsewhere (import) is stamped with the identity of the copy it was
// saved against before it is written (src/portability/conflicts.ts), and an
// export stamps this device's own rows from its copies.
//
// The identity is derived from the D-05 text rather than stored at ingest:
// it is exactly the stream every record's coordinates index into, so a
// change to normalizeText already moves every stored offset and is a
// migration of its own — the identity moving with it is the honest outcome.

import { normalizeText } from "./normalizeText";
import type { CanonicalArticle } from "./types";

/** The identity of the text a stored record's coordinates refer to. */
export interface TextStamp {
  readonly revision: number;
  /** Fingerprint of the substrate beyond the revision — the applied
   * corrections, or a PDF repair of the original; absent = the original as
   * ingested. */
  readonly fingerprint?: string;
  /** On a repaired original row only (never on a record): its repair stamp. */
  readonly repairStamp?: string;
  /** #144 — the identity of the ORIGINAL's text, across devices; absent on
   * a record saved before identities existed (compared as before). */
  readonly text?: string;
}

// Corrected article objects → their fingerprint. A WeakMap so a corrected
// article carries its identity without a field on the canonical shape (the
// corrected article must stay a valid, plain canonical article).
const fingerprints = new WeakMap<object, string>();

// Article objects → their text identity (#144). A corrected article is
// registered with its original's; an original's is computed once, lazily.
const identities = new WeakMap<object, string>();

/** Engine-only: record the corrections fingerprint of a corrected article,
 * which reads the words of `original`. */
export function registerCorrectionsFingerprint(
  article: object,
  fingerprint: string,
  original?: TextStamp,
): void {
  fingerprints.set(article, fingerprint);
  const text = original === undefined ? undefined : textIdentityOf(original);
  if (text !== undefined) identities.set(article, text);
}

function isArticle(stamp: object): stamp is CanonicalArticle {
  return Array.isArray((stamp as { blocks?: unknown }).blocks);
}

/** The text identity a stamp carries: a record's own, or an article's. */
function textIdentityOf(stamp: TextStamp): string | undefined {
  if (stamp.text !== undefined) return stamp.text;
  const known = identities.get(stamp);
  if (known !== undefined || !isArticle(stamp)) return known;
  const text = `t${fingerprintText(normalizeText(stamp))}`;
  identities.set(stamp, text);
  return text;
}

function fingerprintOf(stamp: TextStamp): string | undefined {
  return stamp.fingerprint ?? fingerprints.get(stamp) ?? stamp.repairStamp;
}

/** Was this article built by the correction engine (a corrected article,
 * not an original — repaired or not)? */
export function isCorrectedArticle(article: object): boolean {
  return fingerprints.has(article);
}

/** A short, stable fingerprint of a string (cyrb53 — not cryptographic). */
export function fingerprintText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The repair stamp of an original whose blocks a PDF repair rewrote. */
export function repairStampOf(blocks: readonly unknown[]): string {
  return `r${fingerprintText(JSON.stringify(blocks))}`;
}

/** The stamp a record saved against `article` carries (and is keyed by). */
export function textStamp(article: TextStamp): TextStamp {
  const fingerprint = fingerprintOf(article);
  const text = textIdentityOf(article);
  return {
    revision: article.revision,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(text === undefined ? {} : { text }),
  };
}

/**
 * A stored row stamped with the text identity of `copy`, the copy it was
 * saved against: only a row carrying none, and only when `copy` is at the
 * row's revision (#144 — an export stamps this device's rows from its own
 * copies; an import stamps legacy rows from the bundle's).
 */
export function stampedFrom<T extends { readonly revision: number; readonly text?: string }>(
  row: T,
  copy: TextStamp | undefined,
): T {
  if (row.text !== undefined || copy === undefined || copy.revision !== row.revision) return row;
  const text = textIdentityOf(copy);
  return text === undefined ? row : { ...row, text };
}

/** Do two stamps read the same original words? Unknown (a record saved
 * before identities existed) counts as the same, as it always has. */
export function isSameOriginal(stored: TextStamp, shown: TextStamp): boolean {
  // The stored side first: a legacy row never pays for hashing the shown text.
  const a = textIdentityOf(stored);
  if (a === undefined) return true;
  const b = textIdentityOf(shown);
  return b === undefined || a === b;
}

/**
 * Same revision and substrate fingerprint, the words aside: for import's
 * conflict classification only, which tells a revision conflict from a
 * content divergence at the same revision. Never a trust check.
 */
export function isSameRevision(stored: TextStamp, shown: TextStamp): boolean {
  return (
    stored.revision === shown.revision &&
    (fingerprintOf(stored) ?? "") === (fingerprintOf(shown) ?? "")
  );
}

/**
 * Was `stored` saved against the same text as `shown`? True → trust its
 * coordinates directly; false → re-match by quote (or treat as unmatched).
 */
export function isSameText(stored: TextStamp, shown: TextStamp): boolean {
  return isSameRevision(stored, shown) && isSameOriginal(stored, shown);
}
