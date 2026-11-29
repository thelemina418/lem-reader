// src/vite-env.d.ts
// Ambient types for Vite-provided globals. The tsconfig `types` array already
// pulls in "vite/client"; the triple-slash reference below keeps this file
// self-sufficient if that ever changes. The build-time defines
// (vite.config.ts `define` block) are read through typeof-guarded resolvers
// in src/channel/channel.ts: `__APP_VERSION__` (package.json — Phase 9
// D9-04, also the export bundle's diagnostic appVersion) and, from issue
// #45, `__APP_COMMIT__` (the short SHA from scripts/lib/commit-sha.mjs).
/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
