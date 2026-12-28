// src/reader/annotations/highlightsAndNotesModel.ts
// Pure decisions for Highlights and notes (CONTEXT.md "Highlights and
// notes", ADR 0025): where it docks, what an entry search matches, which
// entries the filters keep, where the reader is between entries, and which
// highlight highlight stepping lands on. No DOM, no React — every input is
// passed in, so the rules are unit-testable without a layout engine.
import { sameTag } from "../../ingestion/library/tagText";
import { hasNoteContent } from "../../annotations/noteText";
import { BLOCK_SEPARATOR } from "../../content/normalizeText";
import { NOTE_EDITOR_EDGE_GUTTER, type ViewportRect } from "./notePlacement";

/** The narrowest margin band Highlights and notes docks in (ADR 0025). */
export const DOCK_MIN_WIDTH = 320;
/** The docked panel's preferred width; it never grows past this. */
export const DOCK_PREFERRED_WIDTH = 400;

/** The width the text column slides to make for the panel, when the margin
 *  alone gives less (it slides for less than this only at the window's end). */
export const DOCK_SLIDE_WIDTH = 360;

export interface DockBand {
  left: number;
  width: number;
  /** How far the text column moves toward the left edge to make room. Its
   *  width never changes, so nothing repaginates. 0 where the margin is
   *  already wide enough. */
  slide: number;
}

/** What must stay clear beside the text column, in the band's pixel space. */
export interface DockRoom {
  /** Left of the column, once it has slid (its page inset). */
  start: number;
  /** Between the column and the panel (in pages, the next-page chevron). */
  gap: number;
}

/** Where Highlights and notes docks beside the reading column, given the
 *  column where it sits WITHOUT any slide; or null when even sliding the
 *  column can't make the room (then the panel only ever opens as a sheet,
 *  and only when asked). */
export function dockBand(
  columnRect: Pick<DOMRect, "left" | "right" | "width"> | null,
  viewport: ViewportRect,
  room: DockRoom,
): DockBand | null {
  if (columnRect === null || columnRect.width <= 0) return null;
  const edge = NOTE_EDITOR_EDGE_GUTTER;
  const vpRight = viewport.left + viewport.width;
  const margin = vpRight - edge - (columnRect.right + room.gap);
  const maxSlide = Math.max(0, columnRect.left - viewport.left - room.start);
  // Where the panel fits as things stand, the text holds still; only where it
  // doesn't does the column move, and then far enough for a comfortable width.
  const width =
    margin >= DOCK_MIN_WIDTH
      ? Math.min(DOCK_PREFERRED_WIDTH, margin)
      : Math.min(DOCK_SLIDE_WIDTH, margin + maxSlide);
  if (width < DOCK_MIN_WIDTH) return null;
  // Hug the window's edge: any space left over stays open paper beside the
  // column, so the text never butts against the panel.
  return { left: vpRight - edge - width, width, slide: Math.max(0, width - margin) };
}

export type EntryType = "all" | "highlights" | "with-notes" | "article-notes" | "bookmarks";

export interface EntryFilters {
  /** Free-text search over quotes, notes and annotation tags. */
  query: string;
  type: EntryType;
  /** One annotation tag, or null. Case-insensitive (sameTag). */
  tag: string | null;
  /** One highlight slot (its id), or null: highlights that match it. */
  slotId: string | null;
  /** Only highlights that couldn't be placed. */
  unplacedOnly: boolean;
}

export const NO_FILTERS: EntryFilters = {
  query: "",
  type: "all",
  tag: null,
  slotId: null,
  unplacedOnly: false,
};

export function filtersActive(filters: EntryFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.type !== "all" ||
    filters.tag !== null ||
    filters.slotId !== null ||
    filters.unplacedOnly
  );
}

/** One searchable entry: a highlight (quote + note + tags), an article note
 *  (text + tags) or a bookmark (its place's words + note). */
export interface SearchableEntry {
  kind: "highlight" | "article-note" | "bookmark";
  quote: string;
  note: string;
  tags: readonly string[];
  /** The slots the highlight matches (slotMatchesHighlight). */
  slotIds?: readonly string[];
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
  if (filters.type === "with-notes" && (entry.kind !== "highlight" || !hasNoteContent(entry.note)))
    return false;
  if (filters.type === "article-notes" && entry.kind !== "article-note") return false;
  if (filters.type === "bookmarks" && entry.kind !== "bookmark") return false;
  if (filters.tag !== null && !entry.tags.some((t) => sameTag(t, filters.tag!))) return false;
  if (filters.slotId !== null && !entry.slotIds?.includes(filters.slotId)) return false;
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
