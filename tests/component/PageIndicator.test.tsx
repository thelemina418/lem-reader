// tests/component/PageIndicator.test.tsx
// Issue #206 — the page indicator is a real <button> that steps through the
// progress measures that apply (CONTEXT.md "Progress measure"). Its name says
// what it shows and what the next press does; the choice is the per-device
// setting (useProgressMeasureChoice → SettingsContext → the debounced Dexie
// save + the localStorage mirror).
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../src/persistence/settingsStore", () => ({
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
}));

import { PageIndicator } from "../../src/reader/PageIndicator";
import { useProgressMeasureChoice } from "../../src/reader/useProgressMeasureChoice";
import type { ProgressMeasureContext } from "../../src/reader/progressMeasure";
import { SettingsProvider } from "../../src/settings/SettingsContext";
import { DEFAULT_SETTINGS } from "../../src/settings/defaults";
import { SETTINGS_MIRROR_KEY } from "../../src/settings/settingsMirror";
import { loadSettings, saveSettings } from "../../src/persistence/settingsStore";
import type { ReaderSettings } from "../../src/content/schema";

const loadMock = vi.mocked(loadSettings);
const saveMock = vi.mocked(saveSettings);

const chapter: ProgressMeasureContext = {
  page: 3,
  pageTotal: 10,
  exactPages: true,
  chapterProgress: 0.2,
  bookProgress: 0.27,
  chapter: { ordinal: 3, total: 12 },
};

/** The reader's wiring: the stored choice in, a press writes it back. */
function Connected({ context }: { context: ProgressMeasureContext }) {
  const { measure, onMeasureChange } = useProgressMeasureChoice();
  return <PageIndicator context={context} measure={measure} onMeasureChange={onMeasureChange} />;
}

function renderConnected(context: ProgressMeasureContext = chapter) {
  return render(
    <SettingsProvider>
      <Connected context={context} />
    </SettingsProvider>,
  );
}

async function settle() {
  // loadSettings resolves on mount; let the provider hydrate.
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  window.localStorage.clear();
  loadMock.mockReset();
  saveMock.mockReset();
  loadMock.mockResolvedValue({ ok: true, settings: { ...DEFAULT_SETTINGS } });
  saveMock.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PageIndicator — the progress-measure button (issue #206)", () => {
  it("is a button named by what it shows and what the next press does", async () => {
    renderConnected();
    await settle();
    const button = screen.getByRole("button", { name: "Page 3 of 10. Show chapter number." });
    expect(button.textContent).toBe("3 of 10");
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.classList.contains("page-indicator")).toBe(true);
    // A control is never hidden from assistive tech.
    expect(button.getAttribute("aria-hidden")).toBeNull();
  });

  it("steps through every measure of a book chapter, then wraps", async () => {
    renderConnected();
    await settle();
    const button = screen.getByRole("button", { name: /Show chapter number\.$/ });
    const seen: Array<[string, string | null]> = [];
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(button);
      seen.push([button.textContent ?? "", button.getAttribute("aria-label")]);
    }
    expect(seen).toEqual([
      ["Chapter 3 of 12", "Chapter 3 of 12. Show book progress."],
      ["27%", "27% of the book. Show pages left."],
      ["7 pages left", "7 pages left in this chapter. Show page number."],
      ["3 of 10", "Page 3 of 10. Show chapter number."],
    ]);
  });

  it("skips the chapter measure for an article that is not a book chapter", async () => {
    renderConnected({ ...chapter, chapter: undefined, bookProgress: 0.2 });
    await settle();
    const button = screen.getByRole("button", { name: "Page 3 of 10. Show article progress." });
    fireEvent.click(button);
    expect(button.textContent).toBe("20%");
    expect(button.getAttribute("aria-label")).toBe("20% of the article. Show pages left.");
  });

  it("persists the choice through the settings record (Dexie save + the mirror)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderConnected();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Show chapter number\.$/ }));
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    const saved = saveMock.mock.calls.at(-1)?.[0] as ReaderSettings | undefined;
    expect(saved?.progressMeasure).toBe("chapter-in-book");
    const mirror = JSON.parse(window.localStorage.getItem(SETTINGS_MIRROR_KEY) ?? "{}");
    expect(mirror.progressMeasure).toBe("chapter-in-book");
  });

  it("shows a stored choice on mount, and falls back to page in chapter where it does not apply", async () => {
    loadMock.mockResolvedValue({
      ok: true,
      settings: { ...DEFAULT_SETTINGS, progressMeasure: "chapter-in-book" },
    });
    const { unmount } = renderConnected();
    await settle();
    expect(
      screen.getByRole("button", { name: "Chapter 3 of 12. Show book progress." }),
    ).toBeTruthy();
    unmount();

    renderConnected({ ...chapter, chapter: undefined });
    await settle();
    // The stored choice is kept (not rewritten) — this article simply has
    // no chapter measure.
    expect(
      screen.getByRole("button", { name: "Page 3 of 10. Show article progress." }),
    ).toBeTruthy();
  });

  it("stays a decorative span when nothing else applies", async () => {
    renderConnected({ ...chapter, chapter: undefined, exactPages: false });
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
    const span = document.querySelector(".page-indicator");
    expect(span?.tagName).toBe("SPAN");
    expect(span?.getAttribute("aria-hidden")).toBe("true");
    expect(span?.textContent).toBe("20%");
  });
});
