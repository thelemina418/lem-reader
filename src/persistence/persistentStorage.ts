// src/persistence/persistentStorage.ts
// Issue #155 — ask the browser to keep the local library through storage
// pressure (`navigator.storage.persist()`), so a local-only library is less
// likely to be evicted. The request is best-effort and silent: a browser
// without the API, a refusal, or a throwing API all resolve to an outcome
// and never surface UI. The StorageBanner stays the only honest surface for
// writes that actually fail.
//
// WHEN (review P6): after the first successful save in a page load (an add
// through addToLibrary, or a library import), never at app start. Firefox
// shows a permission prompt on `persist()`, and it makes sense to a reader
// only once there is something to keep. The back-up reminder (#156) only
// READS the state (readPersistentStorage) and never triggers the request.

/** What the browser said about keeping this origin's storage. */
export type PersistOutcome = "granted" | "denied" | "unsupported";

/** The slice of `StorageManager` this module uses (injectable for tests). */
export interface PersistCapableStorage {
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
}

function defaultStorage(): PersistCapableStorage | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.storage;
}

/**
 * Ask for persistent storage. Checks `persisted()` first so a browser that
 * already granted it is not asked again (Firefox shows a prompt on
 * `persist()`).
 */
export async function requestPersistentStorage(
  storage: PersistCapableStorage | undefined = defaultStorage(),
): Promise<PersistOutcome> {
  if (typeof storage?.persist !== "function") return "unsupported";
  try {
    if (typeof storage.persisted === "function" && (await storage.persisted())) return "granted";
    return (await storage.persist()) ? "granted" : "denied";
  } catch {
    // Intended drop: a throwing API (blocked context, privacy mode) is
    // treated as a refusal. The reader sees nothing; the library still
    // saves as normal, just without the eviction protection.
    return "denied";
  }
}

let pageRequest: Promise<PersistOutcome> | undefined;

/**
 * The app-wide request, made after a save: asks once per page load, however
 * many saves follow, and returns the same outcome to every caller.
 */
export function requestPersistentStorageOnce(): Promise<PersistOutcome> {
  pageRequest ??= requestPersistentStorage();
  return pageRequest;
}

/**
 * Is this origin's storage persistent? Read-only: never calls `persist()`,
 * so it never shows a browser prompt. Waits for a request already in flight
 * so it reports the settled answer. Missing or throwing APIs read as false.
 */
export async function readPersistentStorage(
  storage: PersistCapableStorage | undefined = defaultStorage(),
): Promise<boolean> {
  if (pageRequest !== undefined) await pageRequest;
  if (typeof storage?.persisted !== "function") return false;
  try {
    return await storage.persisted();
  } catch {
    // Intended drop: an unreadable state is reported as not persistent,
    // which only makes the back-up reminder's wording more cautious.
    return false;
  }
}
