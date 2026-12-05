// src/serviceWorker/policy.ts
// Issue #159 — the service worker's routing policy, kept free of worker
// globals so it is unit-testable. The worker (./sw.ts) asks this module how
// to answer each request:
//
//   · "shell"    — a page load of the app itself: answer with the cached
//                  index.html, so an installed Keepbook opens offline. The
//                  app routes with the URL hash, so "/" is its only page.
//   · "precache" — a file this build precached (hashed assets, fonts,
//                  icons, the manifest): answer from this build's cache.
//   · "network"  — everything else. Ingest (`/api/*`) is always here, so an
//                  ingest response is never cached or replayed; so is any
//                  non-GET request, any other origin, and any file this
//                  build did not precache.

/** The request facts the policy reads (a subset of `Request`). */
export type RoutableRequest = { method: string; url: string; mode: RequestMode };

export type Route = "shell" | "precache" | "network";

/** The app shell's cache key: index.html is precached under "/". */
export const SHELL_PATH = "/";

export function routeRequest(
  request: RoutableRequest,
  origin: string,
  precached: ReadonlySet<string>,
): Route {
  if (request.method !== "GET") return "network";
  const url = new URL(request.url);
  if (url.origin !== origin) return "network";
  if (url.pathname.startsWith("/api/")) return "network";
  if (request.mode === "navigate") {
    return url.pathname === SHELL_PATH ? "shell" : "network";
  }
  return precached.has(url.pathname) ? "precache" : "network";
}
