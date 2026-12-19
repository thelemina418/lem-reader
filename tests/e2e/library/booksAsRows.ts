import { expect, type Page } from "@playwright/test";
import { BASE } from "../_base";
import { DEFAULT_SETTINGS } from "../../../src/settings/defaults";
import { LIBRARY_HEADING } from "../_library";

/**
 * Issue #207 — books default to the shelf of covers. Specs written against
 * the book row (its chapter disclosure, skip note, row anatomy) choose
 * "Books shown as: Rows" first, exactly as a reader would in Settings, by
 * writing the per-device preference into the existing reader-prefs row
 * (or the defaults when none exists yet), then reloading so the app
 * hydrates it. Call it after any database wipe: it opens the app first so
 * the database exists before the write.
 */
export async function showBooksAsRows(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 15_000,
  });
  await page.evaluate(
    async (defaults) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("lem-reader");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("settings")) {
            db.close();
            reject(new Error("The settings store is missing; open the app before choosing rows."));
            return;
          }
          const tx = db.transaction("settings", "readwrite");
          const store = tx.objectStore("settings");
          const read = store.get("reader-prefs");
          read.onsuccess = () => {
            const current = (read.result as { value?: Record<string, unknown> } | undefined)?.value;
            store.put({
              key: "reader-prefs",
              value: { ...(current ?? defaults), booksShownAs: "rows" },
            });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
    },
    DEFAULT_SETTINGS as unknown as Record<string, unknown>,
  );
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: LIBRARY_HEADING })).toBeVisible({
    timeout: 15_000,
  });
}
