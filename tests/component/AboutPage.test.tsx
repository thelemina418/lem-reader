// tests/component/AboutPage.test.tsx
// Issue #161 — the about pages render as plain semantic documents: one h1
// that names the page (and the document title), h2 sections, a way back to
// the library, and the contacts the issue requires (a takedown contact on
// the terms, a support contact on the support page).
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AboutPage } from "../../src/routes/about/AboutPage";

function sectionNamed(name: RegExp): HTMLElement {
  const heading = screen.getByRole("heading", { level: 2, name });
  return heading.closest("section") as HTMLElement;
}

describe("AboutPage (#161)", () => {
  it("names the page in its one h1 and in the document title", () => {
    render(<AboutPage page="privacy" hasAppHistory={false} />);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Privacy policy",
    ]);
    expect(document.title).toBe("Privacy policy — Keepbook");
    expect(screen.getByRole("main")).not.toBeNull();
  });

  it("offers a keyboard-reachable link back to the library", () => {
    render(<AboutPage page="support" hasAppHistory={false} />);
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe("#/");
  });

  it("focuses the h1 after an in-app navigation, and not on a cold load", () => {
    const { unmount } = render(<AboutPage page="terms" hasAppHistory={false} />);
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { level: 1 }));
    unmount();
    render(<AboutPage page="terms" hasAppHistory={true} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("the privacy policy covers the on-device library, the ingest server and error monitoring", () => {
    render(<AboutPage page="privacy" hasAppHistory={false} />);
    const device = sectionNamed(/on your device/i);
    expect(within(device).getByText(/IndexedDB/)).not.toBeNull();
    const server = sectionNamed(/when you add an article/i);
    expect(within(server).getByText(/does not write the content/i)).not.toBeNull();
    // ADR 0026 — large files pass through storage; the policy must say so.
    expect(within(server).getByText(/private storage/i)).not.toBeNull();
    sectionNamed(/error reports/i);
  });

  // Review P5 — the policy's claims match the code: where each thing is
  // stored, what keys the rate limit, and that the bot check is conditional.
  it("the privacy policy says what local storage holds, that the rate limit uses the IP address, and that the bot check may run", () => {
    render(<AboutPage page="privacy" hasAppHistory={false} />);
    const device = sectionNamed(/on your device/i);
    expect(within(device).getByText(/local storage/)).not.toBeNull();
    expect(within(device).getByText(/back-up reminder/)).not.toBeNull();
    const server = sectionNamed(/when you add an article/i);
    expect(within(server).getByText(/identified by IP address/)).not.toBeNull();
    expect(within(server).getByText(/may also check for automated abuse/)).not.toBeNull();
  });

  it("the terms address stored copies of articles and give a takedown contact", () => {
    render(<AboutPage page="terms" hasAppHistory={false} />);
    const copies = sectionNamed(/saved copies/i);
    expect(within(copies).getByText(/your own device/i)).not.toBeNull();
    const takedown = sectionNamed(/takedown/i);
    const link = within(takedown).getByRole("link", { name: /@/ });
    expect(link.getAttribute("href")).toMatch(/^mailto:/);
  });

  it("the support page gives a support contact", () => {
    render(<AboutPage page="support" hasAppHistory={false} />);
    const link = screen
      .getAllByRole("link")
      .find((a) => a.getAttribute("href")?.startsWith("mailto:"));
    expect(link).toBeDefined();
  });
});
