// src/content/ingestWarnings.ts
// The count-first extractionWarnings lines (ADR-0003), ONE copy source
// shared by every producer: the server's single-article tail and EPUB
// per-chapter stage, and (issue #208) the browser-side split of a PDF added
// as a book, whose chapters disclose their own unsupported parts. Never
// silent, and never drifting between producers.

/** "3 parts of the original could not be displayed" — [] when none fell. */
export function unsupportedPartsWarning(count: number): string[] {
  return count > 0
    ? [`${count} part${count === 1 ? "" : "s"} of the original could not be displayed`]
    : [];
}
