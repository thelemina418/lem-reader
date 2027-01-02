// Issue #157 — whether this build turns on the Vercel BotID bot check for
// POST /api/ingest. Read ONCE at build time by both vite.config.ts (the client
// attaches BotID's headers) and scripts/build-api.mjs (the function demands
// them), so the two halves always ship together. Off unless the build sets
// KEEPBOOK_BOT_CHECK=1: the deploy workflow passes the repository variable of
// that name, which a person sets once BotID is verified on a Next deploy
// (docs/ingest-limits.md). Local, dev, e2e and container builds stay off —
// BotID only runs on Vercel.

/**
 * @param {{ env?: Record<string, string | undefined> }} [sources]
 * @returns {boolean}
 */
export function resolveBotCheck(sources = {}) {
  const env = sources.env ?? process.env;
  return (env.KEEPBOOK_BOT_CHECK ?? "").trim() === "1";
}
