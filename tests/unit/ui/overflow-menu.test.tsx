// tests/unit/ui/overflow-menu.test.tsx
// Issue #239 — the shared overflow menu: disclosure semantics, Escape and
// outside-press close, choose() returns focus before the action, and the
// placement arithmetic (flip above, clamp to the viewport). Real top-layer
// placement and "opening never moves the page" are Playwright's
// (tests/e2e/library/shelf.spec.ts).
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OverflowMenu, placeOverflowMenu } from "../../../src/ui/OverflowMenu";

const VIEWPORT = { width: 400, height: 800 };
const MENU = { width: 200, height: 150 };

describe("placeOverflowMenu", () => {
  it("opens below, its inline-end edge lined up with the button's", () => {
    const trigger = { left: 300, right: 344, top: 100, bottom: 144 };
    expect(placeOverflowMenu(trigger, MENU, VIEWPORT)).toEqual({
      left: 144,
      top: 148,
      maxHeight: 800 - 8 - 148,
    });
  });

  it("lines up inline-start edges in right-to-left text", () => {
    const trigger = { left: 20, right: 64, top: 100, bottom: 144 };
    expect(placeOverflowMenu(trigger, MENU, VIEWPORT, true).left).toBe(20);
  });

  it("clamps inside the viewport on a narrow screen", () => {
    // A button near the start edge: the end-aligned panel would cross it.
    const nearStart = { left: 10, right: 54, top: 100, bottom: 144 };
    expect(placeOverflowMenu(nearStart, MENU, VIEWPORT).left).toBe(8);
    // RTL near the end edge.
    const nearEnd = { left: 350, right: 394, top: 100, bottom: 144 };
    expect(placeOverflowMenu(nearEnd, MENU, VIEWPORT, true).left).toBe(400 - 8 - 200);
  });

  it("flips above when there is no room below", () => {
    const trigger = { left: 300, right: 344, top: 700, bottom: 744 };
    expect(placeOverflowMenu(trigger, MENU, VIEWPORT)).toEqual({
      left: 144,
      top: 700 - 4 - 150,
      maxHeight: 700 - 4 - 8,
    });
  });

  it("stays below and scrolls inside itself when below has more room than above", () => {
    const tall = { width: 200, height: 2000 };
    const trigger = { left: 300, right: 344, top: 100, bottom: 144 };
    const placed = placeOverflowMenu(trigger, tall, VIEWPORT);
    expect(placed.top).toBe(148);
    expect(placed.maxHeight).toBe(800 - 8 - 148);
  });
});

describe("OverflowMenu", () => {
  function setup(onPick = vi.fn()) {
    render(
      <div>
        <OverflowMenu label="Actions for Tide">
          {({ choose }) => (
            <>
              <li>
                <button type="button" onClick={() => choose(onPick)}>
                  Pick
                </button>
              </li>
              <li>
                <button type="button">Other</button>
              </li>
            </>
          )}
        </OverflowMenu>
        <button type="button">Outside</button>
      </div>,
    );
    return screen.getByRole("button", { name: "Actions for Tide" });
  }

  it("is a disclosure button over a list; items exist only while open", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-haspopup");
    expect(screen.queryByRole("button", { name: "Pick" })).toBeNull();
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const list = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(list.tagName).toBe("UL");
    expect(list).toHaveAttribute("popover", "manual");
    // Tab moves from the button into the actions, in DOM order.
    await user.tab();
    expect(screen.getByRole("button", { name: "Pick" })).toHaveFocus();
  });

  it("Escape closes and returns focus to the button", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    await user.click(trigger);
    await user.tab();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("a click that doesn't focus the button (Safari) still lets Escape close it", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    // fireEvent.click dispatches the click without moving focus, as Safari does.
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("a press or focus outside closes it", async () => {
    const user = userEvent.setup();
    const trigger = setup();
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    await user.tab(); // Pick
    await user.tab(); // Other
    await user.tab(); // Outside
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("choose closes, focuses the button, then runs the action with the button", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn((opener: HTMLElement) => {
      expect(opener).toHaveFocus();
    });
    const trigger = setup(onPick);
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Pick" }));
    expect(onPick).toHaveBeenCalledWith(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });
});
