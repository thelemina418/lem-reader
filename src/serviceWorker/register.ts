// src/serviceWorker/register.ts
// Issue #159 — register the offline-launch service worker (./sw.ts) in
// production builds. The dev server has no /sw.js and must never be
// controlled by one (it would serve stale modules to HMR and to e2e specs).
//
// Registration waits for `load` so the worker's precache download never
// competes with the first paint or the first article open.
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker
      // updateViaCache "none": update checks always fetch /sw.js from the
      // network, so a new deploy is never hidden behind the HTTP cache.
      .register("/sw.js", { updateViaCache: "none" })
      .catch(() => {
        // Intended drop: without a worker the app still works online, just
        // not offline. Private windows and some browser policies refuse
        // registration; there is nothing for the reader to act on.
      });
  });
}
