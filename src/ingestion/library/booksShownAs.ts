// src/ingestion/library/booksShownAs.ts
// Issue #207 (CONTEXT.md "Shelf") — how the library shows books on this
// device: as covers on the shelf (the default) or as rows, in the Books
// section either way (issue #241). The one place an absent setting is
// interpreted.
import type { BooksShownAs } from "../../content/schema";

export const DEFAULT_BOOKS_SHOWN_AS: BooksShownAs = "covers";

export const BOOKS_SHOWN_AS_OPTIONS: ReadonlyArray<{ id: BooksShownAs; label: string }> = [
  { id: "covers", label: "Covers" },
  { id: "rows", label: "Rows" },
];

/** The stored choice, or the default when none is stored. */
export function booksShownAs(stored: BooksShownAs | undefined): BooksShownAs {
  return stored ?? DEFAULT_BOOKS_SHOWN_AS;
}
