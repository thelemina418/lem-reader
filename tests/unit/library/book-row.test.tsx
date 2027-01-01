// tests/unit/library/book-row.test.tsx
// Plan 12-05 Task 1 — component coverage for the expandable BookRow (D12-01
// + D12-06 + D12-11 + T-12-15). The persistence seams are mocked per-test
// (the AddDialog.test.tsx discipline) so the assertions exercise the
// disclosure semantics, resume targeting, skip disclosure, heading order,
// and the book's read-only tags + Reading details action — never Dexie
// itself.
//
// Contracts pinned (12-05-PLAN Task 1 <action> item 7, as amended by the
// issue #67 locked IA — the title IS the resume affordance):
//   1. the toggle button toggles aria-expanded + the controlled region
//      (whose id matches aria-controls) — native disclosure semantics;
//      issue #201: that button is the metaline's labelled "Book · N
//      chapters" text with the chevron alongside (no icon-only chevron);
//   2. ROW-CLICK does NOT toggle (two gestures, two targets);
//   3. the title link targets the D12-07 last-read chapter id (and the
//      first declared chapter while unread);
//   4. skippedChapterCount renders the calm "N chapters could not be read."
//      note — and ABSENT at 0;
//   5. chapter sub-rows render h3 headings (the book title stays h2 —
//      heading order preserved inside the group);
//   6. the book's tags show read-only (issue #221 — edited only in the
//      book's Reading details, which the row's details action opens);
//   7. the remove trigger is the ⋯ menu's Remove (issue #245; the
//      "Remove <title> from library" name template), not an in-region text
//      button (issue #67 — one arrangement for every row).
//
// Issue #3 — BookRow consumes the ONE LibrarySnapshot (locations + the
// latest-location fold + the grapheme-total fold); the render helper builds
// one directly from the same schema-validated rows (no Dexie here).
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Mock the persistence seams — no Dexie in a component test.
vi.mock("../../../src/ingestion/library/tagsStore", () => ({
  setArticleTags: vi.fn().mockResolvedValue(undefined),
}));

import { BookRow } from "../../../src/ingestion/library/BookRow";
import { ArticleSchema, BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle, LocationRecord } from "../../../src/content/schema";
import { EMPTY_LIBRARY_SNAPSHOT } from "../../../src/ingestion/library/librarySnapshot";
import type { LibrarySnapshot } from "../../../src/ingestion/library/librarySnapshot";
import { graphemeClusters, normalizeText } from "../../../src/content/normalizeText";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";

const BOOK_ID = "epub-book000111";
/** Issue #201 — the disclosure toggle IS the metaline's "Book · N chapters"
 * text (visible label, carrying the count), named for its book so a list
 * of books never reads as a run of identical buttons. */
const TOGGLE_NAME = "Book · 3 chapters of The Synthetic Book";

/** A minimal valid Book over three chapter ids. */
function makeBook(overrides: Record<string, unknown> = {}): Book {
  return BookSchema.parse({
    id: BOOK_ID,
    title: "The Synthetic Book",
    authors: ["Ada Author", "Bob Builder"],
    language: "en",
    chapterArticleIds: [`${BOOK_ID}-c00`, `${BOOK_ID}-c01`, `${BOOK_ID}-c02`],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    addedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

/** A minimal valid epub-chapter article (id + TOC title + bookId). */
function makeChapter(id: string, title: string, chapterIndex: number): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    },
    blocks: [{ kind: "paragraph", content: [{ text: `Body of ${title}.` }] }],
    ingestionMeta: {
      source: "epub-chapter",
      originalHtmlHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      extractionConfidence: "high",
      bookId: BOOK_ID,
      chapterIndex,
    },
  });
}

function loc(articleId: string, graphemeOffset: number, savedAt: string): LocationRecord {
  return LocationRecordSchema.parse({
    schemaVersion: 1,
    articleId,
    revision: 1,
    graphemeOffset,
    savedAt,
  });
}

/** The canonical three-chapter set (Chapter 1/2/3 titles). */
function sampleChapters(): CanonicalArticle[] {
  return [
    makeChapter(`${BOOK_ID}-c00`, "Chapter 1. Loomings", 0),
    makeChapter(`${BOOK_ID}-c01`, "Chapter 2. The Carpet-Bag", 1),
    makeChapter(`${BOOK_ID}-c02`, "Chapter 3. The Sermon", 2),
  ];
}

/** The LibrarySnapshot BookRow consumes, built from the same rows (Issue #3):
 * the totals fold + the latest-location fold derived exactly as the module
 * derives them. */
