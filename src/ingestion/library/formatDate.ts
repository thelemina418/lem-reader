// src/ingestion/library/formatDate.ts
// The ONE localized date voice (the formatDuration one-voice precedent).
// Every surface formats an ISO datetime through THIS module — the local
// Intl.DateTimeFormat copies in ArticleView / ReviewView /
// EditMetadataDialog were the D17-03 duplicated-formatter anti-pattern.
// Presentation-only: no React, no I/O beyond navigator.language.

/**
 * formatIsoDate — an ISO datetime in the reader's locale with the given
 * date style. Falls back to the raw ISO string if the user agent's locale
 * is unavailable (the ArticleView fallback discipline).
 */
export function formatIsoDate(iso: string, dateStyle: "medium" | "short" = "medium"): string {
  try {
    return dateFormatter(navigator.language, dateStyle).format(new Date(iso));
  } catch {
    return iso;
  }
}

// Issue #102 — constructing an Intl.DateTimeFormat is far costlier than
// formatting with one; list surfaces format thousands of rows per render.
// Keyed by the locale read at call time, so a language change still applies.
const formatters = new Map<string, Intl.DateTimeFormat>();
function dateFormatter(locale: string, dateStyle: "medium" | "short"): Intl.DateTimeFormat {
  const key = `${locale}\u0000${dateStyle}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, { dateStyle });
    formatters.set(key, formatter);
  }
  return formatter;
}
