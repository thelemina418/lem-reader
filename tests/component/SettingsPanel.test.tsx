// tests/component/SettingsPanel.test.tsx
// Component tests for the SettingsPanel dialog (D2-01). Per Pitfall 2, jsdom
// is NOT authoritative for the <dialog> focus-trap, inert backdrop, or
// focus-restore BEHAVIOR — those are proven by tests/e2e/panel-keyboard.spec.ts
// across Chromium/Firefox/WebKit. Here we assert only application-level
// concerns: open/close state flips, the aria-labelledby contract, the five
// fieldset/legend sections are present with verbatim copy, and the focus-
// restore CALL SITE exists (triggerRef.current?.focus() — Pitfall 1).
//
// Mirrors tests/component/ArticleView.test.tsx conventions: vi.mock hoisting,
// RTL role/label queries, beforeEach mockReset.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import { contrastRatio } from "../../src/settings/customTheme";

// jsdom 25 implements the HTMLDialogElement interface but NOT showModal/close
// behavior (Pitfall 2). We stub the two methods at the prototype level so the
// SettingsPanel effect can exercise its real code paths (the call sites are
// the load-bearing assertions here). The focus-restore behavior itself is
// proven by tests/e2e/panel-keyboard.spec.ts.
beforeEach(() => {
  // Reset documentElement between tests so token writes do not bleed across.
  document.documentElement.className = "";
  document.documentElement.style.cssText = "";
  delete document.documentElement.dataset.theme;

  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  });
});

import { SettingsProvider } from "../../src/settings/SettingsContext";
import { SettingsPanel } from "../../src/reader/SettingsPanel";
import { DEFAULT_SETTINGS } from "../../src/settings/defaults";

function Harness({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <SettingsProvider>
      <SettingsPanel open={open} onClose={onClose} />
    </SettingsProvider>
  );
}

/** Render with every group showing (one shows at a time in use), so a test
 * can reach any control without choosing its group first. */
function renderExpanded(ui: React.ReactElement) {
  const view = render(ui);
  for (const group of view.container.querySelectorAll<HTMLElement>(".settings-group")) {
    group.hidden = false;
  }
  return view;
}

beforeEach(() => window.localStorage.removeItem("lem-settings-group"));

describe("SettingsPanel — structure + aria (D2-01)", () => {
  it("renders a native <dialog> with aria-labelledby='settings-title'", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const dlg = document.querySelector("dialog.settings-panel");
    expect(dlg).not.toBeNull();
    expect(dlg?.getAttribute("aria-labelledby")).toBe("settings-title");
    // The labelledby target exists and carries the verbatim title.
    const title = document.getElementById("settings-title");
    expect(title?.tagName).toBe("H2");
    expect(title?.textContent).toBe("Reading settings");
  });

  it("renders the five fieldset/legend sections with verbatim copy (UI-SPEC §Copywriting)", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const legends = Array.from(document.querySelectorAll("legend")).map(
      (el) => el.textContent?.trim() ?? "",
    );
    // Each legend's text starts with the verbatim section name (size/measure
    // legends include the visible numeric readout).
    expect(legends.some((l) => l.startsWith("Typeface"))).toBe(true);
    expect(legends.some((l) => l.startsWith("Text size"))).toBe(true);
    expect(legends.some((l) => l.startsWith("Reading width"))).toBe(true);
    expect(legends.some((l) => l.startsWith("Spacing"))).toBe(true);
    expect(legends.some((l) => l.startsWith("Theme"))).toBe(true);
  });

  it("renders every Typeface/Spacing/Theme radio option verbatim", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    // RTL can query radios by role + name (the <span> text inside the label).
    for (const name of ["Serif", "Sans", "Dyslexia-friendly"]) {
      expect(screen.getByRole("radio", { name })).not.toBeNull();
    }
    for (const name of ["Compact", "Comfortable", "Spacious"]) {
      expect(screen.getByRole("radio", { name })).not.toBeNull();
    }
    // Issue #169 — the theme group lists theme FAMILIES (one radio group);
    // the Light / Dark / Match system appearance is its own group.
    const themeGroup = screen.getByRole("group", { name: /^Theme/ });
    expect(
      within(themeGroup)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Reading Room", "Paper", "Marxism", "High Contrast"]);
    // Issue #171 — no custom theme until the reader duplicates one.
    expect(
      within(themeGroup).getByRole("button", { name: "Duplicate Reading Room" }),
    ).toBeEnabled();
    const appearanceGroup = screen.getByRole("group", { name: /^Light or dark/ });
    expect(
      within(appearanceGroup)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Light", "Dark", "Match system"]);
    // A brand-new reader matches the system.
    expect(appearanceRadio("Match system")).toBeChecked();
    // The retired pride themes are gone from the picker (ADR 0022).
    expect(screen.queryByRole("radio", { name: /pride/i })).toBeNull();
  });

  it("renders the size and reading-width ranges with the default readouts", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const size = screen.getByRole("slider", { name: /Text size/i });
    const measure = screen.getByRole("slider", { name: /Reading width/i });
    expect(size.getAttribute("aria-valuenow")).toBe(String(DEFAULT_SETTINGS.size));
    expect(measure.getAttribute("aria-valuenow")).toBe(String(DEFAULT_SETTINGS.measure));
    // Visible numeric readouts (UI-SPEC §Interaction 9 — survive forced-colors).
    expect(screen.getByText(`${DEFAULT_SETTINGS.size} px`)).not.toBeNull();
    expect(screen.getByText(`${DEFAULT_SETTINGS.measure} ch`)).not.toBeNull();
  });

  it("the close × carries aria-label='Close reading settings' and the Reset button reads 'Reset to defaults'", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    expect(screen.getByRole("button", { name: "Close reading settings" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Reset to defaults" })).not.toBeNull();
  });
});

