// src/reader/annotations/highlightsAndNotesModel.ts
// Pure decisions for Highlights and notes (CONTEXT.md "Highlights and
// notes", ADR 0025): where it docks, what an entry search matches, which
// entries the filters keep, where the reader is between entries, and which
// highlight highlight stepping lands on. No DOM, no React — every input is
// passed in, so the rules are unit-testable without a layout engine.
import { sameTag } from "../../ingestion/library/tagText";
import { BLOCK_SEPARATOR } from "../../content/normalizeText";
import { NOTE_EDITOR_EDGE_GUTTER, type ViewportRect } from "./notePlacement";

/** The narrowest margin band Highlights and notes docks in (ADR 0025). */
export const DOCK_MIN_WIDTH = 320;
/** The docked panel's preferred width; it never grows past this. */
export const DOCK_PREFERRED_WIDTH = 400;

export interface DockBand {
  left: number;
  width: number;
}

/** The inline-end margin band beside the visible reading column, or null
 *  when it is narrower than the panel needs (then the panel only ever opens
 *  as a sheet, and only when asked). Same band margin notes use. */
export function dockBand(columnRect: DOMRect | null, viewport: ViewportRect): DockBand | null {
  if (columnRect === null || columnRect.width <= 0) return null;
  const edge = NOTE_EDITOR_EDGE_GUTTER;
  const vpRight = viewport.left + viewport.width;
  const band = vpRight - edge - (columnRect.right + edge);
  if (band < DOCK_MIN_WIDTH) return null;
  const width = Math.min(DOCK_PREFERRED_WIDTH, band);
  // Hug the viewport's inline end: the space between column and panel stays
  // open paper, so the text never butts against the panel.
  return { left: vpRight - edge - width, width };
}

export type EntryType = "all" | "highlights" | "article-notes";

export interface EntryFilters {
  /** Free-text search over quotes, notes and annotation tags. */
  query: string;
  type: EntryType;
  /** One annotation tag, or null. Case-insensitive (sameTag). */
  tag: string | null;
  /** Only highlights that couldn't be placed. */
  unplacedOnly: boolean;
}

export const NO_FILTERS: EntryFilters = { query: "", type: "all", tag: null, unplacedOnly: false };

export function filtersActive(filters: EntryFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.type !== "all" ||
    filters.tag !== null ||
    filters.unplacedOnly
  );
}

/** One searchable entry: a highlight (quote + note + tags) or an article
 *  note (text + tags). */
export interface SearchableEntry {
  kind: "highlight" | "article-note";
  quote: string;
  note: string;
  tags: readonly string[];
  unplaced: boolean;
}

/** The query as the Notebook reads it: trimmed, lowercased, "" = no search. */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Whether an entry passes every active filter (AND-composed, like the
 *  Notebook). The search haystack is the Notebook's: quote, note and tags. */
export function entryMatches(entry: SearchableEntry, filters: EntryFilters): boolean {
  if (filters.type === "highlights" && entry.kind !== "highlight") return false;
  if (filters.type === "article-notes" && entry.kind !== "article-note") return false;
  if (filters.tag !== null && !entry.tags.some((t) => sameTag(t, filters.tag!))) return false;
  if (filters.unplacedOnly && !entry.unplaced) return false;
  const q = normalizeQuery(filters.query);
  if (q.length > 0) {
    const haystack = [entry.quote, entry.note, ...entry.tags].join("\n").toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

/** Every annotation tag across the entries, first-seen casing, sorted. */
export function collectTags(entries: readonly { tags: readonly string[] }[]): string[] {
  const seen = new Map<string, string>();
  for (const entry of entries) {
    for (const tag of entry.tags) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** A run of text, marked when it matches the search. */
export interface TextRun {
  text: string;
  match: boolean;
}

/** Split text into runs around every case-insensitive occurrence of the
 *  query, so matches can be marked where they are. */
export function matchRuns(text: string, query: string): TextRun[] {
  const q = normalizeQuery(query);
  if (q.length === 0 || text.length === 0) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const runs: TextRun[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(q, from);
    if (at === -1) break;
    if (at > from) runs.push({ text: text.slice(from, at), match: false });
    runs.push({ text: text.slice(at, at + q.length), match: true });
    from = at + q.length;
  }
  if (from < text.length) runs.push({ text: text.slice(from), match: false });
  return runs.length > 0 ? runs : [{ text, match: false }];
}

/** A stored quote as one readable line: block fragments joined by the calm
 *  ellipsis marker (the Notebook's display), never a raw separator. */
export function quoteDisplay(exact: string): string {
  return exact.split(BLOCK_SEPARATOR).join(" … ");
}

/**
 * Where "You are here" sits among entries in reading order: the index of the
 * first entry at or after the reading position (entries.length = after them
 * all). `starts` are the entries' start offsets in reading order; null starts
 * (unplaced highlights) never anchor the divider and are skipped.
 */
export function youAreHereIndex(starts: readonly (number | null)[], readingOffset: number): number {
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    if (start !== null && start !== undefined && start >= readingOffset) return i;
  }
  return starts.length;
}

export interface SteppableHighlight {
  id: string;
  /** Resolved start offset; null = unplaced (never a stepping stop). */
  start: number | null;
}

/**
 * Highlight stepping (CONTEXT.md): the next or previous placed highlight in
 * reading order. From a current highlight it steps relative to that one;
 * without one, "next" is the first highlight at or after the reading
 * position and "previous" the last one before it. Null at either end.
 * Filters never narrow it — the caller passes every highlight.
 */
export function stepHighlight(
  highlights: readonly SteppableHighlight[],
  direction: "next" | "previous",
  from: { currentId: string | null; readingOffset: number },
): string | null {
  const placed = highlights
    .filter((h): h is { id: string; start: number } => h.start !== null)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  if (placed.length === 0) return null;
  const currentIndex =
    from.currentId === null ? -1 : placed.findIndex((h) => h.id === from.currentId);
  if (currentIndex !== -1) {
    const next = direction === "next" ? currentIndex + 1 : currentIndex - 1;
    return placed[next]?.id ?? null;
  }
  if (direction === "next") {
    return placed.find((h) => h.start >= from.readingOffset)?.id ?? null;
  }
  for (let i = placed.length - 1; i >= 0; i--) {
    if (placed[i]!.start < from.readingOffset) return placed[i]!.id;
  }
  return null;
}
