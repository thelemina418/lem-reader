// src/ingestion/library/booksShownAs.ts
// Issue #207 (CONTEXT.md "Shelf") — how the library shows books on this
// device: as covers on the shelf (the default) or as rows among the
// articles. The one place an absent setting is interpreted.
import type { Book, BooksShownAs } from "../../content/schema";
import type { LibraryListEntry } from "./libraryOrder";

export const DEFAULT_BOOKS_SHOWN_AS: BooksShownAs = "covers";

export const BOOKS_SHOWN_AS_OPTIONS: ReadonlyArray<{ id: BooksShownAs; label: string }> = [
  { id: "covers", label: "Covers" },
  { id: "rows", label: "Rows" },
];

/** The stored choice, or the default when none is stored. */
export function booksShownAs(stored: BooksShownAs | undefined): BooksShownAs {
  return stored ?? DEFAULT_BOOKS_SHOWN_AS;
}

/**
 * Split the ONE ordered library list for the chosen mode. Covers moves every
 * book onto the shelf, keeping the library's order (the shelf never sorts on
 * its own), and leaves the articles as rows; Rows keeps the merged list
 * exactly as it was, with an empty shelf.
 */
export function splitForShelf(
  entries: readonly LibraryListEntry[],
  mode: BooksShownAs,
): { shelfBooks: Book[]; listEntries: LibraryListEntry[] } {
  if (mode === "rows") return { shelfBooks: [], listEntries: [...entries] };
  const shelfBooks: Book[] = [];
  const listEntries: LibraryListEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "book") shelfBooks.push(entry.book);
    else listEntries.push(entry);
  }
  return { shelfBooks, listEntries };
}
