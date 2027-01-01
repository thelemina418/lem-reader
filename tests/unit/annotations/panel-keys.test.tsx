// CONTEXT.md "Annotation panel" / "Slot tap" — the panel's plain keys: a
// slot's digit applies that slot, C copies, D or Delete deletes (A adjusts;
// its button only exists on a reading surface, so the positive path lives in
// tests/e2e/annotations/panel-keys.spec.ts). Each key presses its button, so
// it acts only while that button is offered; never in a text field, never
// during the delete confirmation. Semantic-only (jsdom).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import {
  HighlightOverlayProvider,
  useHighlightOverlay,
} from "../../../src/reader/annotations/HighlightOverlay";
import { NotePopover } from "../../../src/reader/annotations/NotePopover";
import { deleteHighlight, setHighlightColor } from "../../../src/persistence/highlightsStore";
import type { Block, CanonicalArticle } from "../../../src/content/types";

const article: CanonicalArticle = {
  id: "test-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/test",
    title: "Test Article",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks: [{ kind: "paragraph", content: [{ text: "Hello world.", marks: [] }] } as Block],
  footnotes: [],
};

const mockData = vi.hoisted(() => ({
  highlightRecord: {
    schemaVersion: 1 as const,
    id: "hl-test-1",
    articleId: "test-article",
    revision: 1,
    position: { start: 0, end: 5 },
    quote: { prefix: "", exact: "Hello", suffix: " world." },
    createdAt: "2026-08-07T12:00:00Z",
  },
  note: null as null | {
    schemaVersion: 1;
    id: string;
    highlightId: string;
    text: string;
    updatedAt: string;
  },
}));

vi.mock("../../../src/persistence/highlightsStore", () => ({
  loadHighlights: vi.fn().mockResolvedValue({ ok: true, highlights: [mockData.highlightRecord] }),
  saveHighlight: vi.fn().mockResolvedValue(undefined),
  deleteHighlight: vi.fn().mockResolvedValue(undefined),
  setHighlightColor: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/persistence/notesStore", () => ({
  loadNote: vi.fn(async () => mockData.note),
  saveNote: vi.fn().mockResolvedValue(undefined),
  deleteNote: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/ingestion/library/tagsStore", () => ({
  loadTagStats: vi.fn().mockResolvedValue([]),
  setArticleTags: vi.fn().mockResolvedValue(undefined),
  setHighlightTags: vi.fn(async (_id: string, tags: string[]) => tags),
  deriveTagStats: vi.fn().mockReturnValue([]),
}));
vi.mock("../../../src/content/normalizeText", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/content/normalizeText")>();
  return { ...actual, resolveQuoteSelector: vi.fn().mockReturnValue({ start: 0, end: 5 }) };
});
vi.mock("../../../src/annotations/capture", () => ({
  captureSelection: vi.fn().mockReturnValue({ ok: false, reason: "empty" }),
}));
vi.mock("../../../src/annotations/overlap", () => ({
  rangesOverlap: vi.fn().mockReturnValue(false),
}));

if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal =
    HTMLDialogElement.prototype.showModal ??
    function showDialogPolyfill(this: HTMLDialogElement) {
      this.open = true;
    };
  HTMLDialogElement.prototype.close =
    HTMLDialogElement.prototype.close ??
    function closeDialogPolyfill(this: HTMLDialogElement) {
      if (!this.open) return;
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
}

/** Opens the panel straight into the note (N, Highlight + note). */
function NoteOpener() {
  const { setOpenPopoverFor } = useHighlightOverlay();
  useEffect(() => setOpenPopoverFor("hl-test-1"), [setOpenPopoverFor]);
  return null;
}
/** Opens the panel the way activating a mark does (controls first). */
function ControlsOpener() {
  const { setControlsFor } = useHighlightOverlay();
  useEffect(
    () => setControlsFor({ id: "hl-test-1", rect: new DOMRect(8, 60, 40, 20), focus: true }),
    [setControlsFor],
  );
  return null;
}

function renderPanel(opener: "note" | "controls") {
  return render(
    <HighlightOverlayProvider article={article}>
      {opener === "note" ? <NoteOpener /> : <ControlsOpener />}
      <NotePopover />
    </HighlightOverlayProvider>,
  );
}

function noteRecord(text: string) {
  return {
    schemaVersion: 1 as const,
    id: "note-test-1",
    highlightId: "hl-test-1",
    text,
    updatedAt: "2026-08-07T12:00:00Z",
  };
}

const noteField = () => document.querySelector<HTMLTextAreaElement>("#highlight-popover-textarea")!;

afterEach(() => {
  mockData.note = null;
  vi.clearAllMocks();
});

async function openOnControls() {
  renderPanel("controls");
  const done = await screen.findByRole("button", { name: "Done" });
  return done;
}

