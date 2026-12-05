// tests/e2e/installable/manifest.spec.ts
// Issue #158 — Chromium's own manifest checks: the page links a manifest the
// browser parses without errors or warnings, and every icon it lists
// resolves to a PNG. Chromium-only: the checks are DevTools-protocol calls
// (Page.getAppManifest), which Firefox and WebKit don't expose.
import { test, expect } from "@playwright/test";
import { BASE } from "../_base";

type ManifestError = { message: string; critical: number };
type AppManifest = {
  url: string;
  errors: ManifestError[];
  /** Chromium's parsed manifest (experimental CDP field). */
  manifest?: { name?: string; icons?: { url: string; sizes: string; type: string }[] };
};

test.describe("installable web app (#158)", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "DevTools manifest checks are Chromium-only",
  );

  test("Chromium parses the manifest cleanly and every icon resolves", async ({ page }) => {
    await page.goto(`${BASE}/`);
    const cdp = await page.context().newCDPSession(page);
    const manifest = (await cdp.send("Page.getAppManifest")) as unknown as AppManifest;

    expect(manifest.url).toBe(`${BASE}/manifest.webmanifest`);
    expect(manifest.errors).toEqual([]);
    expect(manifest.manifest?.name).toBe("Keepbook");

    const icons = manifest.manifest?.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(4);
    for (const icon of icons) {
      const response = await page.request.get(icon.url);
      expect(response.status(), icon.url).toBe(200);
      expect(response.headers()["content-type"], icon.url).toBe("image/png");
    }

    // The installability checks that a manifest can fail (name, icons,
    // start_url, display). A service worker is not required (#159 adds one).
    const { installabilityErrors } = (await cdp.send("Page.getInstallabilityErrors")) as {
      installabilityErrors: { errorId: string }[];
    };
    expect(installabilityErrors).toEqual([]);
  });
});
