# The bot check loads on the first add and stays for the rest of the tab

Adding an article spends up to 30 seconds of server time, and local-only readers add without an account. Issue #157 protects `POST /api/ingest` with an origin check, a per-client rate limit and, when the build turns it on, Vercel BotID. BotID is third-party code that runs in the reader's browser, and [ADR 0015](0015-embeds-as-captured-cards.md) keeps third-party code off the reading surface. That ADR is about embeds, so it doesn't settle this case. This ADR does.

We decided that the BotID client loads lazily, on the reader's first request to `/api/ingest` in a tab (an add, a feed subscribe or a Discover refresh), and never at app start. It is a separate chunk behind a dynamic import in `src/ingestion/botCheckClient.ts`. A build with the check off (`KEEPBOOK_BOT_CHECK` unset, see `scripts/lib/bot-check.mjs`) leaves it out of the bundle.

Once loaded, it stays for the life of the tab. `initBotId` replaces `window.fetch` and `XMLHttpRequest.prototype.open` with wrappers, and they cannot be removed. On a request to `/api/ingest` the wrapper fetches BotID's challenge script from Keepbook's own origin and adds its headers. All other requests go to the original `fetch` unchanged. The challenge script is a `<script>` element BotID adds to the page, and it also stays until the tab is reloaded. Its path on Keepbook's origin is proxied to Vercel by the rewrites in `vercel.json`. Without those rewrites every protected add would be refused.

We accept this because:

- Nothing loads until the reader asks for an ingest, and a reader who only reads never loads it.
- After it loads, reading makes no requests through the wrapper. The renderer never fetches remote content, and the wrapper only adds headers to `/api/ingest`.
- The browser loads the challenge script from Keepbook's own origin and sends its signals there too. Vercel serves both through the rewrites, so the page never contacts a third-party host directly. Vercel already hosts the app.

We rejected these options:

- **Load BotID at app start**, as its docs suggest. Every reading session would carry Vercel's code, even when the reader never adds anything.
- **Unload it after each add.** The fetch wrapper cannot be removed, and the challenge script holds no handle we could use to remove it. A reload is the only reliable reset, and reloading after an add would interrupt the reader.
- **A visible challenge (CAPTCHA).** It puts a task in front of readers who rely on predictable, low-effort interactions.

## Consequences

- In a build with the check on, a tab that has added something keeps Vercel's challenge script and the fetch wrapper until it is reloaded.
- The BotID proxy path in `vercel.json` must match the installed `botid` version. `tests/unit/vercel-botid-rewrites.test.ts` reads the path from the installed client, so a version bump that moves it fails there.
- The privacy policy says the bot check may run and when it does (issue #161).
