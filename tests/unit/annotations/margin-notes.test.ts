// tests/unit/annotations/margin-notes.test.ts
// Issue #127 — margin notes' decision math (marginNoteLayout.ts), pure and
// layout-engine-free: where the inline-end margin is (or that there is no
// room), and how notes stack in reading order without overlapping — in
// paginated mode shrinking to a one-line preview rather than spilling off
// the page. Real-DOM wiring is the Playwright spec's truth
// (tests/e2e/annotations/margin-notes.spec.ts).
import { describe, expect, it } from "vitest";
import {
  marginNoteGutter,
  stackMarginNotes,
  type MarginNoteMeasure,
} from "../../../src/reader/annotations/marginNoteLayout";
import { NOTE_EDITOR_PREFERRED_WIDTH } from "../../../src/reader/annotations/notePlacement";

const VP = { left: 0, top: 0, width: 1280, height: 720 };

describe("marginNoteGutter", () => {
  it("is the inline-end band beside the column, 8px off the column edge", () => {
    const column = new DOMRect(296, 0, 688, 720); // right band 280
    expect(marginNoteGutter(column, VP)).toEqual({ left: 992, width: 280 });
  });

  it("caps at the editor's preferred width so the editor opens in the note's place", () => {
    const column = new DOMRect(100, 0, 600, 720); // right band 564
    expect(marginNoteGutter(column, VP)).toEqual({
      left: 708,
      width: NOTE_EDITOR_PREFERRED_WIDTH,
    });
  });

  it("is null when the inline-end margin is narrower than 280px — nothing is shown", () => {
    const column = new DOMRect(297, 0, 688, 720); // right band 279
    expect(marginNoteGutter(column, VP)).toBeNull();
  });

  it("is null without a reading column", () => {
    expect(marginNoteGutter(null, VP)).toBeNull();
  });
});

function note(id: string, anchorTop: number, fullHeight = 60): MarginNoteMeasure {
  return { id, anchorTop, fullHeight, compactHeight: 20 };
}

describe("stackMarginNotes", () => {
  it("lines each note up with the top of its highlight when nothing collides", () => {
    const slots = stackMarginNotes([note("a", 100), note("b", 300)], { top: 0, bottom: null });
    expect(slots.map((s) => [s.id, s.top, s.compact, s.hidden])).toEqual([
      ["a", 100, false, false],
      ["b", 300, false, false],
    ]);
  });

  it("stacks colliding notes downward in reading order, never overlapping", () => {
    const slots = stackMarginNotes([note("a", 100), note("b", 110), note("c", 120)], {
      top: 0,
      bottom: null,
    });
    // 60px notes with the 8px gap: 100, 168, 236.
    expect(slots.map((s) => s.top)).toEqual([100, 168, 236]);
  });

  it("never stacks above the page top", () => {
    const [slot] = stackMarginNotes([note("a", 10)], { top: 40, bottom: 600 });
    expect(slot!.top).toBe(40);
  });

  it("in paginated mode shrinks a note that would spill off the page to a one-line preview", () => {
    const slots = stackMarginNotes([note("a", 500), note("b", 505)], { top: 0, bottom: 600 });
    expect(slots[0]).toMatchObject({ top: 500, compact: false, hidden: false });
    // b would start at 568 and end at 628 > 600 → one line (20px) fits.
    expect(slots[1]).toMatchObject({ top: 568, compact: true, hidden: false });
  });

  it("hides a note when even the one-line preview would spill off the page", () => {
    const slots = stackMarginNotes([note("a", 520), note("b", 525)], { top: 0, bottom: 600 });
    expect(slots[0]).toMatchObject({ compact: false, hidden: false });
    expect(slots[1]).toMatchObject({ hidden: true });
  });

  it("never shrinks notes in scrolling mode (no page bottom)", () => {
    const slots = stackMarginNotes([note("a", 5000, 90)], { top: 0, bottom: null });
    expect(slots[0]).toMatchObject({ top: 5000, compact: false, hidden: false });
  });
});
