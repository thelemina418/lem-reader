// src/reader/correctionShortcuts.ts
// Spec #68 / issue #73 — THE list of Correction-view shortcuts, rendered in
// the view (spec story 25: "shortcuts listed in the view"). Each command
// that adds a shortcut registers its entry here, so the in-view list and
// the keys can never drift apart. Keys are chosen to avoid the reader's own
// (M mode toggle, page turns, highlight slot digits) and browser essentials
// (Ctrl/Cmd chords stay the browser's: Ctrl+C copies, Ctrl+X cuts).

import type { BlockTypeChoice } from "../content/schema";

export interface CorrectionShortcut {
  /** Key names as shown, e.g. ["Shift+←", "Shift+→"]. */
  readonly keys: readonly string[];
  /** Keys pressed after `keys`, any one of them (shown "T, then P · Q"). */
  readonly then?: readonly string[];
  /** What the shortcut does, in words. */
  readonly label: string;
}

export const CORRECTION_SHORTCUTS: readonly CorrectionShortcut[] = [
  { keys: ["C"], label: "Leave the Correction view" },
  { keys: ["Tab", "↑", "↓"], label: "Move between blocks" },
  { keys: ["X"], label: "Hide or unhide the current block" },
  { keys: ["S"], label: "Split the current block at the caret" },
  { keys: ["J"], label: "Merge the current block with the next block" },
  { keys: ["T"], label: "Change the current block's type" },
  { keys: ["T"], then: ["P", "1–6", "Q", "C", "K"], label: "Set the type directly" },
  { keys: ["Shift+←", "Shift+→"], label: "Select words in the current block, a word at a time" },
  { keys: ["Esc"], label: "Clear the selection" },
  { keys: ["]"], label: "Move the selected words to the next block" },
  { keys: ["["], label: "Move the selected words to the previous block" },
  { keys: ["P"], label: "Make the selected words their own paragraph" },
  { keys: ["Ctrl+Z"], label: "Undo your last correction" },
  { keys: ["Ctrl+Shift+Z"], label: "Redo it" },
  { keys: ["L"], label: "List every correction on this article" },
];

/** The selection commands' keys (event.key values). */
export const SELECTION_COMMAND_KEYS = {
  "move-next": "]",
  "move-previous": "[",
  "own-paragraph": "p",
} as const;

/** Issue #126 — the key that picks a Change type choice while the T menu
 * has focus (shown beside the choice). Only inside the menu: in the view P
 * is "own paragraph", C leaves, and digits are highlight slots. */
export function typeChoiceKey(to: BlockTypeChoice): string {
  switch (to.type) {
    case "paragraph":
      return "P";
    case "heading":
      return String(to.level);
    case "quotation":
      return "Q";
    case "caption":
      return "C";
    case "code-block":
      return "K";
  }
}
