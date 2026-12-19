// tests/unit/library/library-sections.test.ts
// Issue #241 — the one place an absent section setting is interpreted.
import { describe, expect, it } from "vitest";
import {
  articleSort,
  bookSort,
  isSectionCollapsed,
  toggleSectionCollapsed,
} from "../../../src/ingestion/library/librarySections";

describe("library section settings (issue #241)", () => {
  it("an unset order reads as Recently added; a set one as itself", () => {
    expect(bookSort({})).toBe("recently-added");
    expect(articleSort({})).toBe("recently-added");
    expect(bookSort({ bookSort: "author" })).toBe("author");
    expect(articleSort({ articleSort: "source" })).toBe("source");
  });

  it("every section is open until the reader collapses it, and toggles back", () => {
    expect(isSectionCollapsed({}, "books")).toBe(false);
    const collapsed = toggleSectionCollapsed({}, "books");
    expect(collapsed).toEqual(["books"]);
    expect(isSectionCollapsed({ collapsedLibrarySections: collapsed }, "books")).toBe(true);
    expect(isSectionCollapsed({ collapsedLibrarySections: collapsed }, "articles")).toBe(false);
    expect(
      toggleSectionCollapsed({ collapsedLibrarySections: ["books", "articles"] }, "books"),
    ).toEqual(["articles"]);
  });
});
