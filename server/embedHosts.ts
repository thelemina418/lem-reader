// server/embedHosts.ts
// Spec #81 — the one host test the embed recognizers share
// (server/embedCards.ts, server/postEmbeds.ts).

/** Is `url` on one of `hosts`, or its `www.` / `m.` form? */
export function hostIs(url: URL, ...hosts: string[]): boolean {
  const host = url.hostname.toLowerCase();
  return hosts.some((h) => host === h || host === `www.${h}` || host === `m.${h}`);
}
