export type ServiceWorkerManifest = { version: string; precache: string[] };
export function serviceWorkerManifest(
  files: readonly { path: string; bytes: Uint8Array }[],
): ServiceWorkerManifest;
