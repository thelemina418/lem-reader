// Issue #261 — the Current highlight's pure half (CONTEXT.md).
import { describe, expect, it } from "vitest";
import {
  highlightOnBlock,
  resolveCurrentHighlight,
} from "../../../src/reader/annotations/currentHighlight";
import type { CurrentHighlightMark } from "../../../src/reader/annotations/currentHighlight";
import { shortcutLetterIndex } from "../../../src/ui/ShortcutLetter";

const live =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);

describe("resolveCurrentHighlight", () => {
  it("the highlight just made (or stepped to) is current while nothing else happened", () => {
    const mark: CurrentHighlightMark = { kind: "highlight", id: "a", blockMoves: 3 };
    expect(
      resolveCurrentHighlight(mark, {
        blockMoves: 3,
        isLive: live("a"),
        blockHighlightId: () => "b",
      }),
    ).toBe("a");
  });

  it("a highlight that is gone or off screen is no current highlight, and the block's does not stand in", () => {
    const mark: CurrentHighlightMark = { kind: "highlight", id: "a", blockMoves: 3 };
    expect(
      resolveCurrentHighlight(mark, {
        blockMoves: 3,
        isLive: live("b"),
        blockHighlightId: () => "b",
      }),
    ).toBeNull();
  });

  it("ended (a selection, a page turn, a panel) leaves nothing current until the next step", () => {
    const mark: CurrentHighlightMark = { kind: "ended", blockMoves: 3 };
    expect(
      resolveCurrentHighlight(mark, {
        blockMoves: 3,
        isLive: live("b"),
        blockHighlightId: () => "b",
      }),
    ).toBeNull();
  });

  it("a block step hands the current highlight to the new current block's highlight", () => {
    const made: CurrentHighlightMark = { kind: "highlight", id: "a", blockMoves: 3 };
    const ended: CurrentHighlightMark = { kind: "ended", blockMoves: 3 };
    for (const mark of [made, ended]) {
      expect(
        resolveCurrentHighlight(mark, {
          blockMoves: 4,
          isLive: live("a", "b"),
          blockHighlightId: () => "b",
        }),
      ).toBe("b");
    }
  });

  it("with nothing yet, the current block's live highlight is current; none without one", () => {
    expect(
      resolveCurrentHighlight(null, {
        blockMoves: 0,
        isLive: live("b"),
        blockHighlightId: () => "b",
      }),
    ).toBe("b");
    expect(
      resolveCurrentHighlight(null, { blockMoves: 0, isLive: live(), blockHighlightId: () => "b" }),
    ).toBeNull();
    expect(
      resolveCurrentHighlight(null, {
        blockMoves: 0,
        isLive: live(),
        blockHighlightId: () => null,
      }),
    ).toBeNull();
  });
});

describe("highlightOnBlock", () => {
  const block = { start: 10, end: 20 };

  it("finds the first highlight in reading order covering part of the block", () => {
    expect(
      highlightOnBlock(
        [
          { id: "later", start: 15, end: 18 },
          { id: "first", start: 5, end: 12 },
          { id: "outside", start: 0, end: 4 },
        ],
        block,
      ),
    ).toBe("first");
  });

  it("ignores touching neighbors and unplaced highlights", () => {
    expect(
      highlightOnBlock(
        [
          { id: "before", start: 0, end: 10 },
          { id: "after", start: 20, end: 30 },
          { id: "unplaced", start: null, end: null },
        ],
        block,
      ),
    ).toBeNull();
  });
});

describe("shortcutLetterIndex", () => {
  it("marks the word-initial letter, case-insensitively", () => {
    expect(shortcutLetterIndex("Note", "N")).toBe(0);
    expect(shortcutLetterIndex("Add note", "N")).toBe(4);
    expect(shortcutLetterIndex("Highlight + note", "N")).toBe(12);
  });

  it("falls back to the first match anywhere, or -1", () => {
    expect(shortcutLetterIndex("Annotate", "N")).toBe(1);
    expect(shortcutLetterIndex("Done", "X")).toBe(-1);
  });
});
