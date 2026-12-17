// tests/unit/library/shelf.test.tsx
// Issue #207 — the shelf (CONTEXT.md "Shelf"): its membership and order
// (splitForShelf, the one place Covers/Rows divides the library list), and
// a tile's contract — cover and title are ONE resume link named by the
// title, the book actions are named for their book, and a book without a
// cover (or whose cover fails to load) shows the typeset cover, never a
// broken image.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const bulkGetAssets = vi.fn();
vi.mock("../../../src/persistence/assetsStore", () => ({
  bulkGetAssets: (...args: unknown[]) => bulkGetAssets(...args),
}));

import { Shelf, ShelfTile } from "../../../src/ingestion/library/Shelf";
import { booksShownAs, splitForShelf } from "../../../src/ingestion/library/booksShownAs";
import type { LibraryListEntry } from "../../../src/ingestion/library/libraryOrder";
import { orderLibraryEntries } from "../../../src/ingestion/library/libraryOrder";
import { filterBooks, filterLibrary } from "../../../src/ingestion/library/libraryFilter";
import { ArticleSchema, BookSchema, LocationRecordSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle, LocationRecord } from "../../../src/content/schema";
import { EMPTY_LIBRARY_SNAPSHOT } from "../../../src/ingestion/library/librarySnapshot";
import type { LibrarySnapshot } from "../../../src/ingestion/library/librarySnapshot";
import { graphemeClusters, normalizeText } from "../../../src/content/normalizeText";
import { latestLocationByArticle } from "../../../src/reader/readingPosition";

const HASH = "sha256:" + "0".repeat(64);

function makeBook(id: string, title: string, overrides: Record<string, unknown> = {}): Book {
  return BookSchema.parse({
    id,
    title,
    authors: ["Mara Quill"],
    language: "en",
    chapterArticleIds: [`${id}-c00`, `${id}-c01`],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: HASH,
    addedAt: "2026-01-01T00:00:00.000Z",
    tags: [],
    ...overrides,
  });
}

function makeChapter(bookId: string, index: number, title: string): CanonicalArticle {
  return ArticleSchema.parse({
    id: `${bookId}-c0${index}`,
    revision: 1,
    lang: "en",
    provenance: { title, retrievedAt: "2026-01-01T00:00:00.000Z", originalHtmlHash: HASH },
    blocks: [
      { kind: "paragraph", content: [{ text: `The whole body of ${title}, read slowly.` }] },
    ],
    ingestionMeta: {
      source: "epub-chapter",
      originalHtmlHash: HASH,
      extractionConfidence: "high",
      bookId,
      chapterIndex: index,
    },
  });
}

function makeArticle(id: string, addedAt: string, tags: string[] = []): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    tags,
    addedAt,
    provenance: {
      sourceUrl: `https://example.com/${id}`,
      title: `Article ${id}`,
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: HASH,
    },
    blocks: [{ kind: "paragraph", content: [{ text: `Body of ${id}.`, marks: [] }] }],
    footnotes: [],
    ingestionMeta: {
      source: "url",
      origin: "url",
      sourceUrl: `https://example.com/${id}`,
      originalHtmlHash: HASH,
      extractionConfidence: "high",
    },
  });
}

function snapshotFor(
  book: Book,
  chapters: CanonicalArticle[],
  locations: LocationRecord[] = [],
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
    books: [book],
    chaptersByBook: new Map([[book.id, chapters]]),
    locations,
    latestLocationByArticleId: latestLocationByArticle(locations),
    totalsByArticleId,
  };
}

const BOOK = makeBook("epub-shelf000001", "The Lighthouse Keeper");
const CHAPTERS = [
  makeChapter(BOOK.id, 0, "Chapter 1. The Lamp Room"),
  makeChapter(BOOK.id, 1, "Chapter 2. Fog Signals"),
];

const titlesOf = (entries: LibraryListEntry[]) =>
  entries.map((e) => (e.kind === "book" ? e.book.title : e.article.id));

