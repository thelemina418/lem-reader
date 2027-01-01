// src/channel/channel.ts
// The host rules. Issue #46 adds the Legacy-domain rule beside the Channel
// rule so both share one host normalization (the Legacy domain is a
// Production host, not a channel — ADR 0013).
//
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
  return normalizeHost(hostname) === NEXT_HOSTNAME ? "next" : "production";
}

/** The one host normalization both host rules share: case- and port-blind. */
function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/:\d+$/, "");
}

/** Issue #46 — the Legacy domain (ADR 0013: still serves Production, no
 * redirect, because libraries live in per-origin IndexedDB). Exact match. */
const LEGACY_HOSTNAME = "lem-reader.vercel.app";

/**
 * True only when the hostname is exactly the Legacy domain, with the Channel
 * rule's normalization. The new address, the Next domain, raw deployment
 * URLs and local hosts are never Legacy.
 */
export function isLegacyDomain(hostname: string): boolean {
  return normalizeHost(hostname) === LEGACY_HOSTNAME;
}

/**
 * The Settings version line, labeled with the product name so it never reads
 * as a stray number: `Keepbook Next · <version> · <sha>` on Next,
 * `Keepbook <version>` on Production (the SHA is a Next-only diagnostic).
 */
export function versionLine(channel: Channel, version: string, sha: string): string {
  return channel === "next" ? `Keepbook Next · ${version} · ${sha}` : `Keepbook ${version}`;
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

/**
 * Whether the running page is on the Legacy domain. DEV-only test seam (the
 * currentChannel() twin): e2e forces it with `window.__lemLegacyDomainOverride
 * = true` because the local host is never Legacy. Stripped from the
 * production build.
 */
export function onLegacyDomain(): boolean {
  if (import.meta.env.DEV) {
    const override = (window as unknown as { __lemLegacyDomainOverride?: unknown })
      .__lemLegacyDomainOverride;
    if (typeof override === "boolean") return override;
  }
  return isLegacyDomain(window.location.hostname);
}