// ── Issue #169 — theme and appearance are independent choices ──────────────
describe("SettingsPanel — theme × appearance (issue #169)", () => {
  it("choosing a theme keeps the appearance; choosing an appearance keeps the theme", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => {
      fireEvent.click(themeRadio("Marxism"));
    });
    expect(document.documentElement.dataset.theme).toBe("marxism-dark");
    expect(appearanceRadio("Dark")).toBeChecked();
    act(() => {
      fireEvent.click(appearanceRadio("Light"));
    });
    expect(document.documentElement.dataset.theme).toBe("marxism-light");
    expect(themeRadio("Marxism")).toBeChecked();
  });

  it("Paper + Dark paints Paper's own Dark version, with no borrowed-version note (#170)", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(themeRadio("Paper"));
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("paper-dark");
    expect(screen.queryByText(/still being made/)).toBeNull();
  });

  it("High Contrast follows the appearance like every other theme (#170)", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(themeRadio("High Contrast"));
      fireEvent.click(appearanceRadio("Light"));
    });
    expect(document.documentElement.dataset.theme).toBe("high-contrast-light");
    act(() => {
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("high-contrast-dark");
    expect(themeRadio("High Contrast")).toBeChecked();
  });
});

describe("SettingsPanel — open/close state", () => {
  it("calls showModal() when open flips false→true and close() when it flips back", () => {
    const { rerender } = renderExpanded(<Harness open={false} onClose={() => undefined} />);
    const dlg = document.querySelector("dialog.settings-panel") as HTMLDialogElement;
    expect(dlg.open).toBe(false);
    expect(HTMLDialogElement.prototype.showModal).not.toHaveBeenCalled();

    rerender(<Harness open={true} onClose={() => undefined} />);
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);
    expect(dlg.open).toBe(true);

    rerender(<Harness open={false} onClose={() => undefined} />);
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalled();
    expect(dlg.open).toBe(false);
  });

  it("fires onClose when the dialog 'close' event dispatches (Esc/scrim)", () => {
    const onClose = vi.fn();
    renderExpanded(<Harness open={true} onClose={onClose} />);
    const dlg = document.querySelector("dialog.settings-panel") as HTMLDialogElement;
    // Simulate the browser firing `close` (Esc / scrim click / × click).
    dlg.dispatchEvent(new Event("close"));
    expect(onClose).toHaveBeenCalled();
  });
});

