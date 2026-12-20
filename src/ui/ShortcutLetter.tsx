import type { ReactNode } from "react";

/**
 * Issue #261 — a visible label with its keyboard shortcut's letter
 * underlined: a thin underline set a little below the letter
 * (.shortcut-letter in app.css), so it never reads as a link. The letter
 * marked is the first word-initial match ("Note", "Add note",
 * "Highlight + note" all mark the N of "note"), else the first match
 * anywhere. Text without the letter comes back unchanged.
 *
 * Purely visual: the control's accessible name stays the plain label and
 * its `aria-keyshortcuts` announces the key.
 */
export function withShortcutLetter(text: string, letter: string): ReactNode {
  const index = shortcutLetterIndex(text, letter);
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <span className="shortcut-letter">{text.charAt(index)}</span>
      {text.slice(index + 1)}
    </>
  );
}

/** Where `letter` is underlined in `text`, or -1 (exported for tests). */
export function shortcutLetterIndex(text: string, letter: string): number {
  const target = letter.toLowerCase();
  const lower = text.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    if (lower[i] === target && (i === 0 || /\s/.test(lower[i - 1]!))) return i;
  }
  return lower.indexOf(target);
}
