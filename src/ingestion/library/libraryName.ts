// src/ingestion/library/libraryName.ts
// Issue #243 (CONTEXT.md "Library name") — the live Library name for the
// surfaces that show it (the library masthead and its document title). One
// in-memory copy of the stored name, loaded once and kept current by:
//   - renameLibrary, the one write path (the masthead's rename), and
//   - the library-snapshot invalidation broadcast, which every import fires
//     after it lands (an import can give an unnamed library its name).
// The store seam (src/persistence/libraryNameStore.ts) owns the rules; this
// module only caches and broadcasts, the librarySnapshotBus discipline.
import { useSyncExternalStore } from "react";
import { DEFAULT_LIBRARY_NAME } from "../../content/schema";
import type { LibraryName } from "../../content/schema";
import { loadLibraryName, saveLibraryName } from "../../persistence/libraryNameStore";
import { onLibrarySnapshotInvalidated } from "./librarySnapshotBus";

/** The stored name; null = unnamed (shows the default); undefined = not
 * read yet. */
let current: LibraryName | null | undefined;
let started = false;
const listeners = new Set<() => void>();

function publish(next: LibraryName | null): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function reload(): void {
  // A failed read shows the default rather than nothing: the masthead
  // always names the library, and storage trouble is admitted by the app's
  // StorageBanner, not here.
  loadLibraryName().then(publish, () => publish(current ?? null));
}

/**
 * preloadLibraryName — start the one read early (the app shell calls it at
 * mount), so the masthead already holds the name when the reader first
 * arrives at the library and its h1 takes focus. Idempotent.
 */
export function preloadLibraryName(): void {
  if (started) return;
  started = true;
  onLibrarySnapshotInvalidated(reload);
  reload();
}

function subscribe(listener: () => void): () => void {
  preloadLibraryName();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The name as the reader sees it: their own, or the default. */
export function displayLibraryName(name: LibraryName | null): string {
  return name ?? DEFAULT_LIBRARY_NAME;
}

/**
 * useLibraryName — the Library name to show, or undefined while the first
 * read is still in flight (the masthead holds its place without flashing the
 * default over a name the reader chose).
 */
export function useLibraryName(): string | undefined {
  const name = useSyncExternalStore(
    subscribe,
    () => current,
    () => undefined,
  );
  return name === undefined ? undefined : displayLibraryName(name);
}

/**
 * renameLibrary — save what the reader typed (trimmed; blank resets to the
 * default) and show it everywhere at once. Resolves to the name now shown;
 * rejects when storage refuses the write, leaving the old name in place.
 */
export async function renameLibrary(raw: string): Promise<string> {
  const saved = await saveLibraryName(raw);
  publish(saved);
  return displayLibraryName(saved);
}
