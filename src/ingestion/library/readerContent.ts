// src/ingestion/library/readerContent.ts
// Issue #46 — the Legacy-domain notice's content rule, a pure fold over the
// ONE library snapshot (no separate load); issue #156 adds the back-up
// reminder's item count over the same snapshot.
import { STARTER_ARTICLE_ID } from "../../persistence/starterArticleStore";
import type { LibrarySnapshot } from "./librarySnapshot";

/**
 * True when an export would carry something the reader made: any article,
 * book or collection other than the starter article, or any highlight or
 * note (including ones on the starter). The untouched starter alone is not.
 */
export function holdsReaderContent(
  snapshot: Pick<
    LibrarySnapshot,
    "articles" | "books" | "collectionCount" | "highlights" | "notes" | "articleNotes"
  >,
): boolean {
  return (
    snapshot.articles.some((article) => article.id !== STARTER_ARTICLE_ID) ||
    snapshot.books.length > 0 ||
    snapshot.collectionCount > 0 ||
    snapshot.highlights.length > 0 ||
    snapshot.notes.length > 0 ||
    snapshot.articleNotes.length > 0
  );
}

/**
 * Issue #156 — the back-up reminder's growth signal: how many things an
 * export would carry that the reader made (articles other than the starter,
 * highlights, highlight notes and article notes). Books count through their
 * chapter articles; collections are not counted (an empty grouping is not
 * worth a reminder on its own).
 */
export function backupItemCount(
  snapshot: Pick<LibrarySnapshot, "articles" | "highlights" | "notes" | "articleNotes">,
): number {
  const addedArticles = snapshot.articles.filter(
    (article) => article.id !== STARTER_ARTICLE_ID,
  ).length;
  return (
    addedArticles +
    snapshot.highlights.length +
    snapshot.notes.length +
    snapshot.articleNotes.length
  );
}
