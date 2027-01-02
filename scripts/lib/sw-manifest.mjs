// Issue #159 — what a production build tells its service worker to cache.
//
// The worker precaches the whole app shell: index.html (keyed "/", the only
// page — the app routes with the URL hash), every built asset, the fonts,
// the icons and the web app manifest. Three things are left out on purpose:
// the worker script itself (the browser fetches it fresh to look for
// updates), source maps, and the social share card (icons/og-image.png is
// for link previews; the installed app never shows it).
//
// The version is a hash of every precached path and its bytes, so a deploy
// that changes anything — even a file with a fixed name like index.html or a
// font — ships a different worker, and the browser installs it.
import { createHash } from "node:crypto";

const LEFT_OUT = [/^sw\.js$/, /\.map$/, /^icons\/og-image\.png$/];

/**
 * @param {readonly { path: string, bytes: Uint8Array }[]} files build output, paths relative to the out dir
 * @returns {{ version: string, precache: string[] }}
 */
export function serviceWorkerManifest(files) {
  const kept = files
    .filter((file) => !LEFT_OUT.some((pattern) => pattern.test(file.path)))
    .map((file) => ({ url: file.path === "index.html" ? "/" : `/${file.path}`, bytes: file.bytes }))
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

  const hash = createHash("sha256");
  for (const file of kept) {
    hash.update(file.url);
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return { version: hash.digest("hex").slice(0, 16), precache: kept.map((file) => file.url) };
}