// Backdrop scrim dismissal (quick task 260908-o0w). jsdom cannot hit-test
// the ::backdrop (Pitfall 2 — real-browser proof lives in
// tests/e2e/scrim-dismiss.spec.ts), so the listener logic is exercised
// directly: a scrim click is a native click dispatched on the dialog
// element itself (the listener sees target === dialog), and the negative
// case is the same bubbling click dispatched on the .settings-panel-inner
// wrapper (target = a descendant — visible-content clicks never dismiss).
describe("SettingsPanel — backdrop scrim dismissal (260908-o0w)", () => {
  it("a click whose target is the dialog element itself calls onClose", () => {
    const onClose = vi.fn();
    renderExpanded(<Harness open={true} onClose={onClose} />);
    const dlg = screen.getByRole("dialog", {
      name: "Reading settings",
    }) as HTMLDialogElement;
    dlg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a bubbling click on the .settings-panel-inner wrapper does NOT call onClose", () => {
    const onClose = vi.fn();
    renderExpanded(<Harness open={true} onClose={onClose} />);
    const dlg = screen.getByRole("dialog", {
      name: "Reading settings",
    }) as HTMLDialogElement;
    const inner = dlg.querySelector(".settings-panel-inner");
    expect(inner).not.toBeNull();
    inner!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

// Source-level invariant (Pitfall 1 / A11Y-02): the focus-restore CALL SITE
// must exist. jsdom cannot replicate the actual focus-restore behavior
// (Pitfall 2 — that is a Playwright assertion), but the call site presence is
// the load-bearing guard. This test fails if a future refactor drops the line.
//
// Vite's ?raw import (works in vitest) sidesteps @types/node — we read the
// module source as a string at import time.
import settingsPanelSource from "../../src/reader/SettingsPanel.tsx?raw";

/** Issue #169 — a theme-family radio, scoped to the Theme group (the
 * progress ribbon also has a "Custom" radio). */
function themeRadio(name: string) {
  return within(screen.getByRole("group", { name: /^Theme/ })).getByRole("radio", { name });
}
/** A Light / Dark / Match system radio. */
function appearanceRadio(name: string) {
  return within(screen.getByRole("group", { name: /^Light or dark/ })).getByRole("radio", { name });
}

describe("SettingsPanel — focus-restore call site (Pitfall 1)", () => {
  it("contains `triggerRef.current?.focus()` in the close listener", () => {
    expect(settingsPanelSource).toContain("triggerRef.current?.focus()");
    // Sanity: there is also a showModal call (the trap-enabler).
    expect(settingsPanelSource).toContain(".showModal()");
  });
});

// ── Issues #86/#120/#171 — named custom themes + the side-by-side builder ──
// jsdom is NOT authoritative for color rendering; these tests pin the
// APPLICATION wiring only: duplicate/rename/delete, the picker listing,
// version independence, the inline token writes applyTheme performs
// (string-level), the hex commit/draft contract, the contrast guardrail
// affordances, and the two reset semantics. The real browser proof (labels,
// focus, visibility, computed colors) lives in
// tests/e2e/chrome/custom-theme.spec.ts.
describe("SettingsPanel — named custom themes + builder (issues #86/#120/#171)", () => {
  // The settings mirror (localStorage) would otherwise carry one test's
  // custom themes into the next provider's first render.
  beforeEach(() => window.localStorage.clear());

  const inlineToken = (prop: string) => document.documentElement.style.getPropertyValue(prop);

  function builderIn(doc: ParentNode): Element | null {
    return doc.querySelector("details.custom-theme-builder");
  }

  /** One version's editor group ("Light version" / "Dark version"). */
  function version(name: "Light" | "Dark") {
    return within(screen.getByRole("group", { name: `${name} version` }));
  }

  /** Duplicate Reading Room in the given appearance and wait for the editor
   * of the new "Reading Room copy" theme. */
  async function duplicateReadingRoom(appearance: "Light" | "Dark" = "Light"): Promise<void> {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(appearanceRadio(appearance));
      fireEvent.click(screen.getByRole("button", { name: "Duplicate Reading Room" }));
    });
    await screen.findByText("Customize colors");
  }

  it("Duplicate makes a named copy with BOTH versions, lists it after the built-ins, and shows it", async () => {
    await duplicateReadingRoom("Light");
    const themeGroup = screen.getByRole("group", { name: /^Theme/ });
    expect(
      within(themeGroup)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Reading Room", "Paper", "Marxism", "High Contrast", "Reading Room copy"]);
    expect(themeRadio("Reading Room copy")).toBeChecked();
    expect(document.documentElement.dataset.theme).toBe("custom-light");
    // Seeded from Reading Room's Light version — the 5 stored tokens land
    // inline (decision #73: the inline writes ARE the theme).
    expect(inlineToken("--surface")).toBe("#f7f7f5");
    expect(inlineToken("--ink")).toBe("#1c1f1d");
    expect(inlineToken("--highlight")).toMatch(/^#[0-9a-f]{6}$/);
    // Both versions are on screen side by side, each from its own seed.
    expect((version("Light").getByLabelText("Surface hex value") as HTMLInputElement).value).toBe(
      "#f7f7f5",
    );
    expect((version("Dark").getByLabelText("Surface hex value") as HTMLInputElement).value).toBe(
      "#141a17",
    );
    // The fresh duplicate opens its editor with focus in the name field.
    const name = screen.getByLabelText("Theme name") as HTMLInputElement;
    expect(name.value).toBe("Reading Room copy");
    await waitFor(() => expect(document.activeElement).toBe(name));
    // The appearance never changed.
    expect(appearanceRadio("Light")).toBeChecked();
  });

  it("every color picker and hex field carries an accessible name, in both versions", async () => {
    await duplicateReadingRoom();
    for (const which of ["Light", "Dark"] as const) {
      for (const label of ["Surface", "Raised surface", "Text", "Accent", "Hairline"]) {
        expect(version(which).getByLabelText(`${label} color`)).not.toBeNull();
        expect(version(which).getByLabelText(`${label} hex value`)).not.toBeNull();
      }
    }
  });

  // Issue #146/#164 — the chrome rows group under one plainly named fieldset
  // per version; every row keeps the A11Y-05 rule (a visible text label).
  it("groups the four chrome rows under a 'Frame' fieldset in each version (#146, #164)", async () => {
    await duplicateReadingRoom();
    const groups = document.querySelectorAll("fieldset.custom-theme-group");
    expect(groups).toHaveLength(2);
    for (const which of ["Light", "Dark"] as const) {
      const frame = within(version(which).getByRole("group", { name: "Frame" }));
      for (const label of [
        "Header background",
        "Header text",
        "Selected background",
        "Borders and focus",
      ]) {
        expect(frame.getByLabelText(`${label} color`)).not.toBeNull();
        expect(frame.getByLabelText(`${label} hex value`)).not.toBeNull();
      }
    }
  });

  // Issue #164 — the editing UI stays visual: no numerical contrast
  // readouts, no room terminology, and silence while the colors are fine.
  it("shows no contrast numbers or room terminology, and stays silent while colors are fine (#164)", async () => {
    await duplicateReadingRoom();
    const panel = document.querySelector("dialog.settings-panel");
    // "Reading Room" is a theme NAME (#169), not the builder's room metaphor.
    expect(panel?.textContent).not.toMatch(/(?<!reading )room|lit board|brass|\bband\b/i);
    expect(panel?.textContent).not.toMatch(/\d:\d/);
    expect(screen.queryByText(/hard to read/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Improve readability/ })).toBeNull();
  });

  it("an untouched chrome row shows its DERIVED value; editing stores it (#146 derive-until-edited)", async () => {
    await duplicateReadingRoom();
    const band = version("Light").getByLabelText("Header background hex value") as HTMLInputElement;
    expect(band.value).toMatch(/^#[0-9a-f]{6}$/);
    expect(band.value).not.toBe("#1d3128"); // derived, not the Daylight literal copied
    act(() => {
      fireEvent.change(band, { target: { value: "#223344" } });
    });
    expect(inlineToken("--board")).toBe("#223344");
    expect(band.value).toBe("#223344");
  });

  it("a non-green accent repaints the band inline — never the preset enamel (#146)", async () => {
    await duplicateReadingRoom();
    const before = inlineToken("--board");
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Accent hex value"), {
        target: { value: "#a12345" },
      });
    });
    expect(inlineToken("--accent")).toBe("#a12345");
    const after = inlineToken("--board");
    expect(after).toMatch(/^#[0-9a-f]{6}$/);
    expect(after).not.toBe(before);
    expect(after).not.toBe("#1d3128");
  });

  it("warns per version and Improve readability moves only the metal (#164)", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Raised surface hex value"), {
        target: { value: "#3a775f" },
      });
      fireEvent.change(version("Light").getByLabelText("Borders and focus hex value"), {
        target: { value: "#3a775f" },
      });
    });
    expect(
      await screen.findByText(/Some color combinations in the Light version may be hard to read\./),
    ).not.toBeNull();
    // The Dark version is untouched and stays silent.
    expect(screen.queryByText(/Dark version may be hard to read/)).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Improve readability (Light)" }));
    });
    await waitFor(() => {
      expect(screen.queryByText(/hard to read/)).toBeNull();
    });
    expect(inlineToken("--surface-raised")).toBe("#3a775f");
    expect(inlineToken("--brass")).not.toBe("#3a775f");
    expect(
      contrastRatio(inlineToken("--brass"), inlineToken("--surface-raised")),
    ).toBeGreaterThanOrEqual(3);
  });

  it("a hard-to-read text pair warns; Improve readability restores the offending pair only (#164)", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Text hex value"), {
        target: { value: "#f7f7f5" },
      });
    });
    expect(await screen.findByText(/hard to read/)).not.toBeNull();
    // Correction is never automatic (#164).
    expect(inlineToken("--ink")).toBe("#f7f7f5");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Improve readability (Light)" }));
    });
    await waitFor(() => {
      expect(screen.queryByText(/hard to read/)).toBeNull();
    });
    expect(contrastRatio(inlineToken("--ink"), inlineToken("--surface"))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(inlineToken("--surface")).toBe("#f7f7f5");
    expect(inlineToken("--accent")).toBe("#22604a");
  });

  it("a valid hex commit applies inline and snaps; an incomplete one keeps the draft only", async () => {
    await duplicateReadingRoom();
    const hex = version("Light").getByLabelText("Text hex value") as HTMLInputElement;
    act(() => {
      fireEvent.change(hex, { target: { value: "#12" } });
    });
    expect(inlineToken("--ink")).toBe("#1c1f1d");
    expect(hex.value).toBe("#12");
    act(() => {
      fireEvent.change(hex, { target: { value: "#123456" } });
    });
    expect(inlineToken("--ink")).toBe("#123456");
    expect(hex.value).toBe("#123456");
  });

  it("the versions are independent: each keeps its own edits; the appearance picks which paints", async () => {
    await duplicateReadingRoom("Light");
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Text hex value"), {
        target: { value: "#123456" },
      });
      fireEvent.change(version("Dark").getByLabelText("Text hex value"), {
        target: { value: "#654321" },
      });
    });
    // Light shows: the Dark edit never rode in.
    expect(inlineToken("--ink")).toBe("#123456");
    expect(inlineToken("--surface")).toBe("#f7f7f5");
    act(() => {
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("custom-dark");
    expect(inlineToken("--ink")).toBe("#654321");
    expect(inlineToken("--surface")).toBe("#141a17");
  });

  it("switching to a built-in and back RESUMES the custom theme's stored versions", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Text hex value"), {
        target: { value: "#123456" },
      });
    });
    act(() => {
      fireEvent.click(themeRadio("Paper"));
    });
    expect(document.documentElement.dataset.theme).toBe("sepia");
    expect(inlineToken("--ink")).toBe("");
    expect(builderIn(document)).toBeNull();
    act(() => {
      fireEvent.click(themeRadio("Reading Room copy"));
    });
    expect(document.documentElement.dataset.theme).toBe("custom-light");
    expect(inlineToken("--ink")).toBe("#123456");
  });

  it("Reset Light to base colors restores that version's seed while staying custom", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.change(version("Light").getByLabelText("Text hex value"), {
        target: { value: "#123456" },
      });
      fireEvent.change(version("Dark").getByLabelText("Text hex value"), {
        target: { value: "#654321" },
      });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Reset Light to base colors" }));
    });
    expect(document.documentElement.dataset.theme).toBe("custom-light");
    expect(inlineToken("--ink")).toBe("#1c1f1d");
    // The Dark version keeps its edit.
    expect((version("Dark").getByLabelText("Text hex value") as HTMLInputElement).value).toBe(
      "#654321",
    );
  });

  it("rename relabels the picker row; an emptied name restores on leaving the field", async () => {
    await duplicateReadingRoom();
    const name = screen.getByLabelText("Theme name") as HTMLInputElement;
    act(() => {
      fireEvent.change(name, { target: { value: "Evening" } });
    });
    expect(themeRadio("Evening")).toBeChecked();
    act(() => {
      fireEvent.change(name, { target: { value: "   " } });
    });
    expect(themeRadio("Evening")).toBeChecked();
    act(() => {
      fireEvent.blur(name);
    });
    expect(name.value).toBe("Evening");
  });

  it("duplicating a custom theme copies both of its versions", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.change(version("Dark").getByLabelText("Text hex value"), {
        target: { value: "#654321" },
      });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Duplicate Reading Room copy" }));
    });
    await waitFor(() => expect(themeRadio("Reading Room copy copy")).toBeChecked());
    expect((version("Dark").getByLabelText("Text hex value") as HTMLInputElement).value).toBe(
      "#654321",
    );
  });

  it("Delete asks first, then falls back to the source theme with the appearance kept", async () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(themeRadio("Marxism"));
      fireEvent.click(appearanceRadio("Dark"));
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Duplicate Marxism" }));
    });
    await screen.findByText("Customize colors");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Delete theme" }));
    });
    expect(
      screen.getByText("Delete “Marxism copy”? This device switches to Marxism."),
    ).not.toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep theme" })),
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });
    expect(themeRadio("Marxism")).toBeChecked();
    expect(document.documentElement.dataset.theme).toBe("marxism-dark");
    expect(appearanceRadio("Dark")).toBeChecked();
    expect(builderIn(document)).toBeNull();
    expect(screen.queryByRole("radio", { name: "Marxism copy" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(themeRadio("Marxism")));
  });

  it("the panel-wide Reset drops every custom theme (the defaults carry none)", async () => {
    await duplicateReadingRoom();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    });
    expect(builderIn(document)).toBeNull();
    expect(screen.queryByRole("radio", { name: "Reading Room copy" })).toBeNull();
  });
});

