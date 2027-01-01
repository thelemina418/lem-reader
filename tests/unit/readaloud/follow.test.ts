// tests/unit/readaloud/follow.test.ts
// Issue #42 — the follow-behavior decision policy truth table
// (src/readaloud/follow.ts). The one rule under test: the follower never
// fights the reader — manual navigation suspends following, and following
// silently resumes when speech re-enters the reader's current view.
import { describe, expect, it } from "vitest";
import {
  paginatedFollowDecision,
  scrollingFollowDecision,
  spokenMarkersFor,
} from "../../../src/readaloud/follow";

describe("spokenMarkersFor — which read-aloud markers show (issue #197)", () => {
  const word = { start: 4, end: 8 };
  const sentence = { start: 0, end: 20 };

  it("word level, sentence off (the default): the spoken word only", () => {
    expect(
      spokenMarkersFor({
        followLevel: "word",
        spokenRange: word,
        sentenceRange: sentence,
        showSentence: false,
      }),
    ).toEqual({ word, sentence: null });
  });

  it("word level, sentence on: the word over the sentence band", () => {
    const markers = spokenMarkersFor({
      followLevel: "word",
      spokenRange: word,
      sentenceRange: sentence,
      showSentence: true,
    });
    // Identity-stable: the render memo comparators see the same objects.
    expect(markers.word).toBe(word);
    expect(markers.sentence).toBe(sentence);
  });

  for (const level of ["sentence", "passage", "progress-only"] as const) {
    for (const showSentence of [false, true]) {
      it(`${level} level, setting ${showSentence ? "on" : "off"}: the sentence is the one indicator`, () => {
        // At these levels the spoken range IS the chunk being spoken.
        const markers = spokenMarkersFor({
          followLevel: level,
          spokenRange: sentence,
          sentenceRange: sentence,
          showSentence,
        });
        expect(markers.word).toBeNull();
        expect(markers.sentence).toBe(sentence);
      });
    }
  }

  it("nothing spoken yet draws nothing", () => {
    expect(
      spokenMarkersFor({
        followLevel: "word",
        spokenRange: null,
        sentenceRange: null,
        showSentence: true,
      }),
    ).toEqual({ word: null, sentence: null });
  });
});

describe("paginatedFollowDecision", () => {
  it("turns to the spoken page while following (the auto page-turn)", () => {
    expect(paginatedFollowDecision({ suspended: false, displayedPage: 2, spokenPage: 3 })).toEqual({
      action: "turn",
      suspended: false,
    });
  });

  it("stays put when speech is on the displayed page", () => {
    expect(paginatedFollowDecision({ suspended: false, displayedPage: 3, spokenPage: 3 })).toEqual({
      action: "none",
      suspended: false,
    });
  });

  it("a manual turn suspends: speech on another page does NOT turn", () => {
    expect(paginatedFollowDecision({ suspended: true, displayedPage: 0, spokenPage: 4 })).toEqual({
      action: "none",
      suspended: true,
    });
  });

  it("speech re-entering the displayed page re-acquires following", () => {
    expect(paginatedFollowDecision({ suspended: true, displayedPage: 4, spokenPage: 4 })).toEqual({
      action: "none",
      suspended: false,
    });
  });
});

describe("scrollingFollowDecision", () => {
  it("scrolls when the spoken passage is out of view while following", () => {
    expect(scrollingFollowDecision({ suspended: false, spokenInView: false })).toEqual({
      action: "scroll",
      suspended: false,
    });
  });

  it("stays put while the spoken passage is in view", () => {
    expect(scrollingFollowDecision({ suspended: false, spokenInView: true })).toEqual({
      action: "none",
      suspended: false,
    });
  });

  it("a manual scroll suspends: out-of-view speech does NOT yank back", () => {
    expect(scrollingFollowDecision({ suspended: true, spokenInView: false })).toEqual({
      action: "none",
      suspended: true,
    });
  });

  it("the spoken passage re-entering the viewport re-acquires following", () => {
    expect(scrollingFollowDecision({ suspended: true, spokenInView: true })).toEqual({
      action: "none",
      suspended: false,
    });
  });
});
