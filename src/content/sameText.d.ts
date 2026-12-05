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
/** Engine-only: record the corrections fingerprint of a corrected article,
 * and the original it was built over. */
export declare function registerCorrectionsFingerprint(article: object, fingerprint: string, original: CanonicalArticle): void;
/**
 * #144 — the textId of a stamp: a record's stored one, or, for an article,
 * the fingerprint of its original's normalized text and lang. Two ingests
 * share a textId only when every D-05 coordinate means the same words.
 * Undefined only for a record saved before #144.
 */
export declare function textIdOf(stamp: TextStamp): string | undefined;
/** Was this article built by the correction engine (a corrected article,
 * not an original — repaired or not)? */
export declare function isCorrectedArticle(article: object): boolean;
/** A short, stable fingerprint of a string (cyrb53 — not cryptographic). */
export declare function fingerprintText(text: string): string;
/** The repair stamp of an original whose blocks a PDF repair rewrote. */
export declare function repairStampOf(blocks: readonly unknown[]): string;
/** The stamp a record saved against `article` carries (and is keyed by). */
export declare function textStamp(article: TextStamp): TextStamp;
/**
 * Was `stored` saved against the same text as `shown`? True → trust its
 * coordinates directly; false → re-match by quote (or treat as unmatched).
 */
export declare function isSameText(stored: TextStamp, shown: TextStamp): boolean;
/**
 * The same revision and the same corrections or repair over it — the whole
 * check before #144. Alone it says nothing about WHICH ingest: use it only
 * where the original's content is compared by other means (import's
 * content-divergence classification) or where the caller asks whether the
 * substrate differs over one original (`wordsUnchanged`).
 */
export declare function isSameSubstrate(stored: TextStamp, shown: TextStamp): boolean;
/**
 * #144 — were both stamps made over the same original as ingested? False
 * only when both carry a textId and they differ; a record saved before #144
 * has none and is trusted on revision alone, as it was on its own device.
 */
export declare function isSameOriginal(stored: TextStamp, shown: TextStamp): boolean;
