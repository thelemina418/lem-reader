// src/reader/readerShortcuts.ts
// Issue #323 — THE list of the reader's keyboard shortcuts, as the Keyboard
// shortcuts dialog shows them (CONTEXT.md "Keyboard shortcuts"). The keys
// themselves live with the surfaces that answer them (PageTurnControls,
// useBlockStepping, useSelectionToolbar, NotePopover, HighlightsAndNotes,
// AdjustHandles, ArticleView, useFullPageReading); this table says what each
// does, in words, and when it applies. A new reader shortcut gets its entry
// here, or the dialog stops telling the truth. The Correction view keeps its
// own list (correctionShortcuts.ts, also shown in the view), and the dialog
// shows that list while the view is up.

import { CORRECTION_SHORTCUTS } from "./correctionShortcuts";

export interface ReaderShortcut {
  /** Key names as shown, any one of them, e.g. ["→", "Page Down"]. */
  readonly keys: readonly string[];
  /** Keys pressed after `keys`, any one of them (shown "T, then P · Q"). */
  readonly then?: readonly string[];
  /** What the shortcut does, in words. */
  readonly label: string;
}

export interface ReaderShortcutGroup {
  readonly id: string;
  readonly title: string;
  readonly shortcuts: readonly ReaderShortcut[];
}

/** Which of the reader's surfaces is up: its keys are the ones shown. */
export type ShortcutSurface = "reading" | "correction" | "printed-pages";

export interface ShortcutContext {
  readonly surface: ShortcutSurface;
  /** Paged reading (the page keys turn pages); scrolling leaves them to
   *  the browser. */
  readonly paged: boolean;
}

/** The key that opens the dialog (event.key: it sits on different keys on
 *  different layouts, and is Shift+/ on a US keyboard). */
export const SHORTCUTS_KEY = "?";

const SHOW_SHORTCUTS: ReaderShortcut = { keys: ["?"], label: "Show these shortcuts" };

const SLOT_DIGITS = ["1–9", "0"];

const TURNING_PAGES: ReaderShortcutGroup = {
  id: "pages",
  title: "Turning pages",
  shortcuts: [
    { keys: ["→", "Page Down", "Space"], label: "Next page" },
    { keys: ["←", "Page Up", "Shift+Space"], label: "Previous page" },
  ],
};

const READING: ReaderShortcutGroup = {
  id: "reading",
  title: "Reading",
  shortcuts: [
    { keys: ["M"], label: "Switch between pages and scrolling" },
    { keys: ["F"], label: "Turn full-page reading on or off" },
    { keys: ["D"], label: "Switch between light and dark" },
    { keys: ["S"], label: "Bookmark your place, or open its bookmark" },
    { keys: ["C"], label: "Open the Correction view" },
    { keys: ["Esc"], label: "Close what's on top; last of all, leave full-page reading" },
    SHOW_SHORTCUTS,
  ],
};

const HIGHLIGHTING: ReaderShortcutGroup = {
  id: "highlighting",
  title: "Highlighting",
  shortcuts: [
    { keys: SLOT_DIGITS, label: "Highlight the selection with that slot" },
    { keys: ["H"], label: "Highlight the selection with the default slot" },
    {
      keys: ["N"],
      label:
        "Highlight the selection and write a note; with nothing selected, open the note of the highlight you're on",
    },
    { keys: ["Enter"], label: "On a highlight, open it; on a selection, highlight it" },
    { keys: ["Esc"], label: "Undo a highlight you just made" },
    { keys: ["]"], label: "Go to the next highlight" },
    { keys: ["["], label: "Go to the previous highlight" },
  ],
};

const BLOCK_STEPPING: ReaderShortcutGroup = {
  id: "block-stepping",
  title: "Block stepping",
  shortcuts: [
    { keys: ["B"], label: "Turn block stepping on or off" },
    { keys: ["↓", "J"], label: "Next block" },
    { keys: ["↑", "K"], label: "Previous block" },
    {
      keys: [...SLOT_DIGITS, "H", "N"],
      label: "With nothing selected, highlight the current block",
    },
    {
      keys: ["Enter"],
      label: "With nothing selected, select the current block's text, or open its highlight",
    },
  ],
};

const HIGHLIGHTS_AND_NOTES: ReaderShortcutGroup = {
  id: "highlights-and-notes",
  title: "Highlights and notes",
  shortcuts: [
    { keys: ["A"], label: "Open or close Highlights and notes" },
    { keys: ["F6"], label: "Move between the page and Highlights and notes open beside it" },
    { keys: ["↑", "↓", "Home", "End"], label: "Move between entries" },
    { keys: ["C"], label: "Copy the passage" },
    { keys: ["Shift+C"], label: "Copy it as a Markdown quotation with its source and note" },
    { keys: ["D", "Delete"], label: "Delete the entry" },
  ],
};

const HIGHLIGHT_PANEL: ReaderShortcutGroup = {
  id: "annotation-panel",
  title: "An open highlight",
  shortcuts: [
    { keys: SLOT_DIGITS, label: "Change it to that slot" },
    { keys: ["N"], label: "Write its note" },
    { keys: ["A"], label: "Adjust where it starts and ends" },
    { keys: ["C"], label: "Copy the passage" },
    { keys: ["Shift+C"], label: "Copy it as a Markdown quotation with its source and note" },
    { keys: ["D", "Delete"], label: "Delete it" },
  ],
};

const ADJUSTING: ReaderShortcutGroup = {
  id: "adjusting",
  title: "Adjusting a highlight",
  shortcuts: [
    { keys: ["←", "→"], label: "Move an end by a word" },
    { keys: ["Shift+←", "Shift+→"], label: "Move an end by a character" },
    { keys: ["X"], label: "Skip words in the middle" },
    { keys: ["Delete"], label: "On an end beside skipped words, include them again" },
    { keys: ["Enter"], label: "Save" },
    { keys: ["Esc"], label: "Cancel" },
  ],
};

const PRINTED_PAGES: ReaderShortcutGroup = {
  id: "printed-pages",
  title: "Printed pages",
  shortcuts: [
    { keys: ["→", "Page Down"], label: "Next page" },
    { keys: ["←", "Page Up"], label: "Previous page" },
    { keys: ["H"], label: "Highlight the selection" },
    SHOW_SHORTCUTS,
  ],
};

/** The Correction view's own list, with the dialog's key added. */
const CORRECTION: ReaderShortcutGroup = {
  id: "correction",
  title: "Correction view",
  shortcuts: [...CORRECTION_SHORTCUTS, SHOW_SHORTCUTS],
};

/** The groups the dialog shows for what is up now. */
export function readerShortcutGroups(context: ShortcutContext): ReaderShortcutGroup[] {
  switch (context.surface) {
    case "correction":
      return [CORRECTION];
    case "printed-pages":
      return [PRINTED_PAGES];
    case "reading":
      return [
        ...(context.paged ? [TURNING_PAGES] : []),
        READING,
        HIGHLIGHTING,
        BLOCK_STEPPING,
        HIGHLIGHTS_AND_NOTES,
        HIGHLIGHT_PANEL,
        ADJUSTING,
      ];
  }
}

/** A key as this platform names it: Cmd stands in for Ctrl on a Mac, where
 *  the reader's Ctrl chords answer to Cmd (useCorrectionCommands). */
export function keyForPlatform(key: string, mac: boolean): string {
  return mac ? key.replace(/\bCtrl\+/g, "⌘") : key;
}

export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}
