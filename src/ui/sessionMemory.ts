// src/ui/sessionMemory.ts
// What the app keeps for the page session — the library snapshot, the
// Notebook's classification — lives in module state, so a surface mounting
// later in the session starts from it. Each holder registers how to forget
// it here; tests forget everything between tests (tests/setup.ts), so no
// test starts from another's library. Deliberately dependency-free: the
// test setup imports it before any test installs its storage.
const forgetters = new Set<() => void>();

/** Register how a session holder forgets what it keeps. */
export function onForgetSession(forget: () => void): void {
  forgetters.add(forget);
}

/** Forget everything kept for the session (test seam). */
export function forgetSession(): void {
  for (const forget of forgetters) forget();
}