/** Dispatch a keydown on `el`; returns whether the panel claimed it. */
function press(el: Element, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("annotation panel — a slot's digit applies the slot (slot tap)", () => {
  it("2 applies slot 2 to the open highlight and the panel stays open", async () => {
    const done = await openOnControls();
    expect(press(done, "2")).toBe(true);
    await waitFor(() => expect(setHighlightColor).toHaveBeenCalledTimes(1));
    expect(vi.mocked(setHighlightColor).mock.calls[0]![0]).toBe("hl-test-1");
    expect(vi.mocked(setHighlightColor).mock.calls[0]![1]).toBe("yellow");
    expect(screen.getByRole("dialog", { name: "Highlight" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("a digit with no slot does nothing", async () => {
    const done = await openOnControls(); // five shipped slots
    expect(press(done, "7")).toBe(false);
    expect(press(done, "0")).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(setHighlightColor).not.toHaveBeenCalled();
  });

  it("a held (repeating) or modified digit does nothing", async () => {
    const done = await openOnControls();
    expect(press(done, "2", { repeat: true })).toBe(false);
    expect(press(done, "2", { ctrlKey: true })).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(setHighlightColor).not.toHaveBeenCalled();
  });

  it("in the tag input a digit types", async () => {
    await openOnControls();
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(".highlight-popover input");
      expect(el).not.toBeNull();
      return el!;
    });
    act(() => input.focus());
    expect(press(input, "2")).toBe(false);
    expect(setHighlightColor).not.toHaveBeenCalled();
  });

  it("the panel's pills announce their digits", async () => {
    await openOnControls();
    const pills = document.querySelectorAll(".highlight-popover .highlight-slot-choice");
    expect(Array.from(pills, (p) => p.getAttribute("aria-keyshortcuts"))).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
  });
});

describe("annotation panel — C copies", () => {
  it("C copies the passage and confirms", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const done = await openOnControls();
    expect(press(done, "c")).toBe(true);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Hello"));
    await screen.findByText("Copied.");
  });

  it("Copy announces C and underlines it in its floating name", async () => {
    await openOnControls();
    const copy = screen.getByRole("button", { name: "Copy highlight" });
    expect(copy.getAttribute("aria-keyshortcuts")).toBe("C Shift+C");
    fireEvent.mouseEnter(copy);
    const tip = copy.parentElement!.querySelector(".action-button-tip");
    expect(tip?.textContent).toBe("Copy highlight");
    expect(tip?.querySelector(".shortcut-letter")?.textContent).toBe("C");
  });
});

describe("annotation panel — A adjusts only where Adjust is offered", () => {
  it("without an Adjust button, A does nothing", async () => {
    const done = await openOnControls();
    expect(screen.queryByRole("button", { name: "Adjust highlight" })).toBeNull();
    expect(press(done, "a")).toBe(false);
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });
});

describe("annotation panel — D or Delete deletes", () => {
  for (const key of ["d", "D", "Delete"]) {
    it(`${key} deletes a highlight without a note at once`, async () => {
      const done = await openOnControls();
      // "D" arrives without Shift only under Caps Lock.
      expect(press(done, key)).toBe(true);
      await waitFor(() => expect(deleteHighlight).toHaveBeenCalledTimes(1));
    });
  }

  it("Backspace never deletes", async () => {
    const done = await openOnControls();
    expect(press(done, "Backspace")).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(deleteHighlight).not.toHaveBeenCalled();
  });

  it("with a note, D asks first, and a repeated D or Delete never confirms", async () => {
    mockData.note = noteRecord("Kept words");
    const done = await openOnControls();
    await waitFor(() => expect(noteField().value).toBe("Kept words"));
    expect(press(done, "d")).toBe(true);
    const keep = await screen.findByRole("button", { name: "Keep" });
    await waitFor(() => expect(document.activeElement).toBe(keep));
    expect(press(keep, "d")).toBe(false);
    expect(press(keep, "Delete")).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(deleteHighlight).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteHighlight).toHaveBeenCalledTimes(1));
  });

  it("in the note, Delete edits the text", async () => {
    mockData.note = noteRecord("Kept words");
    await openOnControls();
    await waitFor(() => expect(noteField().value).toBe("Kept words"));
    act(() => noteField().focus());
    expect(press(noteField(), "Delete")).toBe(false);
    expect(press(noteField(), "d")).toBe(false);
    expect(deleteHighlight).not.toHaveBeenCalled();
  });

  it("Delete announces D and Delete and underlines its D", async () => {
    await openOnControls();
    const del = screen.getByRole("button", { name: "Delete highlight" });
    expect(del.getAttribute("aria-keyshortcuts")).toBe("D Delete");
    expect(del.querySelector(".action-button-text .shortcut-letter")?.textContent).toBe("D");
  });
});
