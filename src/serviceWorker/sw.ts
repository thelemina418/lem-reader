// src/serviceWorker/sw.ts
// Issue #159 — Keepbook's service worker, built to /sw.js by the
// `keepbook-service-worker` plugin in vite.config.ts (production builds only;
// the dev server never registers it).
//
// It caches the app shell and fonts so an installed Keepbook opens with no
// network: the library and saved articles live in IndexedDB already, so the
// shell is all that was missing. Routing lives in ./policy.ts; ingest is
// never cached.
//
// Updates (the "never strand a reader, never swap code mid-read" rule):
//   · Every request the cache answers comes from THIS build's cache, keyed
//     by the build's version. A page keeps the build it launched with,
//     including the lazy chunks it loads later in the session.
//   · A new deploy ships a new /sw.js (the version is a hash of every cached
//     byte). The browser installs it in the background, and it waits: no
//     skipWaiting, so an open reading session is never switched to new code.
//   · Once every Keepbook window is closed, the waiting worker activates,
//     deletes the old build's cache, and the next launch runs the new build.
//     No manual cache clear is ever needed.
import { routeRequest, SHELL_PATH } from "./policy";

// The worker-scope types this file uses. The project compiles against the
// DOM lib, which has no ServiceWorkerGlobalScope; declaring the few members
// used here keeps the worker in the same strict program as the app.
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}
interface WorkerScope {
  readonly location: Location;
  readonly clients: { claim(): Promise<void> };
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
}

type BuildManifest = { version: string; precache: string[] };

// Replaced at build time with this build's manifest (scripts/lib/sw-manifest.mjs).
// The build fails if the placeholder is not found exactly once.
const BUILD: BuildManifest = JSON.parse("__KEEPBOOK_SW_MANIFEST__") as BuildManifest;

const scope = self as unknown as WorkerScope;
const CACHE_PREFIX = "keepbook-shell-";
const CACHE_NAME = `${CACHE_PREFIX}${BUILD.version}`;
const PRECACHED = new Set(BUILD.precache);

scope.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // `reload` skips the HTTP cache, so the new build's cache never holds
      // a stale copy of a fixed-name file such as index.html.
      cache.addAll(BUILD.precache.map((url) => new Request(url, { cache: "reload" }))),
    ),
  );
});

scope.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            .map((name) => caches.delete(name)),
        ),
      )
      // On first install this takes control of the already-open page, so it
      // opens offline from its next launch. On an update there are no open
      // pages left to take over (the worker waited for them all to close).
      .then(() => scope.clients.claim()),
  );
});

scope.addEventListener("fetch", (event) => {
  const route = routeRequest(event.request, scope.location.origin, PRECACHED);
  // "network" requests are left to the browser untouched: ingest, other
  // origins, non-GET, and anything this build did not precache.
  if (route === "network") return;
  const key = route === "shell" ? SHELL_PATH : new URL(event.request.url).pathname;
  event.respondWith(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.match(key))
      // A missing entry (storage evicted under pressure) falls back to the
      // network rather than failing the load.
      .then((cached) => cached ?? fetch(event.request)),
  );
});
