// src/reader/readerKeys.ts
// One rule for who gets a key (CONTEXT.md "Annotation panel", "Highlights and
// notes"): only the topmost surface answers it.
//
// Every page shortcut listens on window, so it runs AFTER the surface that
// owns the key (React's handlers run at the root). Asking only where the key
// landed is not enough: a surface that answers a key can close at once (the
// annotation panel's D deletes and closes), which detaches the event's target
// before the window listeners run, and the page would answer the same press.
// So a key some surface already answered (preventDefault) is never the page's.
import { isFormField } from "./PageTurnControls";

/** True when the page must leave this key alone: another surface answered it,
 *  or it landed in a field, a dialog, or a panel that owns its keys. */
export function keyIsTaken(event: KeyboardEvent): boolean {
  return event.defaultPrevented || isFormField(event.target);
}

/** keyIsTaken for the one-shot shortcuts (a letter that toggles something): a
 *  held key's repeats are not presses, and can outlive the surface that
 *  answered the first one. */
export function shortcutIsTaken(event: KeyboardEvent): boolean {
  return event.repeat || keyIsTaken(event);
}