// Verify the SettingsContext integration — a radio change rewrites the token.
// (Live-apply logic lives in SettingsContext; this asserts the wiring.)
describe("SettingsPanel — live-apply wiring (D2-03)", () => {
  it("selecting the 'Dark' appearance writes data-theme='dark' (Reading Room Dark) on <html>", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    act(() => {
      fireEvent.click(themeRadio("Reading Room"));
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("clicking Reset to defaults restores the D-07 baseline tokens", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    // Perturb state first.
    act(() => {
      fireEvent.click(themeRadio("Reading Room"));
      fireEvent.click(appearanceRadio("Dark"));
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    // Per 02-04 gap 2, applyTheme now writes the --font-size custom property
    // (consumed by the body rule via var()) instead of the bare font-size
    // property the body rule overrode.
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("18px");
  });
});

// ── Issue #43 (O8) — the read-aloud voice + rate controls ────────────────────

describe("SettingsPanel — read-aloud controls (issue #43, O8)", () => {
  function stubSpeech(voices: Array<Record<string, unknown>>): void {
    Object.defineProperty(window, "speechSynthesis", {
      value: { getVoices: () => voices },
      configurable: true,
      writable: true,
    });
  }

  it("without speechSynthesis the section degrades to a calm help line (no dead controls)", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    expect(screen.getByText(/Read aloud is only supported in Chromium/)).not.toBeNull();
    expect(screen.queryByRole("combobox", { name: "Read-aloud voice" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Read-aloud rate" })).toBeNull();
  });

  it("with speech: the probed FILTERED local-voice list renders (remote voices filtered)", async () => {
    stubSpeech([
      { voiceURI: "cloud", name: "Cloud Voice", lang: "en", localService: false },
      { voiceURI: "zora", name: "Zora", lang: "fr", localService: true },
    ]);
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const select = screen.getByRole("combobox", { name: "Read-aloud voice" });
    // The probed list arrived: the system default + the LOCAL voice only.
    await screen.findByRole("option", { name: "Zora (fr)" });
    const optionLabels = Array.from(select.querySelectorAll("option")).map(
      (o) => o.textContent ?? "",
    );
    expect(optionLabels).toContain("System default voice");
    expect(optionLabels).toContain("Zora (fr)");
    expect(optionLabels).not.toContain("Cloud Voice (en)");
  });

  it("the rate control spans 0.5–3 and applies a stepped change", async () => {
    stubSpeech([]);
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const rate = screen.getByRole("slider", { name: "Read-aloud rate" });
    expect(rate.getAttribute("min")).toBe("0.5");
    expect(rate.getAttribute("max")).toBe("3");
    expect(rate.getAttribute("step")).toBe("0.25");
    expect(rate.getAttribute("aria-valuenow")).toBe("1");
    fireEvent.change(rate, { target: { value: "1.5" } });
    // The value rides the live settings state (the debounced Dexie save is
    // the seam's own concern — the control's job is the state flip).
    await screen.findByText("1.5×");
    expect(rate.getAttribute("aria-valuenow")).toBe("1.5");
  });

  it("picking a voice updates the select's live value", async () => {
    stubSpeech([{ voiceURI: "zora", name: "Zora", lang: "fr", localService: true }]);
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const select = await screen.findByRole("combobox", { name: "Read-aloud voice" });
    fireEvent.change(select, { target: { value: "zora" } });
    expect((select as HTMLSelectElement).value).toBe("zora");
  });
});

describe("SettingsPanel — groups and search", () => {
  const tab = (name: string) => screen.getByRole("tab", { name });
  const shown = () => screen.getAllByRole("tabpanel").map((panel) => panel.id);

  it("shows one group at a time, Text first, and reopens on the last one", () => {
    const { rerender, unmount } = render(<Harness open={true} onClose={() => undefined} />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Text",
      "Theme",
      "Pages",
      "Keyboard",
      "Highlights",
      "Read-aloud",
      "Library",
      "Your data",
    ]);
    expect(shown()).toEqual(["settings-group-text"]);
    fireEvent.click(tab("Library"));
    expect(shown()).toEqual(["settings-group-library"]);
    expect(tab("Library")).toHaveAttribute("aria-selected", "true");
    rerender(<Harness open={false} onClose={() => undefined} />);
    rerender(<Harness open={true} onClose={() => undefined} />);
    expect(shown()).toEqual(["settings-group-library"]);
    unmount();
    render(<Harness open={true} onClose={() => undefined} />);
    expect(shown()).toEqual(["settings-group-library"]);
  });

  it("arrows, Home and End move between the groups, around the ends", () => {
    render(<Harness open={true} onClose={() => undefined} />);
    tab("Text").focus();
    for (const [key, name] of [
      ["ArrowDown", "Theme"],
      ["ArrowUp", "Text"],
      ["ArrowUp", "Your data"],
      ["ArrowRight", "Text"],
      ["End", "Your data"],
      ["Home", "Text"],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(document.activeElement).toBe(tab(name));
      expect(tab(name)).toHaveAttribute("aria-selected", "true");
    }
  });

  it("search finds settings in every group; Escape clears it; a group leaves it", () => {
    render(<Harness open={true} onClose={() => undefined} />);
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    const missed = (name: string) =>
      screen.getByRole("group", { name, hidden: true }).closest("[data-search-miss]") !== null;
    fireEvent.change(search, { target: { value: "scrolling  BLOCK" } });
    expect(missed("Block stepping in scrolling")).toBe(false);
    expect(missed("Typeface")).toBe(true);
    // A group's own name brings all of it.
    fireEvent.change(search, { target: { value: "library" } });
    expect(missed("Books shown as")).toBe(false);
    expect(missed("Review contents before adding")).toBe(false);
    fireEvent.change(search, { target: { value: "zebra" } });
    expect(screen.getByText("No settings match “zebra”.")).toBeInTheDocument();

    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(false);
    expect(search).toHaveValue("");
    expect(shown()).toEqual(["settings-group-text"]);
    expect(missed("Typeface")).toBe(false);

    fireEvent.change(search, { target: { value: "margin" } });
    fireEvent.click(tab("Theme"));
    expect(search).toHaveValue("");
    expect(shown()).toEqual(["settings-group-theme"]);
    expect(missed("Theme")).toBe(false);
  });

  it("Enter in the search goes to the first setting found", () => {
    render(<Harness open={true} onClose={() => undefined} />);
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "animate page" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Animate page turns" }),
    );
  });
});

// Issue #198 — the Settings-launch focus targets for the slot editor.
describe("SettingsPanel — highlight-slot focus targets (issue #198)", () => {
  const highlightsShown = () =>
    expect(screen.getAllByRole("tabpanel").map((p) => p.id)).toEqual(["settings-group-highlights"]);

  it('"highlight-slots" expands Highlights and focuses the slot editor heading', () => {
    render(
      <SettingsProvider>
        <SettingsPanel open={true} onClose={() => undefined} initialFocus="highlight-slots" />
      </SettingsProvider>,
    );
    highlightsShown();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Slots" }));
    // No slot editor is expanded: the reader starts from the list.
    expect(screen.queryByLabelText("Slot 2 name")).toBeNull();
  });

  it("{ slotName } expands that slot's editor and focuses its name field", () => {
    render(
      <SettingsProvider>
        <SettingsPanel
          open={true}
          onClose={() => undefined}
          initialFocus={{ slotName: "slot-2" }}
        />
      </SettingsProvider>,
    );
    highlightsShown();
    expect(document.activeElement).toBe(screen.getByLabelText("Slot 2 name"));
  });
});

// Issue #207 — "Books shown as: Covers | Rows", per device, Covers by default.
describe("SettingsPanel — books shown as (issue #207)", () => {
  it("offers Covers and Rows, Covers chosen by default", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const group = screen.getByRole("group", { name: "Books shown as" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Covers", "Rows"]);
    expect(within(group).getByRole("radio", { name: "Covers" })).toBeChecked();
    expect(group).toHaveAccessibleDescription(
      "Covers puts your books on a shelf of covers. Rows lists them one per row, like your articles.",
    );
  });

  it("choosing Rows is kept with this device's settings", async () => {
    window.localStorage.removeItem("lem-settings-mirror-v1");
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const group = screen.getByRole("group", { name: "Books shown as" });
    fireEvent.click(within(group).getByRole("radio", { name: "Rows" }));
    expect(within(group).getByRole("radio", { name: "Rows" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Covers" })).not.toBeChecked();
    await waitFor(() => {
      const mirror = JSON.parse(window.localStorage.getItem("lem-settings-mirror-v1") ?? "{}");
      expect(mirror.booksShownAs).toBe("rows");
    });
  });
});

// Issue #208 — "Review contents before adding: Always | When uncertain |
// Never", per device, When uncertain by default.
describe("SettingsPanel — review contents before adding (issue #208)", () => {
  it("offers three choices, When uncertain chosen by default", () => {
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const group = screen.getByRole("group", { name: "Review contents before adding" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Always", "When uncertain", "Never"]);
    expect(within(group).getByRole("radio", { name: "When uncertain" })).toBeChecked();
  });

  it("choosing Always is kept with this device's settings", async () => {
    window.localStorage.removeItem("lem-settings-mirror-v1");
    renderExpanded(<Harness open={true} onClose={() => undefined} />);
    const group = screen.getByRole("group", { name: "Review contents before adding" });
    fireEvent.click(within(group).getByRole("radio", { name: "Always" }));
    await waitFor(() => {
      const mirror = JSON.parse(window.localStorage.getItem("lem-settings-mirror-v1") ?? "{}");
      expect(mirror.reviewContents).toBe("always");
    });
  });
});

// Issue #161 — the about pages are linked from the panel, which every
// destination can open. Following a link closes the panel so the page it
// opens is not hidden behind the modal dialog.
describe("SettingsPanel — About links (#161)", () => {
  it("lists Privacy, Terms and Support as links to their pages", () => {
    render(<Harness open={true} onClose={() => undefined} />);
    const nav = screen.getByRole("navigation", { name: "About Keepbook" });
    const links = within(nav)
      .getAllByRole("link")
      .map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Privacy", "#/privacy"],
      ["Terms", "#/terms"],
      ["Support", "#/support"],
    ]);
  });

  it("following an About link closes the panel", () => {
    const onClose = vi.fn();
    render(<Harness open={true} onClose={onClose} />);
    const nav = screen.getByRole("navigation", { name: "About Keepbook" });
    fireEvent.click(within(nav).getByRole("link", { name: "Terms" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
