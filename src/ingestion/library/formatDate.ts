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

/**
 * formatLastRead — when a reading was last read, in calm relative words
 * (issue #242, CONTEXT.md "Continue reading"): "Today", "Yesterday", "N days
 * ago" within the week, then the short date (formatIsoDate medium). Counted
 * in the reader's local calendar days, not 24-hour spans, so last night is
 * "Yesterday" this morning. A time later than `now` (another device's clock
 * ahead of this one) reads as "Today" rather than a future date.
 */
export function formatLastRead(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return iso;
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(then)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return formatIsoDate(iso);
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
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
