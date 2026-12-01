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

function contentKey(article: CanonicalArticle): string {
  const content = JSON.stringify([article.lang, article.blocks, article.footnotes]);
  return `${content.length}:${fingerprintText(content)}`;
}

/** The article's grapheme lengths, memoized by content (see header). */
export function textLengthsOf(article: CanonicalArticle): TextLengths {
  const key = contentKey(article);
  let lengths = memo.get(key);
  if (lengths === undefined) {
    lengths = { total: graphemeLength(article), main: mainTextLength(article) };
    if (memo.size >= MAX_ENTRIES) memo.clear();
    memo.set(key, lengths);
  }
  return lengths;
}
