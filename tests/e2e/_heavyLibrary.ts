// Issue #101 (spec #100) — seed the HEAVY LIBRARY (tests/fixtures/heavyLibrary.ts)
// into the app's IndexedDB from a Playwright test. Shared by #101 (reader →
// library navigation), #102 (review panel) and #103 (page-turn lag); usage in
// docs/agents/heavy-library-seed.md.
//
// Rows go in through raw IndexedDB (the read-nav / progress-recent seeding
// discipline) in ONE transaction, after the app has booted once so Dexie
// has created every store at the current schema version. The page is left
// on the Library after a FULL reload, so every snapshot consumer's first
// load reads the seeded rows.

import { expect, type Page } from "@playwright/test";
import { BASE } from "./_base";
import { gotoThenReload } from "./_navigation";
import {
  heavyLibrary,
  type HeavyLibrary,
  type HeavyLibraryOptions,
} from "../fixtures/heavyLibrary";
import { LIBRARY_HEADING } from "./_library";

const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

const cache = new Map<string, HeavyLibrary>();

/** Build (once per worker per options) the deterministic heavy library. */
export function heavyLibraryRows(options: HeavyLibraryOptions = {}): HeavyLibrary {
  const key = JSON.stringify(options);
  let lib = cache.get(key);
  if (!lib) {
    lib = heavyLibrary(options);
    cache.set(key, lib);
  }
  return lib;
}

/**
 * Wipe the database, boot the app, write the heavy library, and land on the
 * Library with a full reload. Returns the seeded rows (ids, counts) so the
 * caller can pick an article to open. Takes ~10–30 s on a loaded box —
 * give the calling test a generous timeout.
 */
export async function seedHeavyLibrary(
  page: Page,
  options: HeavyLibraryOptions = {},
): Promise<HeavyLibrary> {
  const lib = heavyLibraryRows(options);
  await page.route(/\.(png|jpe?g|gif|webp|svg)(\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: PIXEL_SVG }),
  );
  await page.goto(`${BASE}/`);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase("lem-reader");
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      }),
  );
  // A REAL reload so Dexie reopens and creates the stores.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();

  const stores: Record<string, unknown[]> = {
    articles: lib.articles,
    highlights: lib.highlights,
    notes: lib.notes,
    articleNotes: lib.articleNotes,
    readingSessions: lib.readingSessions,
    location: lib.locations,
  };
  await page.evaluate(
    (rows) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("lem-reader");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const names = Object.keys(rows);
          const missing = names.filter((n) => !db.objectStoreNames.contains(n));
          if (missing.length > 0) {
            db.close();
            reject(new Error(`heavy library seed: missing stores ${missing.join(", ")}`));
            return;
          }
          const tx = db.transaction(names, "readwrite");
          for (const name of names) {
            const store = tx.objectStore(name);
            for (const row of rows[name]!) store.put(row);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    stores,
  );

  await gotoThenReload(page, `${BASE}/#/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible();
  // The switcher's All count is the whole seed (the list itself draws in
  // "Show more" batches, so a given row need not be on the page).
  // (the bundled starter article may ride along, so at least the seed).
  await expect
    .poll(
      async () => {
        const name = (await page.locator(".view-switcher a[href='#/all']").textContent()) ?? "";
        return Number(/\((\d+)\)/.exec(name)?.[1] ?? 0);
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(lib.articles.length);
  await expect(page.locator(".library-list > li").first()).toBeAttached();
  return lib;
}
