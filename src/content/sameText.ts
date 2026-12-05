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
// highlights and position"). An uncorrected article has NO fingerprint —
// its stamp is exactly `{ revision }`, so stored rows stay byte-identical.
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
// #144 — the revision is a PER-DEVICE counter: two independent ingests of
// one address can both be revision 1 with different words (the site changed
// between saves). So the stamp also carries `textId`, a fingerprint of the
// original's normalized text (the D-05 substrate itself, plus its lang) that
// is the same on every device. Every record saved from now on carries it;
// a record without one (saved before #144) is compared by revision and
// fingerprint alone, which is sound on the device that saved it. Import
// stamps such legacy rows with the textId of the article they travelled
// with (src/portability/conflicts.ts), so a different text never shares a
// stamp. A corrected article carries its ORIGINAL's textId: the
// fingerprint already says which corrections apply over it.

import { normalizeText } from "./normalizeText";
import type { CanonicalArticle } from "./types";

/** The identity of the text a stored record's coordinates refer to. */
export interface TextStamp {
  readonly revision: number;
  /** #144 — the cross-device identity of the original as ingested (see
   * `textIdOf`); absent only on records saved before #144. */
  readonly textId?: string;
  /** Fingerprint of the substrate beyond the revision — the applied
   * corrections, or a PDF repair of the original; absent = the original as
   * ingested. */
  readonly fingerprint?: string;
  /** On a repaired original row only (never on a record): its repair stamp. */
  readonly repairStamp?: string;
}

// Corrected article objects → their fingerprint. A WeakMap so a corrected
// article carries its identity without a field on the canonical shape (the
// corrected article must stay a valid, plain canonical article).
const fingerprints = new WeakMap<object, string>();

// Corrected article objects → the original they were built over, so a
// corrected article's stamp carries its original's textId (#144).
const originals = new WeakMap<object, CanonicalArticle>();

/** Engine-only: record the corrections fingerprint of a corrected article,
 * and the original it was built over. */
export function registerCorrectionsFingerprint(
  article: object,
  fingerprint: string,
  original: CanonicalArticle,
): void {
  fingerprints.set(article, fingerprint);
  originals.set(article, original);
}

// Article objects are immutable once parsed: one textId per object.
const textIds = new WeakMap<object, string>();

function isArticle(stamp: object): stamp is CanonicalArticle {
  return Array.isArray((stamp as { blocks?: unknown }).blocks);
}

/**
 * #144 — the textId of a stamp: a record's stored one, or, for an article,
 * the fingerprint of its original's normalized text and lang. Two ingests
 * share a textId only when every D-05 coordinate means the same words.
 * Undefined only for a record saved before #144.
 */
export function textIdOf(stamp: TextStamp): string | undefined {
  if (stamp.textId !== undefined) return stamp.textId;
  if (!isArticle(stamp)) return undefined;
  let id = textIds.get(stamp);
  if (id === undefined) {
    const original = originals.get(stamp);
    if (original !== undefined) {
      id = textIdOf(original)!;
    } else {
      const text = `${stamp.lang}\n${normalizeText(stamp)}`;
      id = `t${text.length.toString(36)}-${fingerprintText(text)}`;
    }
    textIds.set(stamp, id);
  }
  return id;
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
  const textId = textIdOf(article);
  return {
    revision: article.revision,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(textId === undefined ? {} : { textId }),
  };
}

/**
 * Was `stored` saved against the same text as `shown`? True → trust its
 * coordinates directly; false → re-match by quote (or treat as unmatched).
 */
export function isSameText(stored: TextStamp, shown: TextStamp): boolean {
  return isSameSubstrate(stored, shown) && isSameOriginal(stored, shown);
}

/**
 * The same revision and the same corrections or repair over it — the whole
 * check before #144. Alone it says nothing about WHICH ingest: use it only
 * where the original's content is compared by other means (import's
 * content-divergence classification) or where the caller asks whether the
 * substrate differs over one original (`wordsUnchanged`).
 */
export function isSameSubstrate(stored: TextStamp, shown: TextStamp): boolean {
  return (
    stored.revision === shown.revision &&
    (fingerprintOf(stored) ?? "") === (fingerprintOf(shown) ?? "")
  );
}

/**
 * #144 — were both stamps made over the same original as ingested? False
 * only when both carry a textId and they differ; a record saved before #144
 * has none and is trusted on revision alone, as it was on its own device.
 */
export function isSameOriginal(stored: TextStamp, shown: TextStamp): boolean {
  if (!hasTextId(stored) || !hasTextId(shown)) return true;
  return textIdOf(stored) === textIdOf(shown);
}

function hasTextId(stamp: TextStamp): boolean {
  return stamp.textId !== undefined || isArticle(stamp);
}
