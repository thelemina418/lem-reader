// src/annotations/spokenMarker.ts
// Issue #42 — the synthetic read-aloud marker entries.
//
// The read-aloud spoken position renders through the SAME unified highlight
// slicer (Spike 0007 promotion — issue #36) the annotation marks use: the
// engine's canonical [start, end) grapheme ranges become synthetic
// HighlightSliceEntry values appended to the highlights both render twins
// consume. Unlike an annotation, a marker is presentation-only — the
// renderers branch on these reserved ids and emit the shared SpokenMark (an
// aria-hidden, non-focusable <mark> with no data-highlight-id), so the
// spoken position never enters the accessibility tree, never takes focus,
// and can never open the annotation popover.
//
// Issue #197 — two markers (CONTEXT.md "Spoken word", "Spoken sentence").
// The slicer cuts DISJOINT ranges only, so the sentence drawn "beneath" the
// word is cut around it: the word keeps its own entry (an in-sentence id when
// the sentence surrounds it, so its look can show the band beneath), and the
// sentence becomes the pieces left over. The pieces also step around the
// reader's annotations: an annotation keeps its own mark while speech passes
// through it, and the band resumes after it.
//
// The ids are intentionally impossible for a real annotation: highlight ids
// are crypto.randomUUID() strings from the record layer.
import type { TextPositionSelector } from "../content/normalizeText";

export const SPOKEN_MARKER_ID = "__spoken-word-marker__";
/** Issue #197 — the spoken word while the shown spoken sentence surrounds it. */
export const SPOKEN_WORD_IN_SENTENCE_ID = "__spoken-word-marker__:in-sentence";
/** Issue #197 — a piece of the spoken sentence. */
export const SPOKEN_SENTENCE_ID = "__spoken-sentence-marker__";

/** Which marker a reserved id draws. */
export type SpokenMarkKind = "word" | "word-in-sentence" | "sentence";

/** The marker kind a slice/entry id belongs to, or null for an annotation. */
export function spokenMarkKind(id: string): SpokenMarkKind | null {
  if (id === SPOKEN_MARKER_ID) return "word";
  if (id === SPOKEN_WORD_IN_SENTENCE_ID) return "word-in-sentence";
  if (id === SPOKEN_SENTENCE_ID) return "sentence";
  return null;
}

/** True when a slice/entry id belongs to a synthetic read-aloud marker. */
export function isSpokenMarkerId(id: string): boolean {
  return spokenMarkKind(id) !== null;
}

interface Range {
  start: number;
  end: number;
}

/** The ranges the engine is speaking, as the follow layer resolved them for
 * display (either may be null — see readaloud/follow.ts spokenMarkersFor). */
export interface SpokenMarkerRanges {
  word: Range | null;
  sentence: Range | null;
}

/**
 * A synthetic entry. `status` mirrors the confident annotation shape so the
 * entry rides the existing slicing/translation plumbing unchanged; the
 * renderers branch on the id BEFORE any status-driven styling, so the value
 * is never surfaced.
 */
export interface SpokenMarkerEntry {
  id: string;
  position: TextPositionSelector;
  hasNote: false;
  status: "confident";
}

function entry(id: string, range: Range): SpokenMarkerEntry {
  return {
    id,
    position: { start: range.start, end: range.end },
    hasNote: false,
    status: "confident",
  };
}

/** `range` minus every hole, as ordered non-empty pieces. */
function subtractRanges(range: Range, holes: readonly Range[]): Range[] {
  const sorted = holes
    .filter((h) => h.start < range.end && h.end > range.start)
    .sort((a, b) => a.start - b.start);
  const pieces: Range[] = [];
  let cursor = range.start;
  for (const hole of sorted) {
    if (hole.start > cursor) pieces.push({ start: cursor, end: hole.start });
    cursor = Math.max(cursor, hole.end);
  }
  if (cursor < range.end) pieces.push({ start: cursor, end: range.end });
  return pieces;
}

/**
 * The synthetic entries for the article-global D-05 grapheme ranges the
 * engine is speaking: the word (when shown) and the sentence pieces around
 * it and around `annotations` (the highlights the same render already
 * draws). The sentence deliberately gives up the graphemes an annotation
 * covers — the annotation's own mark shows there instead — because the
 * slicer cannot nest two marks over one grapheme.
 */
export function spokenMarkerEntries(
  markers: SpokenMarkerRanges,
  annotations: readonly { position: Range }[] = [],
): SpokenMarkerEntry[] {
  const { word, sentence } = markers;
  const entries: SpokenMarkerEntry[] = [];
  if (word !== null) {
    const inSentence = sentence !== null && word.start < sentence.end && word.end > sentence.start;
    entries.push(entry(inSentence ? SPOKEN_WORD_IN_SENTENCE_ID : SPOKEN_MARKER_ID, word));
  }
  if (sentence !== null) {
    const holes = [...(word !== null ? [word] : []), ...annotations.map((a) => a.position)];
    for (const piece of subtractRanges(sentence, holes)) {
      entries.push(entry(SPOKEN_SENTENCE_ID, piece));
    }
  }
  return entries;
}
