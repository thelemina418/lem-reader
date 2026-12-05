// src/persistence/persistentStorage.ts
// Issue #155 — ask the browser to keep the local library through storage
// pressure (`navigator.storage.persist()`), so a local-only library is less
// likely to be evicted. The request is best-effort and silent: a browser
// without the API, a refusal, or a throwing API all resolve to an outcome
// and never surface UI. The StorageBanner stays the only honest surface for
// writes that actually fail.
//
// Kept small so the back-up reminder (#156) can reuse the outcome.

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

let startupRequest: Promise<PersistOutcome> | undefined;

/**
 * The app-wide request: asks once per page load, however many times it is
 * called (StrictMode double effects, later callers such as #156), and
 * returns the same outcome to every caller.
 */
export function requestPersistentStorageOnce(): Promise<PersistOutcome> {
  startupRequest ??= requestPersistentStorage();
  return startupRequest;
}
