// tests/unit/annotations/tag-suggestion-placement.test.tsx
// Issue #262 — the annotation panel's tag suggestions never cover the tag
// chips or the slot row: below the whole tags line when they fit (covering
// the footer is fine), else above the slot row, else the larger side. The
// list spans the tags line, not the (possibly short) field. Layout truth for
// the real panel lives in the e2e spec; this pins the arithmetic.
import { afterEach, describe, expect, it, vi } from "vitest";
import { placeTagSuggestions } from "../../../src/reader/annotations/NotePopover";

function rect(top: number, height: number, left = 20, width = 300): DOMRect {
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function mount(slotTop: number, lineTop: number, lineHeight: number, listHeight: number) {
  const panel = document.createElement("div");
  const slots = document.createElement("div");
  slots.className = "annotation-panel-organization";
  const line = document.createElement("div");
  line.className = "annotation-panel-tags-line";
  const input = document.createElement("input");
  const list = document.createElement("ul");
  line.append(input, list);
  panel.append(slots, line);
  document.body.append(panel);
  vi.spyOn(slots, "getBoundingClientRect").mockReturnValue(rect(slotTop, 44));
  vi.spyOn(line, "getBoundingClientRect").mockReturnValue(rect(lineTop, lineHeight));
  vi.spyOn(input, "getBoundingClientRect").mockReturnValue(
    rect(lineTop + lineHeight - 44, 44, 200, 120),
  );
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(0, listHeight));
  return { list, input };
}

describe("placeTagSuggestions (issue #262)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("opens below the whole tags line, spanning its width, when it fits", () => {
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const { list, input } = mount(300, 344, 88, 200);
    placeTagSuggestions(list, input);
    expect(list.style.top).toBe(`${344 + 88 + 4}px`);
    // The line's column, inset 6px like its chips and field.
    expect(list.style.left).toBe("26px");
    expect(list.style.width).toBe("288px");
  });

  it("opens above the slot row — never over the chips or slots — when only above fits", () => {
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const { list, input } = mount(500, 544, 88, 200);
    placeTagSuggestions(list, input);
    // Bottom edge sits 4px above the slot row's top.
    expect(list.style.top).toBe(`${500 - 4 - 200}px`);
    expect(Number.parseFloat(list.style.top) + 200).toBeLessThanOrEqual(500);
  });

  it("with room on neither side, takes the larger side and caps its height", () => {
    Object.defineProperty(window, "innerHeight", { value: 400, configurable: true });
    const { list, input } = mount(100, 144, 44, 600);
    placeTagSuggestions(list, input);
    // Below: 400 - 188 - 8 - 4 = 200; above: 100 - 8 - 4 = 88 → below.
    expect(list.style.top).toBe(`${188 + 4}px`);
    expect(list.style.maxHeight).toBe("200px");
  });
});
