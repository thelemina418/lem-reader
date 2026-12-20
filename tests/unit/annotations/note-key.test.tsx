// Issue #261 — N inside the annotation panel, the caret at the end of the
// note, and the underlined N cue (Add note's "Note"; Highlight + note).
// Semantic-only (jsdom): real focus and engine behavior stay in
// tests/e2e/annotations/note-key.spec.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import {
  HighlightOverlayProvider,
  useHighlightOverlay,
} from "../../../src/reader/annotations/HighlightOverlay";
import { NotePopover } from "../../../src/reader/annotations/NotePopover";
import { SelectionToolbar } from "../../../src/reader/annotations/SelectionToolbar";
import { defaultHighlightSlots } from "../../../src/content/schema";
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
const noteShown = () => !noteField().closest<HTMLElement>(".highlight-popover-note")!.hidden;

afterEach(() => {
  mockData.note = null;
  vi.clearAllMocks();
});

describe("NotePopover — the caret lands at the end of the note (issue #261)", () => {
  it("opening straight into an existing note selects nothing and puts the caret at the end", async () => {
    mockData.note = noteRecord("Important passage");
    renderPanel("note");
    await waitFor(() => expect(noteField().value).toBe("Important passage"));
    await waitFor(() => expect(document.activeElement).toBe(noteField()));
    const end = "Important passage".length;
    expect(noteField().selectionStart).toBe(end);
    expect(noteField().selectionEnd).toBe(end);
  });
});

describe("NotePopover — N inside the panel (issue #261)", () => {
  async function openOnAddNote() {
    renderPanel("controls");
    const addNote = await screen.findByRole("button", { name: "Add note" });
    await waitFor(() => expect(document.activeElement).toBe(addNote));
    expect(noteShown()).toBe(false);
    return addNote;
  }

  it("N on Add note shows the note and focuses it, typing nothing", async () => {
    const addNote = await openOnAddNote();
    const event = new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true });
    act(() => {
      addNote.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(noteShown()).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(noteField()));
    expect(noteField().value).toBe("");
  });

  it("N on Done focuses a shown note with the caret at its end", async () => {
    mockData.note = noteRecord("Kept words");
    renderPanel("controls");
    const done = await screen.findByRole("button", { name: "Done" });
    await waitFor(() => expect(noteField().value).toBe("Kept words"));
    act(() => done.focus());
    fireEvent.keyDown(done, { key: "N" });
    await waitFor(() => expect(document.activeElement).toBe(noteField()));
    expect(noteField().selectionStart).toBe("Kept words".length);
    expect(noteField().selectionEnd).toBe("Kept words".length);
  });

  it("N on a slot pill reaches the note too", async () => {
    await openOnAddNote();
    const dialog = screen.getByRole("dialog", { name: "Highlight" });
    const pill = within(dialog).getAllByRole("button", { name: /^Apply / })[0]!;
    act(() => pill.focus());
    fireEvent.keyDown(pill, { key: "n" });
    await waitFor(() => expect(document.activeElement).toBe(noteField()));
  });

  it("in a text field N types as usual", async () => {
    await openOnAddNote();
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(".highlight-popover input");
      expect(el).not.toBeNull();
      return el!;
    });
    act(() => input.focus());
    const event = new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true });
    act(() => {
      input.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(noteShown()).toBe(false);
  });

  it("N with a modifier is not the note key", async () => {
    const addNote = await openOnAddNote();
    fireEvent.keyDown(addNote, { key: "N", shiftKey: true });
    fireEvent.keyDown(addNote, { key: "n", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(noteShown()).toBe(false);
  });
});

describe("the N cue (issue #261)", () => {
  it("Add note announces N and underlines the N of its visible caption", async () => {
    renderPanel("controls");
    const addNote = await screen.findByRole("button", { name: "Add note" });
    expect(addNote.getAttribute("aria-keyshortcuts")).toBe("N");
    const letter = addNote.querySelector(".action-button-text .shortcut-letter");
    expect(letter?.textContent).toBe("N");
    expect(addNote.querySelector(".action-button-text")?.textContent).toBe("Note");
  });

  it("Highlight + note announces N and underlines the N of note in its floating name", () => {
    render(
      <SelectionToolbar
        selectionRect={new DOMRect(10, 20, 100, 24)}
        captureResult={{ ok: true, blockIndex: 0, position: { start: 0, end: 5 } }}
        onHighlightAndNote={() => {}}
        slots={defaultHighlightSlots()}
        onActivateSlot={() => {}}
        onFocusExit={() => {}}
      />,
    );
    const button = screen.getByRole("button", { name: "Highlight + note" });
    expect(button.getAttribute("aria-keyshortcuts")).toBe("N");
    fireEvent.pointerEnter(button);
    fireEvent.mouseEnter(button);
    const label = document.querySelector(".selection-toolbar-label-text");
    expect(label?.textContent).toBe("Highlight + note");
    expect(label?.querySelector(".shortcut-letter")?.textContent).toBe("n");
  });
});
