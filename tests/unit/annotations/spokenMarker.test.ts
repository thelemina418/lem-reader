// tests/unit/annotations/spokenMarker.test.ts
// Issue #197 — the read-aloud marker entries: the word keeps its range, and
// the sentence becomes the pieces left after the word and the annotations
// (the slicer draws disjoint ranges only).
import { describe, expect, it } from "vitest";
import {
  SPOKEN_MARKER_ID,
  SPOKEN_SENTENCE_ID,
  SPOKEN_WORD_IN_SENTENCE_ID,
  isSpokenMarkerId,
  spokenMarkKind,
  spokenMarkerEntries,
} from "../../../src/annotations/spokenMarker";

const spans = (entries: ReturnType<typeof spokenMarkerEntries>) =>
  entries.map((e) => [e.id, e.position.start, e.position.end]);

describe("spokenMarkerEntries", () => {
  it("a word alone is the plain spoken word (today's single entry)", () => {
    expect(spans(spokenMarkerEntries({ word: { start: 4, end: 8 }, sentence: null }))).toEqual([
      [SPOKEN_MARKER_ID, 4, 8],
    ]);
  });

  it("a sentence alone is one piece", () => {
    expect(spans(spokenMarkerEntries({ word: null, sentence: { start: 0, end: 20 } }))).toEqual([
      [SPOKEN_SENTENCE_ID, 0, 20],
    ]);
  });

  it("the sentence is cut around the word, which takes the in-sentence id", () => {
    expect(
      spans(spokenMarkerEntries({ word: { start: 4, end: 8 }, sentence: { start: 0, end: 20 } })),
    ).toEqual([
      [SPOKEN_WORD_IN_SENTENCE_ID, 4, 8],
      [SPOKEN_SENTENCE_ID, 0, 4],
      [SPOKEN_SENTENCE_ID, 8, 20],
    ]);
  });

  it("a word at the sentence's start leaves one trailing piece", () => {
    expect(
      spans(spokenMarkerEntries({ word: { start: 0, end: 4 }, sentence: { start: 0, end: 20 } })),
    ).toEqual([
      [SPOKEN_WORD_IN_SENTENCE_ID, 0, 4],
      [SPOKEN_SENTENCE_ID, 4, 20],
    ]);
  });

  it("annotations are holes in the sentence (they keep their own marks)", () => {
    expect(
      spans(
        spokenMarkerEntries({ word: { start: 4, end: 8 }, sentence: { start: 0, end: 20 } }, [
          { position: { start: 10, end: 12 } },
          { position: { start: 11, end: 14 } }, // overlapping holes merge
          { position: { start: 30, end: 40 } }, // outside: ignored
        ]),
      ),
    ).toEqual([
      [SPOKEN_WORD_IN_SENTENCE_ID, 4, 8],
      [SPOKEN_SENTENCE_ID, 0, 4],
      [SPOKEN_SENTENCE_ID, 8, 10],
      [SPOKEN_SENTENCE_ID, 14, 20],
    ]);
  });

  it("nothing spoken, nothing drawn", () => {
    expect(spokenMarkerEntries({ word: null, sentence: null })).toEqual([]);
  });
});

describe("spokenMarkKind", () => {
  it("names each reserved id and nothing else", () => {
    expect(spokenMarkKind(SPOKEN_MARKER_ID)).toBe("word");
    expect(spokenMarkKind(SPOKEN_WORD_IN_SENTENCE_ID)).toBe("word-in-sentence");
    expect(spokenMarkKind(SPOKEN_SENTENCE_ID)).toBe("sentence");
    expect(spokenMarkKind("1b4e28ba-2fa1-11d2-883f-0016d3cca427")).toBeNull();
    expect(isSpokenMarkerId(SPOKEN_SENTENCE_ID)).toBe(true);
    expect(isSpokenMarkerId("hl-1")).toBe(false);
  });
});
