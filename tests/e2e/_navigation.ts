import type { Page } from "@playwright/test";

/**
 * Go to `url`, then reload it, so the app starts cold there.
 *
 * Use this instead of `page.goto()` directly followed by `page.reload()`
 * (issue #281; lint enforces it). When only the `#/…` part changes, `goto`
 * finishes as soon as Firefox's page process reports the new address, a moment
 * before the browser process records it in history. Playwright reloads from the
 * browser process, so on a busy machine the reload could open the PREVIOUS
 * address. An answer from the page arrives after the history update, so
 * waiting for one closes the gap.
 */
export async function gotoThenReload(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.evaluate(() => undefined);
  await page.reload();
}
