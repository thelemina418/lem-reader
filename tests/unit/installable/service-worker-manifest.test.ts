// @vitest-environment node
// Issue #159 — what a production build tells its service worker to cache.
// The worker caches the app shell and fonts; the version changes whenever
// any cached byte does, so a new deploy always installs a new worker.
import { describe, expect, it } from "vitest";
import { serviceWorkerManifest } from "../../../scripts/lib/sw-manifest.mjs";

const bytes = (text: string) => new TextEncoder().encode(text);

const build = [
  { path: "index.html", bytes: bytes("<html>") },
  { path: "assets/index-abc123.js", bytes: bytes("app") },
  { path: "assets/index-abc123.css", bytes: bytes("css") },
  { path: "fonts/literata-var.woff2", bytes: bytes("font") },
  { path: "manifest.webmanifest", bytes: bytes("{}") },
  { path: "icons/icon-192.png", bytes: bytes("png") },
  { path: "icons/og-image.png", bytes: bytes("card") },
  { path: "sw.js", bytes: bytes("worker") },
  { path: "assets/index-abc123.js.map", bytes: bytes("map") },
];

describe("service worker manifest", () => {
  it("caches index.html as the app shell under /", () => {
    expect(serviceWorkerManifest(build).precache).toContain("/");
    expect(serviceWorkerManifest(build).precache).not.toContain("/index.html");
  });

  it("caches the built app, its fonts, icons and the web app manifest", () => {
    expect(serviceWorkerManifest(build).precache).toEqual([
      "/",
      "/assets/index-abc123.css",
      "/assets/index-abc123.js",
      "/fonts/literata-var.woff2",
      "/icons/icon-192.png",
      "/manifest.webmanifest",
    ]);
  });

  it("leaves out the worker itself, source maps and the social share card", () => {
    const precache = serviceWorkerManifest(build).precache;
    expect(precache).not.toContain("/sw.js");
    expect(precache).not.toContain("/assets/index-abc123.js.map");
    expect(precache).not.toContain("/icons/og-image.png");
  });

  it("gives an identical build the same version", () => {
    expect(serviceWorkerManifest(build).version).toBe(
      serviceWorkerManifest([...build].reverse()).version,
    );
  });

  it("gives a new version when any cached file changes, even one with a fixed name", () => {
    const changed = build.map((file) =>
      file.path === "index.html" ? { ...file, bytes: bytes("<html lang=en>") } : file,
    );
    expect(serviceWorkerManifest(changed).version).not.toBe(serviceWorkerManifest(build).version);
  });
});
