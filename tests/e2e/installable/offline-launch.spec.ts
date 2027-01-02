// tests/e2e/installable/offline-launch.spec.ts
// Issue #159 — an installed Keepbook opens with no network.
//
// The service worker exists only in production builds (the dev server that
// every other spec uses never registers one), so this spec builds the app
// for production and serves the out dir itself: a small static server with
// no HTTP caching, so a rebuild into the same dir behaves like a deploy (the
// old hashed files are gone, the same way they are after a Vercel deploy).
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";

const ROOT = new URL("../../../", import.meta.url).pathname;
const OFFLINE_COPY =
  "You're offline. Adding an article needs a connection; your library and saved articles still open.";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

let outDir = "";
let server: Server;
let base = "";
/** The network is gone: the server drops every connection unanswered. */
let serverDown = false;

/** A production build into outDir, as a deploy would ship it. */
function build(commit: string) {
  execFileSync(
    process.execPath,
    [
      join(ROOT, "node_modules/vite/bin/vite.js"),
      "build",
      "--outDir",
      outDir,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    { cwd: ROOT, env: { ...process.env, LEM_COMMIT_SHA: commit }, stdio: "pipe" },
  );
}

/** The entry module the shipped index.html loads: it names the build. */
function shippedEntry(): string {
  const html = readFileSync(join(outDir, "index.html"), "utf-8");
  const match = /<script type="module" crossorigin src="([^"]+)"/.exec(html);
  if (!match) throw new Error("no entry module in index.html");
  return match[1]!;
}

async function runningEntry(page: Page): Promise<string> {
  return page.evaluate(
    () => new URL(document.querySelector<HTMLScriptElement>("script[type=module]")!.src).pathname,
  );
}

/**
 * Take the network away. The server stops answering in every engine, so only
 * the service worker can supply the app. Chromium and Firefox also get
 * Playwright's offline mode; its WebKit refuses every navigation in that mode
 * ("WebKit encountered an internal error"), even one a service worker serves.
 */
async function loseNetwork(context: BrowserContext, browserName: string) {
  serverDown = true;
  if (browserName !== "webkit") await context.setOffline(true);
}

async function waitForOfflineReady(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test.describe("offline launch (#159)", () => {
  test.describe.configure({ mode: "serial", timeout: 180_000 });

  test.beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), "keepbook-offline-"));
    build("aaaaaaa");
    server = createServer((req, res) => {
      if (serverDown) {
        req.socket.destroy();
        return;
      }
      const path = new URL(req.url ?? "/", "http://x").pathname;
      const file = join(outDir, normalize(path === "/" ? "/index.html" : path));
      try {
        if (!file.startsWith(outDir) || !statSync(file).isFile()) throw new Error("missing");
        res.writeHead(200, {
          "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
          "Cache-Control": "no-cache",
        });
        res.end(readFileSync(file));
      } catch {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.beforeEach(() => {
    serverDown = false;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(outDir, { recursive: true, force: true });
  });

  test("with the network off, a reload opens the library and a saved article", async ({
    page,
    context,
    browserName,
  }) => {
    await page.goto(`${base}/#/`);
    await expect(page.getByRole("heading", { level: 1, name: "My library" })).toBeVisible();
    await waitForOfflineReady(page);

    await loseNetwork(context, browserName);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "My library" })).toBeVisible();

    await page.goto(`${base}/#/article/essay-long-form`);
    await expect(
      page.getByRole("heading", { level: 1, name: "The looting of science fiction" }),
    ).toBeVisible();
    // The reading fonts came from the cache too.
    expect(await page.evaluate(() => document.fonts.check('16px "Literata"'))).toBe(true);
  });

  test("adding an article offline says so calmly", async ({ page, context, browserName }) => {
    await page.goto(`${base}/#/`);
    await waitForOfflineReady(page);
    await loseNetwork(context, browserName);
    await page.reload();

    await page.getByRole("button", { name: "Add to Library" }).click();
    await page.getByLabel("Add by URL").fill("https://example.com/an-article");
    // Already offline except in WebKit, where only the navigation above had to
    // come first: this is what sets navigator.onLine there.
    await context.setOffline(true);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("dialog.add-dialog")).toContainText(OFFLINE_COPY);
  });

  test("a new deploy waits for the next launch and never strands an open session", async ({
    context,
  }) => {
    const reading = await context.newPage();
    await reading.goto(`${base}/#/`);
    await waitForOfflineReady(reading);
    const firstBuild = await runningEntry(reading);

    // Deploy: the old build's hashed files are gone from the server.
    build("bbbbbbb");
    const secondBuild = shippedEntry();
    expect(secondBuild).not.toBe(firstBuild);

    // The open session finds the update, which waits instead of taking over.
    await reading.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update();
    });
    await reading.waitForFunction(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.waiting !== null;
    });
    // A lazily loaded view of the old build still opens: its chunk comes
    // from the old build's cache, not the server that no longer has it.
    await reading.goto(`${base}/#/feed`);
    await expect(reading.getByRole("heading", { level: 1, name: "Feed" })).toBeVisible();
    expect(await runningEntry(reading)).toBe(firstBuild);

    // Close every window, then launch again: the new build runs.
    await reading.close();
    const relaunched = await context.newPage();
    await expect
      .poll(
        async () => {
          await relaunched.goto(`${base}/#/`);
          return runningEntry(relaunched);
        },
        { timeout: 30_000 },
      )
      .toBe(secondBuild);
  });
});