describe("splitForShelf — the shelf's membership and order", () => {
  const older = makeBook("epub-shelf000002", "Older Book", { addedAt: "2026-01-02T00:00:00.000Z" });
  const newer = makeBook("epub-shelf000003", "Newer Book", { addedAt: "2026-01-04T00:00:00.000Z" });
  const a1 = makeArticle("a1", "2026-01-01T00:00:00.000Z", ["essay"]);
  const a2 = makeArticle("a2", "2026-01-03T00:00:00.000Z");
  const a3 = makeArticle("a3", "2026-01-05T00:00:00.000Z", ["essay"]);
  const ordered = orderLibraryEntries([a1, a2, a3], [older, newer], "recently-added", {
    latestLocationByArticleId: new Map(),
  });

  it("Covers moves every book onto the shelf in the library's order and keeps articles as rows", () => {
    expect(titlesOf(ordered)).toEqual(["a3", "Newer Book", "a2", "Older Book", "a1"]);
    const { shelfBooks, listEntries } = splitForShelf(ordered, "covers");
    expect(shelfBooks.map((b) => b.title)).toEqual(["Newer Book", "Older Book"]);
    expect(titlesOf(listEntries)).toEqual(["a3", "a2", "a1"]);
  });

  it("Rows keeps today's merged list unchanged with an empty shelf", () => {
    const { shelfBooks, listEntries } = splitForShelf(ordered, "rows");
    expect(shelfBooks).toEqual([]);
    expect(listEntries).toEqual(ordered);
  });

  it("follows the library's own sort (Title) and its filters", () => {
    const byTitle = orderLibraryEntries([a1], [older, newer], "title", {
      latestLocationByArticleId: new Map(),
    });
    expect(splitForShelf(byTitle, "covers").shelfBooks.map((b) => b.title)).toEqual([
      "Newer Book",
      "Older Book",
    ]);
    // A tag filter narrows the shelf exactly as it narrows the rows.
    const tagged = orderLibraryEntries(
      filterLibrary([a1, a2, a3], { query: "", activeTag: "essay" }),
      filterBooks(
        [older, { ...newer, tags: ["essay"] }],
        {
          query: "",
          activeTag: "essay",
        },
        new Map(),
      ),
      "recently-added",
      { latestLocationByArticleId: new Map() },
    );
    const split = splitForShelf(tagged, "covers");
    expect(split.shelfBooks.map((b) => b.title)).toEqual(["Newer Book"]);
    expect(titlesOf(split.listEntries)).toEqual(["a3", "a1"]);
  });

  it("an absent setting means Covers", () => {
    expect(booksShownAs(undefined)).toBe("covers");
    expect(booksShownAs("rows")).toBe("rows");
  });
});

