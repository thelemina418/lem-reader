// tests/unit/swallowGesture.test.ts
// The dismissing gesture only dismisses: its pointerdown and every tail
// event of the SAME gesture are cancelled and stopped before the page sees
// them; the next gesture is untouched.

import { afterEach, describe, expect, it, vi } from "vitest";
import { swallowGesture } from "../../src/reader/swallowGesture";

function fire(target: EventTarget, type: string): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("swallowGesture", () => {
  const seen: string[] = [];
  const page = document.createElement("div");
  document.body.append(page);
  const record = (event: Event) => seen.push(event.type);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "selectstart"]) {
    page.addEventListener(type, record);
  }

  afterEach(() => {
    seen.length = 0;
    vi.useRealTimers();
  });

  function startGesture(): Event {
    const down = new Event("pointerdown", { bubbles: true, cancelable: true });
    const onDown = (event: Event) => swallowGesture(event as PointerEvent);
    window.addEventListener("pointerdown", onDown, { capture: true, once: true });
    page.dispatchEvent(down);
    return down;
  }

  it("cancels the pointerdown and eats the rest of the gesture", () => {
    const down = startGesture();
    expect(down.defaultPrevented).toBe(true);
    const tail = ["mousedown", "selectstart", "pointerup", "mouseup", "click"].map((type) =>
      fire(page, type),
    );
    expect(tail.every((event) => event.defaultPrevented)).toBe(true);
    expect(seen).toEqual([]);
  });

  it("releases after the click: the next gesture reaches the page", () => {
    startGesture();
    fire(page, "pointerup");
    fire(page, "click");
    fire(page, "pointerdown");
    fire(page, "click");
    expect(seen).toEqual(["pointerdown", "click"]);
  });

  it("releases on a new pointerdown even if no click followed", () => {
    startGesture();
    fire(page, "pointerdown");
    fire(page, "click");
    expect(seen).toEqual(["pointerdown", "click"]);
  });

  it("releases on pointercancel (the touch became a scroll)", () => {
    startGesture();
    fire(page, "pointercancel");
    fire(page, "click");
    expect(seen).toEqual(["click"]);
  });

  it("releases a short while after pointerup when no click arrives", () => {
    vi.useFakeTimers();
    startGesture();
    fire(page, "pointerup");
    vi.advanceTimersByTime(500);
    fire(page, "click");
    expect(seen).toEqual(["click"]);
  });
});
