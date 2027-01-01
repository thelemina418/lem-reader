// src/ingestion/library/librarySnapshotBus.ts
// Issue #101 (review follow-up) — the invalidation half of the library read
// model, split out of librarySnapshot.ts so the ONE write-followup call and
// its subscription are importable WITHOUT dragging the snapshot graph (the
// stores, the folds, the grapheme pass) onto an import chain.
//
// Two consumers depend on that split:
//   - Write paths on the every-load chain (App's add-followup, the settings
//     import) call invalidateLibrarySnapshot() from HERE — the call is the
//     same broadcast, the module is bytes.
//   - The deferred consumer (useDeferredLibrarySnapshot) subscribes at MOUNT
//     time — before its post-fonts/post-idle arm — so a write landing inside
//     the deferral window accelerates the load instead of racing it. No
//     window where a subscribed surface and this one can diverge.
//
// The bus is a plain broadcast set — no state, no caching, no third-party
// store (the AGENTS.md stack rule): consumers own their reload semantics.

import type { LocationRecord } from "../../content/schema";

const invalidationListeners = new Set<() => void>();

/**
 * invalidateLibrarySnapshot — call ONCE after a library write lands. Every
 * subscribed consumer reloads (stale-while-revalidate semantics belong to
 * the consumer's hook, not to this bus).
 */
export function invalidateLibrarySnapshot(): void {
  for (const listener of invalidationListeners) {
    listener();
  }
}

/**
 * onLibrarySnapshotInvalidated — subscribe to invalidation broadcasts.
 * Returns the unsubscribe function (the useEffect cleanup shape).
 */
export function onLibrarySnapshotInvalidated(listener: () => void): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

// ── Issue #204 — the reading-position channel ───────────────────────────────
// A landed position save changes ONE location row and nothing else the
// snapshot carries. Broadcasting a full invalidation for it made every
// subscribed surface (the shell's deferred snapshot AND the reader's own)
// re-read and re-validate every article with its full content about 1.2 s
// after each chapter open — a cost that grows with every imported book.
// This channel carries the saved row instead; the snapshot hooks patch the
// location folds in place (withSavedLocation). A save that may also have
// changed a completion keeps using invalidateLibrarySnapshot().

const locationListeners = new Set<(saved: LocationRecord) => void>();

/** publishLocationSaved — call ONCE after a position write lands, with the
 * row as stored, when the write changed nothing but that row. */
export function publishLocationSaved(saved: LocationRecord): void {
  for (const listener of locationListeners) {
    listener(saved);
  }
}

/** onLibraryLocationSaved — subscribe to landed position saves. Returns the
 * unsubscribe function (the useEffect cleanup shape). */
export function onLibraryLocationSaved(listener: (saved: LocationRecord) => void): () => void {
  locationListeners.add(listener);
  return () => {
    locationListeners.delete(listener);
  };
}
