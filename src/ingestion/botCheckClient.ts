// src/ingestion/botCheckClient.ts
// Issue #157 — the client half of the /api/ingest bot check (Vercel BotID).
// BotID's client wraps `fetch` so requests to the protected route carry its
// invisible challenge headers; the function (api-src/ingest.ts) checks them.
// No challenge step is ever shown to the reader.
//
// Loaded LAZILY, on the first ingest request — never at app start — so a
// reader who only reads never loads it. Once loaded it stays for the tab:
// initBotId wraps window.fetch (non-ingest requests pass through untouched)
// and BotID's challenge script, fetched on the first protected request,
// stays in the page (ADR 0023). In builds where the check is off
// (`__BOT_CHECK__`, decided by scripts/lib/bot-check.mjs) the import is dead
// code and never ships.

const PROTECTED = [{ path: "/api/ingest", method: "POST" }];

interface BotIdModule {
  initBotId: (options: { protect: typeof PROTECTED }) => void;
}

export interface BotCheckClient {
  /** Resolves once ingest requests will carry the bot check (or it is off). */
  ready(): Promise<void>;
}

export function createBotCheckClient(options: {
  enabled: boolean;
  load: () => Promise<BotIdModule>;
}): BotCheckClient {
  let started: Promise<void> | null = null;
  return {
    ready() {
      if (!options.enabled) return Promise.resolve();
      started ??= options
        .load()
        .then(({ initBotId }) => initBotId({ protect: PROTECTED }))
        .catch((e: unknown) => {
          // The request still goes ahead; without the headers the server's
          // check refuses it calmly ("request-unverified") rather than the
          // reader seeing a broken button.
          console.error("[ingest] bot check failed to load", e);
        });
      return started;
    },
  };
}

// Read here, not from a module shared with api-src/ingest.ts: Vite drops the
// BotID chunk only when this condition folds to a literal in this file (a
// shared flag module kept the chunk in the off build).
declare const __BOT_CHECK__: boolean | undefined;

const BOT_CHECK = typeof __BOT_CHECK__ !== "undefined" && __BOT_CHECK__;

/** The app's one bot-check client. */
export const botCheckClient = createBotCheckClient({
  enabled: BOT_CHECK,
  // The literal-false branch lets the bundler drop the BotID chunk entirely.
  load: BOT_CHECK
    ? () => import("botid/client/core")
    : () => Promise.reject(new Error("bot check is off in this build")),
});
