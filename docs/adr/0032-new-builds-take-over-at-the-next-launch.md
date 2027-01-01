# New builds take over at the next launch, never mid-session

Keepbook's service worker (issue #159) caches the app shell and fonts so the installed app opens offline. A cached app raises one question every deploy: when does a reader move from the build they have to the new one?

We decided that a new build takes over only when every Keepbook window has closed. The worker never calls `skipWaiting` and the app never reloads itself. Each build's files live in a cache named by a hash of every cached byte, and an open page is answered only from its own build's cache, including views it loads lazily later in the session. A new deploy changes `/sw.js`, the browser installs the new worker in the background, and it waits. On the next launch it activates, deletes the old build's cache, and serves the new build. No reader ever clears a cache by hand.

We rejected two alternatives:

- **Take over at once (`skipWaiting` + reload prompt).** Swapping code under an open reading session is the disorientation this product exists to avoid, and a prompt is an interruption the reader did not ask for.
- **Network-first app shell.** It picks up a deploy on the next reload, but an open session then mixes builds: the old page asks for its old lazy chunks, which a new deploy no longer serves.

Consequences:

- A reader who never closes the app, only reloads it, keeps the old build. Reloading a single tab does not count as a new launch, because the old page is still open while the reload loads.
- A deploy cannot hot-fix an open session. A fix reaches each reader at their next launch.
- `/api/*` is never cached, so ingest always reaches the deployed server, whichever build the page runs.
- The dev server never registers the worker; only production builds ship `/sw.js`.
