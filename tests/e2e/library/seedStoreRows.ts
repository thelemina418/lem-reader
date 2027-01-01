import type { Page } from "@playwright/test";

/** Seed validated fixture rows after the app has initialized its database. */
export async function seedStoreRows<T>(
  page: Page,
  store:
    | "articles"
    | "books"
    | "location"
    | "completions"
    | "highlights"
    | "collections"
    | "corrections"
    | "readingSessions"
    | "settings",
  rows: readonly T[],
): Promise<void> {
  await page.evaluate(
    async ({ store, rows }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("lem-reader");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(store)) {
            db.close();
            reject(new Error(`Missing fixture store: ${store}`));
            return;
          }
          const transaction = db.transaction(store, "readwrite");
          for (const row of rows) transaction.objectStore(store).put(row);
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onabort = () => {
            db.close();
            reject(transaction.error);
          };
        };
      });
    },
    { store, rows: [...rows] },
  );
}

/** Issue #240 — seed one recorded visit of `activeSeconds` Time read for an
 * article (the row shape useReadingSession writes). A reading whose saved
 * position is still at the opening is in progress once it has accrued
 * IN_PROGRESS_MINIMUM_SECONDS; seeding stands in for sitting on the page. */
export async function seedTimeRead(
  page: Page,
  articleId: string,
  activeSeconds: number,
): Promise<void> {
  await seedStoreRows(page, "readingSessions", [
    {
      schemaVersion: 1,
      id: `seeded-visit-${articleId}`,
      articleId,
      startedAt: "2026-01-02T00:00:00.000Z",
      endedAt: "2026-01-02T00:01:00.000Z",
      startOffset: 0,
      endOffset: 0,
      activeSeconds,
    },
  ]);
}
