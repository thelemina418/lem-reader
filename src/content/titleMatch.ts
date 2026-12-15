// src/content/titleMatch.ts
// The ONE home of the D11-09 fuzzy-title algebra (moved from
// server/titleMatch.ts with issue #208, which re-exports it): the PDF
// doubled-title consume, the #39 transcript chapter edge rule, and the PDF
// book split's chapter-title heading all compare titles by this key. Forked
// normalizers would drift and the rules would disagree about what "the same
// title" means. Pure string algebra — no DOM, no I/O.

/**
 * normalizeForTitleMatch — lowercase + separator-collapse (the D11-09 fuzzy
 * matching basis: case/whitespace-insensitive equality and containment).
 * Hyphens and underscores count as whitespace because the filename channel
 * slugifies spaces ("calm-report.pdf" ↔ page-1 heading "Calm Report") and
 * the transcript's chapter titles slugify the same way — comparisons only
 * match when word separators are normalized uniformly on both sides.
 */
export function normalizeForTitleMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();
}

/** Does `text` (a heading's words) name `title`? Containment either way on
 * the normalized keys, real text required on both sides (an empty key
 * would match everything). */
export function namesTitle(text: string, title: string): boolean {
  const a = normalizeForTitleMatch(text);
  const b = normalizeForTitleMatch(title);
  if (a.length === 0 || b.length === 0) return false;
  return a.includes(b) || b.includes(a);
}