function snapshotFor(
  chapters: CanonicalArticle[],
  locations: LocationRecord[],
  highlightCountByArticleId: Map<string, number> = new Map(),
): LibrarySnapshot {
  const totalsByArticleId = new Map<string, number>();
  for (const article of chapters) {
    totalsByArticleId.set(
      article.id,
      graphemeClusters(normalizeText(article), article.lang).length,
    );
  }
  return {
    ...EMPTY_LIBRARY_SNAPSHOT,
    articles: chapters,
    chaptersByBook: new Map([[BOOK_ID, chapters]]),
    locations,
    latestLocationByArticleId: latestLocationByArticle(locations),
    totalsByArticleId,
    highlightCountByArticleId,
  };
}

describe("BookRow — disclosure semantics (T-12-15 + D12-01)", () => {
  it("renders the chevron button collapsed with a matching aria-controls region", () => {
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    const toggle = screen.getByRole("button", {
      name: TOGGLE_NAME,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const regionId = toggle.getAttribute("aria-controls");
    expect(regionId).toBe(`chapters-${BOOK_ID}`);
    // The controlled region exists (aria-controls resolves) and is hidden.
    const region = document.getElementById(regionId ?? "");
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute("hidden", "");
  });

  it("chevron click toggles the region open and closed", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    const toggle = screen.getByRole("button", {
      name: TOGGLE_NAME,
    });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const region = document.getElementById(`chapters-${BOOK_ID}`);
    expect(region).not.toBeNull();
    expect(region).not.toHaveAttribute("hidden");
    // Collapse works (the e2e's back-and-forth at unit level).
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(region).toHaveAttribute("hidden", "");
  });

  it("ROW-CLICK does NOT toggle (two gestures, two targets)", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    const toggle = screen.getByRole("button", {
      name: TOGGLE_NAME,
    });
    // Click the card body (the h2 title element inside article.book-card).
    await user.click(screen.getByRole("heading", { name: "The Synthetic Book" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(`chapters-${BOOK_ID}`);
    expect(region).toHaveAttribute("hidden", "");
  });
});

describe("BookRow — the labelled chapter toggle (issue #201)", () => {
  it("the toggle's visible label is the metaline's chapter count, chevron alongside", () => {
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    const toggle = screen.getByRole("button", { name: TOGGLE_NAME });
    // Label-in-name: the visible text (minus the aria-hidden chevron)
    // is the metaline's count, and it starts the accessible name.
    const visible = Array.from(toggle.querySelectorAll("span"))
      .filter((s) => s.getAttribute("aria-hidden") !== "true")
      .map((s) => s.textContent)
      .join("");
    expect(visible).toBe("Book · 3 chapters");
    expect(TOGGLE_NAME.startsWith(visible)).toBe(true);
    // The chevron rides inside the same button (one target, not two).
    expect(toggle.querySelector('[aria-hidden="true"]')?.textContent).toBe("▸");
    // No icon-only chevron button survives beside it.
    expect(screen.queryByRole("button", { name: /^Chapters of/ })).toBeNull();
    // The count is not ALSO repeated as a plain metaline paragraph.
    expect(screen.queryByText("Book · 3 chapters", { selector: "p" })).toBeNull();
  });

  it("a one-chapter book reads in the singular", () => {
    const only = [makeChapter(`${BOOK_ID}-c00`, "Chapter 1. Loomings", 0)];
    render(
      <BookRow
        book={makeBook({ chapterArticleIds: [`${BOOK_ID}-c00`] })}
        chapters={only}
        snapshot={snapshotFor(only, [])}
        onRemove={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Book · 1 chapter of The Synthetic Book" }),
    ).toHaveAttribute("aria-expanded", "false");
  });
});

describe("BookRow — resume targeting (D12-07 + issue #67)", () => {
  // Issue #67 (locked IA, variant A): the TITLE is the resume affordance —
  // it links to the D12-07 last-read chapter while one exists.
  it("the title link href targets the last-read chapter", () => {
    const book = makeBook();
    const locations = [
      loc(`${BOOK_ID}-c00`, 5, "2026-01-02T00:00:00.000Z"),
      loc(`${BOOK_ID}-c02`, 5, "2026-01-06T00:00:00.000Z"), // most recent
    ];
    render(
      <BookRow
        book={book}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), locations)}
        onRemove={() => {}}
      />,
    );
    // Accessible name comes from the link text (the book title itself).
    const titleLink = screen.getByRole("link", { name: "The Synthetic Book" });
    expect(titleLink.getAttribute("href")).toBe(`#/article/${BOOK_ID}-c02`);
    expect(titleLink.textContent).toBe("The Synthetic Book");
  });

  it("an unread book's title links to the first declared chapter", () => {
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    const titleLink = screen.getByRole("link", { name: "The Synthetic Book" });
    expect(titleLink.getAttribute("href")).toBe(`#/article/${BOOK_ID}-c00`);
  });
});

describe("BookRow — skip disclosure (D12-11)", () => {
  it("skippedChapterCount 2 renders the calm plural note", () => {
    render(
      <BookRow
        book={makeBook({ skippedChapterCount: 2 })}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByText("2 chapters could not be read.")).toBeInTheDocument();
  });

  it("skippedChapterCount 1 renders the singular note", () => {
    render(
      <BookRow
        book={makeBook({ skippedChapterCount: 1 })}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByText("1 chapter could not be read.")).toBeInTheDocument();
  });

  it("no skip note at skippedChapterCount 0 (never silently present)", () => {
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});

describe("BookRow — the action cluster (issue #67; #245)", () => {
  it("Remove sits in the book's ⋯ menu with the shared name template", async () => {
    const onRemove = vi.fn();
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={onRemove}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Book actions for The Synthetic Book" });
    await user.click(trigger);
    await user.click(
      screen.getByRole("button", { name: "Remove The Synthetic Book from library" }),
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
    // The menu put focus back on its button before the confirm opens.
    expect(trigger).toHaveFocus();
  });

  it("shows the pencil and ⋯ on the row; the menu leaves Reading details out", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
        onReprocess={() => {}}
        onEdit={() => {}}
      />,
    );
    const cluster = document.querySelector(".book-card > .library-row-actions")!;
    const names = Array.from(cluster.querySelectorAll("button")).map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(names).toEqual([
      "Edit reading details for The Synthetic Book",
      "Book actions for The Synthetic Book",
    ]);
    await user.click(screen.getByRole("button", { name: "Book actions for The Synthetic Book" }));
    const items = Array.from(cluster.querySelectorAll(".overflow-menu-list > li")).map((li) =>
      li.textContent?.trim(),
    );
    expect(items).toEqual([
      "Chapters of The Synthetic Book",
      "Reprocess The Synthetic Book",
      "Remove The Synthetic Book from library",
    ]);
  });
});

describe("BookRow — chapter sub-rows + tags (D12-01 + D12-04)", () => {
  it("chapter sub-rows carry the per-article review entry at ≥ 1 highlight (issue #76)", async () => {
    const user = userEvent.setup();
    const chapters = sampleChapters();
    render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotFor(chapters, [], new Map([[`${BOOK_ID}-c01`, 2]]))}
        onRemove={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    // Issue #245 — the entry lives in each chapter's ⋯ menu.
    await user.click(
      screen.getByRole("button", { name: "More actions for Chapter 2. The Carpet-Bag" }),
    );
    const link = screen.getByRole("link", {
      name: "Review 2 highlights for Chapter 2. The Carpet-Bag",
    });
    expect(link).toHaveAttribute("href", `#/notebook?article=${BOOK_ID}-c01`);
    // Chapters without highlights offer no review link (a disabled item).
    await user.click(screen.getByRole("button", { name: "More actions for Chapter 1. Loomings" }));
    expect(screen.queryByRole("link", { name: /^Review .*Chapter 1\. Loomings/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "No highlights for Chapter 1. Loomings" }),
    ).toBeDisabled();
  });

  it("no review entry on the book row itself (issue #76)", () => {
    const chapters = sampleChapters();
    render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotFor(chapters, [], new Map([[`${BOOK_ID}-c01`, 2]]))}
        onRemove={() => {}}
      />,
    );
    const cluster = document.querySelector(".book-card > .library-row-actions")!;
    expect(cluster.querySelectorAll(".library-row-highlights")).toHaveLength(0);
    // Only the ⋯ button: no onEdit wired, so no pencil.
    expect(cluster.querySelectorAll("button")).toHaveLength(1);
  });

  it("expanded chapters render h3 headings under the h2 book title", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    // Book title is the level-2 heading (collapsed AND expanded).
    expect(
      screen.getByRole("heading", { level: 2, name: "The Synthetic Book" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    for (const title of [
      "Chapter 1. Loomings",
      "Chapter 2. The Carpet-Bag",
      "Chapter 3. The Sermon",
    ]) {
      expect(screen.getByRole("heading", { level: 3, name: title })).toBeInTheDocument();
    }
  });

  it("book tags show read-only — no tag editor on the row, collapsed or expanded (issue #221)", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook({ tags: ["essays"] })}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
        onEdit={() => {}}
      />,
    );
    const chip = screen.getByText("essays");
    expect(chip).toHaveClass("tag-chip-readonly");
    expect(screen.queryByRole("group", { name: /tags/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    expect(screen.queryByRole("group", { name: /tags/i })).toBeNull();
    expect(screen.queryByLabelText("Add or search a tag")).toBeNull();
  });

  it("the details action opens the book's Reading details, naming the book (issue #221)", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(
      <BookRow
        book={makeBook({ readerTitle: "My Synthetic Book" })}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
        onEdit={onEdit}
      />,
    );
    const button = screen.getByRole("button", {
      name: "Edit reading details for My Synthetic Book",
    });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(button);
    expect(onEdit).toHaveBeenCalledWith(button);
  });

  it("chapters render in the book's declared TOC order", async () => {
    const user = userEvent.setup();
    const chapters = [
      makeChapter(`${BOOK_ID}-c02`, "Chapter 3. The Sermon", 2),
      makeChapter(`${BOOK_ID}-c00`, "Chapter 1. Loomings", 0),
      makeChapter(`${BOOK_ID}-c01`, "Chapter 2. The Carpet-Bag", 1),
    ];
    render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotFor(chapters, [])}
        onRemove={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    const list = document.querySelector(".book-chapter-list");
    expect(list).not.toBeNull();
    const headings = Array.from(list!.querySelectorAll("h3")).map((h) => h.textContent);
    expect(headings).toEqual([
      "Chapter 1. Loomings",
      "Chapter 2. The Carpet-Bag",
      "Chapter 3. The Sermon",
    ]);
  });
});

describe("BookRow — the estimated reading time (issue #40)", () => {
  /** Each chapter's grapheme total = 4 minutes at the fixed 1428/min pace. */
  function snapshotWithFourMinuteChapters(chapters: CanonicalArticle[]): LibrarySnapshot {
    return {
      ...snapshotFor(chapters, []),
      totalsByArticleId: new Map(chapters.map((c) => [c.id, 1428 * 4])),
    };
  }

  it("shows ONE total across the chapters on the book row", () => {
    const chapters = sampleChapters();
    render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotWithFourMinuteChapters(chapters)}
        onRemove={() => {}}
      />,
    );
    const estimate = screen.getByText("about 12 min read");
    expect(estimate).toHaveClass("meta", "library-row-estimate");
  });

  it("chapter sub-rows show no estimate of their own", () => {
    const chapters = sampleChapters();
    const { container } = render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotWithFourMinuteChapters(chapters)}
        onRemove={() => {}}
      />,
    );
    const region = container.querySelector(".book-chapters")!;
    expect(region.querySelectorAll(".library-row-estimate")).toHaveLength(0);
    expect(container.querySelectorAll(".library-row-estimate")).toHaveLength(1);
  });

  it("totals only the live chapters (a missing chapter adds nothing)", () => {
    const chapters = sampleChapters().slice(0, 2);
    render(
      <BookRow
        book={makeBook()}
        chapters={chapters}
        snapshot={snapshotWithFourMinuteChapters(chapters)}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByText("about 8 min read")).toBeInTheDocument();
  });
});

describe("BookRow — reader-owned book details (issue #220)", () => {
  it("names the book by its override in the heading, toggle, byline and actions", async () => {
    const user = userEvent.setup();
    render(
      <BookRow
        book={makeBook({ readerTitle: "My Synthetic Book", readerAuthor: "The Editors" })}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
        onReprocess={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("My Synthetic Book");
    expect(
      screen.getByRole("button", { name: "Book · 3 chapters of My Synthetic Book" }),
    ).toBeInTheDocument();
    expect(screen.getByText("The Editors")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Book actions for My Synthetic Book" }));
    expect(screen.getByRole("button", { name: "Reprocess My Synthetic Book" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove My Synthetic Book from library" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The Synthetic Book/)).toBeNull();
    expect(screen.queryByText(/Bob Builder/)).toBeNull();
  });

  it("without overrides shows the ingested title and authors as one readable list", () => {
    render(
      <BookRow
        book={makeBook()}
        chapters={sampleChapters()}
        snapshot={snapshotFor(sampleChapters(), [])}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("The Synthetic Book");
    expect(screen.getByText("Ada Author and Bob Builder")).toBeInTheDocument();
  });
});