describe("ShelfTile — one resume link, named actions, honest covers", () => {
  beforeEach(() => {
    bulkGetAssets.mockReset();
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:cover-1"),
      revokeObjectURL: vi.fn(),
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("makes cover and title ONE link to the first chapter, named by the title alone", () => {
    render(<ShelfTile book={BOOK} snapshot={snapshotFor(BOOK, CHAPTERS)} onRemove={() => {}} />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("The Lighthouse Keeper");
    expect(links[0]).toHaveAttribute("href", `#/article/${CHAPTERS[0]!.id}`);
    // The cover sits inside the same link as the title heading.
    expect(links[0]!.querySelector(".book-cover-box")).not.toBeNull();
    expect(within(links[0]!).getByRole("heading", { level: 3 })).toHaveTextContent(
      "The Lighthouse Keeper",
    );
    expect(screen.getByText("Mara Quill", { selector: ".shelf-author" })).toBeVisible();
  });

  it("resumes in the last-read chapter and shows the book progress", () => {
    const loc = LocationRecordSchema.parse({
      schemaVersion: 1,
      articleId: CHAPTERS[1]!.id,
      revision: 1,
      graphemeOffset: 5,
      savedAt: "2026-01-02T00:00:00.000Z",
    });
    const snapshot = snapshotFor(BOOK, CHAPTERS, [loc]);
    render(<ShelfTile book={BOOK} snapshot={snapshot} onRemove={() => {}} />);
    expect(screen.getByRole("link")).toHaveAttribute("href", `#/article/${CHAPTERS[1]!.id}`);
    expect(screen.getByText(/^\d+% read$/)).toBeInTheDocument();
  });

  it("names the book actions for their book and discloses Chapters, Reprocess, Remove", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const onReprocess = vi.fn();
    render(
      <ShelfTile
        book={BOOK}
        snapshot={snapshotFor(BOOK, CHAPTERS)}
        onRemove={onRemove}
        onReprocess={onReprocess}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Book actions for The Lighthouse Keeper" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: /Chapters/ })).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeVisible();
    expect(screen.getByRole("link", { name: "Chapters of The Lighthouse Keeper" })).toHaveAttribute(
      "href",
      `#/book/${BOOK.id}`,
    );
    expect(
      screen.getByRole("button", { name: "Reprocess The Lighthouse Keeper" }),
    ).toBeInTheDocument();
    // Escape closes and returns focus to the toggle.
    await user.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    await user.click(
      screen.getByRole("button", { name: "Remove The Lighthouse Keeper from library" }),
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("sets a book without a cover as a typeset cover, hidden from assistive technology", () => {
    const { container } = render(
      <ShelfTile book={BOOK} snapshot={snapshotFor(BOOK, CHAPTERS)} onRemove={() => {}} />,
    );
    const box = container.querySelector(".book-cover-box")!;
    expect(box).toHaveAttribute("data-cover", "typeset");
    expect(box.querySelector("img")).toBeNull();
    const typeset = box.querySelector(".book-cover-typeset")!;
    expect(typeset).toHaveAttribute("aria-hidden", "true");
    expect(typeset).toHaveTextContent("The Lighthouse Keeper");
    expect(bulkGetAssets).not.toHaveBeenCalled();
  });

  it("shows the stored cover, and falls back to the typeset cover when it fails to load", async () => {
    const withCover = { ...BOOK, coverAssetId: "img-0123456789ab" };
    bulkGetAssets.mockResolvedValue({
      ok: true,
      assets: [{ assetId: "img-0123456789ab", data: new Blob(["png"], { type: "image/png" }) }],
    });
    const { container } = render(
      <ShelfTile
        book={withCover}
        snapshot={snapshotFor(withCover, CHAPTERS)}
        onRemove={() => {}}
      />,
    );
    const box = container.querySelector(".book-cover-box")!;
    await waitFor(() => expect(box).toHaveAttribute("data-cover", "image"));
    expect(bulkGetAssets).toHaveBeenCalledWith(BOOK.id, ["img-0123456789ab"]);
    const img = box.querySelector("img")!;
    expect(img).toHaveAttribute("src", "blob:cover-1");
    expect(img).toHaveAttribute("alt", "");
    // The link is still named by the title alone.
    expect(screen.getByRole("link")).toHaveAccessibleName("The Lighthouse Keeper");
    fireEvent.error(img);
    expect(box).toHaveAttribute("data-cover", "typeset");
    expect(box.querySelector("img")).toBeNull();
  });

  it("shows the reader's chosen cover over the book's own, and the book's own when the chosen one is missing", async () => {
    const both = {
      ...BOOK,
      coverAssetId: "img-0123456789ab",
      readerCoverAssetId: "img-ba9876543210",
    };
    const own = new Blob(["own"], { type: "image/png" });
    const mine = new Blob(["mine"], { type: "image/webp" });
    bulkGetAssets.mockResolvedValue({
      ok: true,
      assets: [
        { assetId: "img-0123456789ab", data: own },
        { assetId: "img-ba9876543210", data: mine },
      ],
    });
    const lastObjectUrlBlob = () => vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0];
    const first = render(
      <ShelfTile book={both} snapshot={snapshotFor(both, CHAPTERS)} onRemove={() => {}} />,
    );
    const box = first.container.querySelector(".book-cover-box")!;
    await waitFor(() => expect(box).toHaveAttribute("data-cover", "image"));
    expect(bulkGetAssets).toHaveBeenCalledWith(BOOK.id, ["img-ba9876543210", "img-0123456789ab"]);
    expect(lastObjectUrlBlob()).toBe(mine);
    first.unmount();

    bulkGetAssets.mockResolvedValue({
      ok: true,
      assets: [{ assetId: "img-0123456789ab", data: own }],
    });
    const second = render(
      <ShelfTile book={both} snapshot={snapshotFor(both, CHAPTERS)} onRemove={() => {}} />,
    );
    const box2 = second.container.querySelector(".book-cover-box")!;
    await waitFor(() => expect(box2).toHaveAttribute("data-cover", "image"));
    expect(lastObjectUrlBlob()).toBe(own);
  });

  it("falls back to the typeset cover when the stored cover is missing", async () => {
    const withCover = { ...BOOK, coverAssetId: "img-0123456789ab" };
    bulkGetAssets.mockResolvedValue({ ok: true, assets: [] });
    const { container } = render(
      <ShelfTile
        book={withCover}
        snapshot={snapshotFor(withCover, CHAPTERS)}
        onRemove={() => {}}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector(".book-cover-box")).toHaveAttribute("data-cover", "typeset"),
    );
  });
});

describe("ShelfTile — reader-owned book details (issue #220)", () => {
  const RENAMED = makeBook("epub-shelf000002", "The Lighthouse Keeper", {
    authors: ["Mara Quill", "Ian Ross"],
    readerTitle: "Keeper of the Light",
    readerAuthor: "M. Quill",
  });
  const RENAMED_CHAPTERS = [makeChapter(RENAMED.id, 0, "Chapter 1. The Lamp Room")];

  it("names the book by its override on the title, author, typeset cover and actions", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ShelfTile
        book={RENAMED}
        snapshot={snapshotFor(RENAMED, RENAMED_CHAPTERS)}
        onRemove={() => {}}
        onReprocess={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Keeper of the Light");
    expect(screen.getByRole("link")).toHaveAccessibleName("Keeper of the Light");
    expect(screen.getByText("M. Quill", { selector: ".shelf-author" })).toBeVisible();
    const typeset = container.querySelector(".book-cover-typeset")!;
    expect(typeset).toHaveTextContent("Keeper of the Light");
    expect(typeset).toHaveTextContent("M. Quill");
    expect(container).not.toHaveTextContent("The Lighthouse Keeper");
    expect(container).not.toHaveTextContent("Ian Ross");
    await user.click(screen.getByRole("button", { name: "Book actions for Keeper of the Light" }));
    expect(
      screen.getByRole("button", { name: "Reprocess Keeper of the Light" }),
    ).toBeInTheDocument();
    // The ingested record is untouched.
    expect(RENAMED.title).toBe("The Lighthouse Keeper");
    expect(RENAMED.authors).toEqual(["Mara Quill", "Ian Ross"]);
  });

  it("without overrides shows the ingested authors as one readable list", () => {
    const plain = makeBook("epub-shelf000003", "Two Hands", { authors: ["Ada", "Bob"] });
    const { container } = render(
      <ShelfTile
        book={plain}
        snapshot={snapshotFor(plain, [makeChapter(plain.id, 0, "One")])}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByText("Ada and Bob", { selector: ".shelf-author" })).toBeVisible();
    expect(container.querySelector(".book-cover-typeset")).toHaveTextContent("Ada and Bob");
  });

  it("library search matches the override name and author, not the ingested ones", () => {
    const search = (query: string) =>
      filterBooks([RENAMED], { query, activeTag: null }, new Map()).map((b) => b.id);
    expect(search("keeper of the light")).toEqual([RENAMED.id]);
    expect(search("m. quill")).toEqual([RENAMED.id]);
    expect(search("lighthouse")).toEqual([]);
    expect(search("ian ross")).toEqual([]);
  });
});

describe("Shelf", () => {
  it("is a labelled section with one list item per book, and absent when there are no books", () => {
    const second = makeBook("epub-shelf000009", "Second Book");
    const snapshot = {
      ...snapshotFor(BOOK, CHAPTERS),
      chaptersByBook: new Map([
        [BOOK.id, CHAPTERS],
        [second.id, [makeChapter(second.id, 0, "Only")]],
      ]),
    };
    const { rerender, container } = render(
      <Shelf
        books={[BOOK, second]}
        snapshot={snapshot}
        onReprocess={() => {}}
        onRemove={() => {}}
      />,
    );
    const region = screen.getByRole("region", { name: "Books" });
    expect(
      within(region)
        .getAllByRole("listitem")
        .filter((li) => li.matches(".shelf-tile")),
    ).toHaveLength(2);
    expect(
      within(region)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`#/article/${CHAPTERS[0]!.id}`, `#/article/${second.id}-c00`]);
    expect(
      within(region)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["The Lighthouse Keeper", "Second Book"]);
    rerender(<Shelf books={[]} snapshot={snapshot} onReprocess={() => {}} onRemove={() => {}} />);
    expect(container.querySelector(".shelf")).toBeNull();
  });
});
