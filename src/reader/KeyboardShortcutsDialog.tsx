// src/reader/KeyboardShortcutsDialog.tsx
// Issue #323 — the reader's Keyboard shortcuts (CONTEXT.md "Keyboard
// shortcuts"): one modal dialog listing the keys that work on what is up
// now, opened by ? from the reading, or by "Show keyboard shortcuts" in
// Settings → Keyboard. Native <dialog> + showModal: focus moves in, Escape
// closes, and focus returns to where it was (captured on open, the
// WipeConfirm discipline). While it is open the page's keys stand down (the
// isFormField contract: a key inside a dialog is the dialog's), and it is
// the topmost rung of the Escape ladder, so full-page reading stays on.
import { useEffect, useId, useMemo, useRef } from "react";
import { CloseIcon } from "../ui/icons";
import {
  isMacPlatform,
  keyForPlatform,
  readerShortcutGroups,
  type ShortcutContext,
} from "./readerShortcuts";

function keyList(keys: readonly string[], separator: string, mac: boolean) {
  return keys.map((key, i) => (
    <span key={key}>
      {i > 0 && separator.trim() ? <>{separator.trim()} </> : null}
      <kbd>{keyForPlatform(key, mac)}</kbd>
    </span>
  ));
}

interface KeyboardShortcutsDialogProps {
  open: boolean;
  /** Every close path (Escape, the close button, the backdrop) ends here. */
  onClose: () => void;
  context: ShortcutContext;
}

export function KeyboardShortcutsDialog({
  open,
  onClose,
  context,
}: KeyboardShortcutsDialogProps): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const mac = useMemo(isMacPlatform, []);
  // What is up now: the reader's surface and mode, as ArticleView reports.
  const groups = readerShortcutGroups(context);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      dlg.showModal();
      // WebKit does not focus into a modal by itself.
      dlg.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      onClose();
    };
    // A click on the dialog element itself is the backdrop (the inner
    // wrapper holds every visible part).
    const handleBackdrop = (event: MouseEvent) => {
      if (event.target === dlg) dlg.close();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("click", handleBackdrop);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("click", handleBackdrop);
    };
  }, [onClose]);

  return (
    <dialog ref={ref} className="keyboard-shortcuts" aria-labelledby={titleId}>
      <div className="keyboard-shortcuts-inner">
        <div className="keyboard-shortcuts-head">
          <h2 id={titleId}>Keyboard shortcuts</h2>
          <button
            type="button"
            className="btn btn-icon keyboard-shortcuts-close"
            aria-label="Close"
            data-initial-focus
            onClick={() => ref.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>
        {open &&
          groups.map((group) => (
            <section
              key={group.id}
              className="keyboard-shortcuts-group"
              aria-labelledby={`${titleId}-${group.id}`}
            >
              <h3 id={`${titleId}-${group.id}`}>{group.title}</h3>
              <dl className="keyboard-shortcuts-list">
                {group.shortcuts.map((shortcut) => (
                  <div key={shortcut.label} className="keyboard-shortcut">
                    <dt>
                      {keyList(shortcut.keys, " ", mac)}
                      {shortcut.then ? <>, then {keyList(shortcut.then, " · ", mac)}</> : null}
                    </dt>
                    <dd>{shortcut.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
      </div>
    </dialog>
  );
}
