// src/reader/shortcutsLauncher.ts
// Issue #323 — the way Settings opens the reader's Keyboard shortcuts
// dialog without a keyboard. The reader registers its opener while a reading
// is open; Settings offers "Show keyboard shortcuts" only while one is
// registered (the dialog lists the reader's keys, so it has nothing to show
// elsewhere). One opener at a time: the reader view is mounted once.
import { useSyncExternalStore } from "react";

type Opener = () => void;

let opener: Opener | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Register the open reading's opener; the returned function unregisters. */
export function registerShortcutsOpener(open: Opener): () => void {
  opener = open;
  emit();
  return () => {
    if (opener !== open) return;
    opener = null;
    emit();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The registered opener, or null when no reading is open. */
export function useShortcutsOpener(): Opener | null {
  return useSyncExternalStore(
    subscribe,
    () => opener,
    () => null,
  );
}
