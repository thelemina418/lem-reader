// src/channel/channel.ts
// Issue #45 — the channel identity. ONE build serves both channels (ADR
// 0013: a release promotes the Next deployment without rebuilding it), so
// the channel is decided at RUNTIME from the hostname, never baked in.

export type Channel = "next" | "production";

/** The only host that is the Next channel. Exact match — no wildcards. */
const NEXT_HOSTNAME = "next.reader.thelemina.dev";

/**
 * Next only when the hostname is exactly the Next host, ignoring letter case
 * and any port; every other host (Production domains, raw *.vercel.app
 * deployment URLs, localhost) is Production.
 */
export function channelForHostname(hostname: string): Channel {
  const host = hostname.trim().toLowerCase().replace(/:\d+$/, "");
  return host === NEXT_HOSTNAME ? "next" : "production";
}

/**
 * The Settings version line: `Next · <version> · <sha>` on Next, the version
 * alone on Production (the SHA is a Next-only diagnostic).
 */
export function versionLine(channel: Channel, version: string, sha: string): string {
  return channel === "next" ? `Next · ${version} · ${sha}` : version;
}

/**
 * The package.json version, define-replaced as `__APP_VERSION__` at build
 * time (vite.config.ts). Without the define (vitest) the typeof guard
 * yields "dev" instead of a ReferenceError. Also the export bundle's
 * diagnostic-only appVersion (D9-04, read by ExportImportService) — no
 * security decision reads it (T-9-04).
 */
export function resolveAppVersion(): string {
  return typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";
}

/**
 * The built-in short commit SHA. Under the Vite build `__APP_COMMIT__` is
 * define-replaced (vite.config.ts); code that runs without the define (unit
 * tests) gets "dev" instead of a ReferenceError — the resolveAppVersion()
 * guard.
 */
export function resolveAppCommit(): string {
  return typeof __APP_COMMIT__ !== "undefined" ? __APP_COMMIT__ : "dev";
}

/**
 * The running page's channel. DEV-only test seam: e2e forces a channel with
 * `window.__lemChannelOverride` (set by an init script) because the local
 * host is always Production. Stripped from the production build, so a
 * deployed page can only ever take its channel from its hostname.
 */
export function currentChannel(): Channel {
  if (import.meta.env.DEV) {
    const override = (window as unknown as { __lemChannelOverride?: unknown }).__lemChannelOverride;
    if (override === "next" || override === "production") return override;
  }
  return channelForHostname(window.location.hostname);
}
