// src/content/anchorProbe.ts
// The SC#1 round-trip anchor probe (ADR-0003: a detector, not a gate). It
// moved here from server/ingest.ts with issue #208: a PDF added as a book is
// divided into chapter articles in the browser, and each chapter runs the
// same probe the server runs on every article and EPUB chapter. One home, so
// the two sides can never disagree about what "anchors reliably" means.
//
// Pitfall 2 honored (no fork): the probe imports normalizeText +
// graphemeClusters + deriveQuoteSelector + resolveQuoteSelector EXACTLY — the
// same shipped selectors the annotation machinery uses.
import {
  deriveQuoteSelector,
  graphemeClusters,
  normalizeText,
  resolveQuoteSelector,
} from "./normalizeText";
import type { CanonicalArticle } from "./types";

/**
 * probeRoundTripAnchor — the SC#1 anchor probe (ADR-0003: a detector, not a
 * gate). Samples 5 grapheme offsets (0, 25%, 50%, 75%, near-end) on the
 * article's normalized text, derives a TextQuoteSelector at each, and resolves
 * it via the SHIPPED resolveQuoteSelector (Pitfall 2 — no fork). Runs AFTER
 * ArticleSchema.parse so the probe receives a validated article.
 *
 * Outcomes:
 *   - "pass"      every sample resolved confidently.
 *   - "ambiguous" some sample's quote text occurs more than once (e.g. a
 *                 repeated epigraph or opening) — the TEXT is fully readable;
 *                 the article is admitted with annotationsDegraded so the
 *                 reader sees "Highlights may be unreliable on this article."
 *   - "orphan"    a selector derived from the article itself resolved to
 *                 nothing — a derive/resolve asymmetry bug, not a content
 *                 property. Still refused (round-trip-anchor-failed) as a bug
 *                 canary; this should never fire for real input.
 */
export type AnchorProbeResult = "pass" | "ambiguous" | "orphan";

export function probeRoundTripAnchor(article: CanonicalArticle): AnchorProbeResult {
  const total = graphemeClusters(normalizeText(article), article.lang).length;

  // 5 deterministic sample offsets (start, 25%, 50%, 75%, near-end).
  const samples = [
    0,
    Math.floor(total * 0.25),
    Math.floor(total * 0.5),
    Math.floor(total * 0.75),
    Math.max(0, total - 32),
  ];

  for (const start of samples) {
    const end = Math.min(total, start + 20);
    if (end <= start) continue; // skip degenerate ranges (e.g. total < 20)
    const selector = deriveQuoteSelector(article, { start, end });
    const resolved = resolveQuoteSelector(article, selector, { start, end });
    // resolveQuoteSelector returns TextPositionSelector | "ambiguous" | "orphan".
    // Any non-confident resolution is reported; the CALLER decides policy
    // (ambiguous → admitted flagged, orphan → refused — ADR-0003).
    if (resolved === "ambiguous" || resolved === "orphan") {
      return resolved;
    }
  }
  return "pass";
}
