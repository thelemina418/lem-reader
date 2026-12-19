// tests/unit/library/library-sort-select.test.tsx
// Issue #115 / #241 — component coverage for a library section's sort
// control. The e2e suite owns ordering truth in real browsers; this suite
// pins the CONTROL contract:
//   1. the native <select> renders the section's orders with the persisted
//      value selected, named by its visually hidden label;
//   2. a change lifts the chosen order to the parent (LibraryView writes it
//      through SettingsContext — persistence + bundle travel);
//   3. the parent owns the value (controlled).
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LibrarySortSelect } from "../../../src/ingestion/library/LibrarySortSelect";
import {
  ARTICLE_SORT_OPTIONS,
  BOOK_SORT_OPTIONS,
} from "../../../src/ingestion/library/librarySections";
import type { ArticleSort } from "../../../src/content/schema";

function ArticlesSort({ sort, onSortChange }: { sort: ArticleSort; onSortChange: () => void }) {
  return (
    <LibrarySortSelect
      id="library-sort-articles"
      label="Sort articles by"
      options={ARTICLE_SORT_OPTIONS}
      sort={sort}
      onSortChange={onSortChange}
    />
  );
}

describe("LibrarySortSelect (issues #115, #241)", () => {
  it("lists the Articles orders, Source included, with the persisted value selected", () => {
    render(<ArticlesSort sort="recently-added" onSortChange={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: "Sort articles by" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "Recently read",
      "Recently added",
      "Title",
      "Author",
      "Source",
    ]);
    expect(select.value).toBe("recently-added");
  });

  it("lists the Books orders without Source", () => {
    render(
      <LibrarySortSelect
        id="library-sort-books"
        label="Sort books by"
        options={BOOK_SORT_OPTIONS}
        sort="author"
        onSortChange={vi.fn()}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Sort books by" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "Recently read",
      "Recently added",
      "Title",
      "Author",
    ]);
    expect(select.value).toBe("author");
  });

  it("lifts the chosen order to the parent on change", () => {
    const onSortChange = vi.fn();
    render(<ArticlesSort sort="recently-added" onSortChange={onSortChange} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort articles by" }), {
      target: { value: "source" },
    });
    expect(onSortChange).toHaveBeenCalledWith("source");
  });

  it("stays controllable — the DOM value follows the prop, not the event", () => {
    const onSortChange = vi.fn();
    const { rerender } = render(<ArticlesSort sort="recently-added" onSortChange={onSortChange} />);
    const select = screen.getByRole("combobox", { name: "Sort articles by" }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "title" } });
    expect(select.value).toBe("recently-added");
    rerender(<ArticlesSort sort="title" onSortChange={onSortChange} />);
    expect(select.value).toBe("title");
  });
});
