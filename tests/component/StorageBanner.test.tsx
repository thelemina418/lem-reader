// tests/component/StorageBanner.test.tsx
// Issue #155 — when storage is unavailable, the banner says plainly that
// articles, highlights and notes may not be saved either, not only reading
// settings, and keeps its existing recovery path (dismiss and keep reading).
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StorageBanner } from "../../src/reader/StorageBanner";

describe("StorageBanner (issue #155)", () => {
  it("names articles, highlights and notes as well as settings", () => {
    render(<StorageBanner onDismiss={() => {}} />);
    const banner = screen.getByRole("status");
    expect(
      screen.getByRole("heading", { name: "Your changes can't be saved right now." }),
    ).toBeVisible();
    expect(banner).toHaveTextContent(
      "New articles, highlights, notes and reading settings may not be kept after you close this tab.",
    );
    expect(banner).toHaveTextContent("You can keep reading.");
    // Never leaks storage jargon (T-02-07).
    expect(banner.textContent).not.toMatch(/database|IndexedDB|corrupt/i);
  });

  it("still lets the reader dismiss it and keep reading", async () => {
    const onDismiss = vi.fn();
    render(<StorageBanner onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
