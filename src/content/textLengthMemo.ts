// Issue #101 — content-keyed grapheme lengths for whole-library folds.
//
// The per-article grapheme index (normalizeText.ts → articleGraphemeIndex)
// is cached per article OBJECT. The library snapshot reads every article
// fresh from IndexedDB on every load, so each load missed that cache and
// re-segmented the full text of the whole library on the main thread — the
// 2+ s long task behind the reader → library freeze (trace evidence in the
// #101 PR). Library folds only need two numbers per article, so they read
// them here, keyed by the article's CONTENT rather than its object identity.
//
// The key is a fingerprint of exactly what the lengths are a function of —
// lang, blocks and footnotes — so there is nothing to invalidate: an edit
// in place, a re-import, a correction (the corrected article is a different
// content), or a repair all produce a different key and are counted afresh.
// Serializing and hashing the content is ~1/200th of segmenting it.
//
// Values are exactly graphemeLength(article) / mainTextLength(article) —
// on a miss they are computed by those functions.
//
// The key is scoped to the article id: the fingerprint is 53 bits, so two
// different texts could in principle collide — scoped, a collision could
// only ever be between two versions of ONE article, never hand one article
// another article's totals.

import type { CanonicalArticle } from "./types";
import { graphemeLength, mainTextLength } from "./normalizeText";
import { fingerprintText } from "./sameText";

export interface TextLengths {
  /** graphemeLength(article): the whole coordinate stream, notes included. */
  readonly total: number;
  /** mainTextLength(article): the main text, notes excluded (issue #58). */
  readonly main: number;
}

/** Bound on retained entries (two numbers each); cleared wholesale past it. */
const MAX_ENTRIES = 8192;
const memo = new Map<string, TextLengths>();

// Articles are immutable once parsed, so an object's key is computed once
// (the snapshot keys every article on load; the review panel reuses it).
const keyByObject = new WeakMap<CanonicalArticle, string>();

/**
 * The article's content identity: its id plus a fingerprint of exactly what
 * its text is a function of (lang, blocks, footnotes). Two article objects
 * with the same key carry the same text — a reload of an unchanged row
 * keys equal; an edit, re-import, correction or repair keys differently.
 * Cached per object.
 */
export function articleContentKey(article: CanonicalArticle): string {
  let key = keyByObject.get(article);
  if (key === undefined) {
    const content = JSON.stringify([article.lang, article.blocks, article.footnotes]);
    key = `${JSON.stringify(article.id)}:${content.length}:${fingerprintText(content)}`;
    keyByObject.set(article, key);
  }
  return key;
}

/** The article's grapheme lengths, memoized by content (see header). */
export function textLengthsOf(article: CanonicalArticle): TextLengths {
  const key = articleContentKey(article);
  let lengths = memo.get(key);
  if (lengths === undefined) {
    lengths = { total: graphemeLength(article), main: mainTextLength(article) };
    if (memo.size >= MAX_ENTRIES) memo.clear();
    memo.set(key, lengths);
  }
  return lengths;
}
