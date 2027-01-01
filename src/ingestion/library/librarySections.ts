// src/ingestion/library/librarySections.ts
// Issue #241 (CONTEXT.md "Library section") — the library page's three
// headed sections: Continue reading, Books, Articles. This is the one place
// an absent section setting is interpreted: an unset order reads as
// Recently added (the order the library shipped with), and an unset
// collapsed list reads as every section open.
import type { ArticleSort, BookSort, LibrarySectionId, ReaderSettings } from "../../content/schema";

export const DEFAULT_SECTION_SORT = "recently-added" satisfies BookSort & ArticleSort;

/** The Books section's orders, in the order its control lists them. */
export const BOOK_SORT_OPTIONS: ReadonlyArray<{ id: BookSort; label: string }> = [
  { id: "recently-opened", label: "Recently read" },
  { id: "recently-added", label: "Recently added" },
  { id: "title", label: "Title" },
  { id: "author", label: "Author" },
];

/** The Articles section's orders: the book orders plus Source. */
export const ARTICLE_SORT_OPTIONS: ReadonlyArray<{ id: ArticleSort; label: string }> = [
  ...BOOK_SORT_OPTIONS,
  { id: "source", label: "Source" },
];

export function bookSort(settings: Pick<ReaderSettings, "bookSort">): BookSort {
  return settings.bookSort ?? DEFAULT_SECTION_SORT;
}

export function articleSort(settings: Pick<ReaderSettings, "articleSort">): ArticleSort {
  return settings.articleSort ?? DEFAULT_SECTION_SORT;
}

export function isSectionCollapsed(
  settings: Pick<ReaderSettings, "collapsedLibrarySections">,
  section: LibrarySectionId,
): boolean {
  return settings.collapsedLibrarySections?.includes(section) ?? false;
}

/** The collapsed list with `section` flipped (each section listed once). */
export function toggleSectionCollapsed(
  settings: Pick<ReaderSettings, "collapsedLibrarySections">,
  section: LibrarySectionId,
): LibrarySectionId[] {
  const collapsed = settings.collapsedLibrarySections ?? [];
  return collapsed.includes(section)
    ? collapsed.filter((id) => id !== section)
    : [...collapsed, section];
}
