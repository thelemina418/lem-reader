// src/ingestion/library/useLibrarySnapshot.ts
// Issue #3 — the ONE loading/status machine for library surfaces. LibraryView
// (and the strip before it) each owned a "loading | ready | error" state
// machine around their own whole-library load; this hook owns it once, over
// the LibrarySnapshot module's single load + invalidation broadcast.
//
// Semantics (byte-preserving against the LibraryView machine it replaces):
//   - initial status "loading"; first settled load → "ready" (snapshot
//     populated) or "error" (the snapshot module's rejection routing).
//   - invalidation-triggered reloads NEVER return to "loading" and never
//     clear the settled snapshot — stale-while-revalidate, the Quick
//     260909-ahy discipline: consumers keep rendering the previous data
//     until the fresh snapshot lands (no section collapse, no flash).
//   - the StrictMode cancelled-flag discipline: each generation's load is
//     abandoned if a newer one starts (mirrors the [refreshKey] load
//     effect this hook replaces).
//   - issue #204: a landed position save patches the settled snapshot's
//     location folds in place (withSavedLocation) instead of reloading the
//     whole library; a save landing while a load is in flight is re-applied
//     to that load's result, so a read that started before the write cannot
//     roll the position back.
//   - the session snapshot: the last settled snapshot outlives the mount
//     that loaded it, so a surface mounting later in the session (back to
//     the Library from the reader, on to the Notebook) starts "ready" with
//     it and re-reads in the background — the same stale-while-revalidate
//     discipline as an invalidation reload, applied to a mount. Position
//     saves keep patching it while no surface is mounted. Only the first
//     mount of a session starts at "loading".
import { useEffect, useRef, useState } from "react";
import type { LocationRecord } from "../../content/schema";
import {
  EMPTY_LIBRARY_SNAPSHOT,
  loadLibrarySnapshot,
  onLibraryLocationSaved,
  onLibrarySnapshotInvalidated,
  withSavedLocation,
} from "./librarySnapshot";
import type { LibrarySnapshot } from "./librarySnapshot";
import { onForgetSession } from "../../ui/sessionMemory";

/** The library-load status union (the machine this hook owns). */
export type LibrarySnapshotStatus = "loading" | "ready" | "error";

export interface UseLibrarySnapshotResult {
  status: LibrarySnapshotStatus;
  /** The latest settled snapshot. EMPTY_LIBRARY_SNAPSHOT until the first
   * load settles; stays stale (truthful last-known data) across reloads. */
  snapshot: LibrarySnapshot;
}

// The session snapshot (see the header). Module state: it belongs to the
// page session, not to any one surface.
let sessionSnapshot: LibrarySnapshot | null = null;
let stopPatchingSession: (() => void) | null = null;

function rememberSessionSnapshot(next: LibrarySnapshot): void {
  sessionSnapshot = next;
  stopPatchingSession ??= onLibraryLocationSaved((saved) => {
    if (sessionSnapshot !== null) sessionSnapshot = withSavedLocation(sessionSnapshot, saved);
  });
}

onForgetSession(() => {
  sessionSnapshot = null;
  stopPatchingSession?.();
  stopPatchingSession = null;
});

export function useLibrarySnapshot(): UseLibrarySnapshotResult {
  const [status, setStatus] = useState<LibrarySnapshotStatus>(() =>
    sessionSnapshot !== null ? "ready" : "loading",
  );
  const [snapshot, setSnapshot] = useState<LibrarySnapshot>(
    () => sessionSnapshot ?? EMPTY_LIBRARY_SNAPSHOT,
  );
  // The invalidation handle — the hook-local analogue of the refreshKey
  // state it replaces; the module broadcast bumps it, the effect re-runs.
  const [generation, setGeneration] = useState(0);

  // Subscribe to write-followup invalidations for this mount's lifetime.
  // The unsubscribe return is the cleanup — idempotent under StrictMode.
  useEffect(() => onLibrarySnapshotInvalidated(() => setGeneration((g) => g + 1)), []);

  // Issue #204 — position saves patch in place. `settled` gates the patch
  // (EMPTY is not a library); `savedDuringLoad` collects saves that landed
  // after the current load started, re-applied to its result in order.
  const settledRef = useRef(sessionSnapshot !== null);
  const savedDuringLoadRef = useRef<LocationRecord[] | null>(null);
  useEffect(
    () =>
      onLibraryLocationSaved((saved) => {
        savedDuringLoadRef.current?.push(saved);
        if (settledRef.current) setSnapshot((current) => withSavedLocation(current, saved));
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const savedDuringLoad: LocationRecord[] = [];
    savedDuringLoadRef.current = savedDuringLoad;
    loadLibrarySnapshot()
      .then((loaded) => {
        if (cancelled) return;
        if (savedDuringLoadRef.current === savedDuringLoad) savedDuringLoadRef.current = null;
        const next = savedDuringLoad.reduce(withSavedLocation, loaded);
        settledRef.current = true;
        rememberSessionSnapshot(next);
        setSnapshot(next);
        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        if (savedDuringLoadRef.current === savedDuringLoad) savedDuringLoadRef.current = null;
        // The snapshot module rejected (articles/locations/tags read
        // failed). The settled snapshot stays mounted — only the status
        // routes recovery — exactly the old load effect's catch arm.
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [generation]);

  return { status, snapshot };
}
