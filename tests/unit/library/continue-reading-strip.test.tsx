// tests/unit/library/continue-reading-strip.test.tsx
// Issue #242 (CONTEXT.md "Continue reading") — the card anatomy: every entry
// gets a card (no cap); each card is ONE stretched link named by the full
// title, with the effective author, the Source (or "Chapter N of M" for a
// book), the % read over its hairline, and when it was last read in calm
// relative words; a book card carries its cover (the reader's own first).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const bulkGetAssets = vi.fn();
vi.mock("../../../src/persistence/assetsStore", () => ({
  bulkGetAssets: (...args: unknown[]) => bulkGetAssets(...args),
}));

import { ContinueReadingStrip } from "../../../src/ingestion/library/ContinueReadingStrip";
import type { ResumeTargetEntry } from "../../../src/ingestion/library/resumeTarget";
import { formatLastRead } from "../../../src/ingestion/library/formatDate";
import { ArticleSchema, BookSchema } from "../../../src/content/schema";
import type { Book, CanonicalArticle } from "../../../src/content/schema";

const HASH = "sha256:" + "0".repeat(64);
const NOW = new Date(2026, 11, 18, 15, 0, 0);

function makeArticle(
  id: string,
  title: string,
  over: { author?: string; sourceUrl?: string; source?: string; readerAuthor?: string } = {},
): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: {
      title,
      author: over.author,
      sourceUrl: over.sourceUrl,
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: HASH,
    },
    readerAuthor: over.readerAuthor,
    blocks: [{ kind: "paragraph", content: [{ text: `Body of ${title}.`, marks: [] }] }],
    ...(over.source
      ? {
          ingestionMeta: {
            source: over.source,
            originalHtmlHash: HASH,
            extractionConfidence: "high",
          },
        }
      : {}),
  });
}

function makeBook(id: string, over: Record<string, unknown> = {}): Book {
  return BookSchema.parse({
    id,
    title: "The Synthetic Book",
    authors: ["Ada Author", "Bo Writer"],
    language: "en",
    chapterArticleIds: [`${id}-c0`, `${id}-c1`, `${id}-c2`, `${id}-c3`],
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: HASH,
    addedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });
}

function articleEntry(
  article: CanonicalArticle,
  progress: number,
  lastOpenedAt: string,
): ResumeTargetEntry {
  return { kind: "article", articleId: article.id, article, progress, lastOpenedAt };
}

function bookEntry(book: Book, lastOpenedAt: string): ResumeTargetEntry {
  return {
    kind: "book",
    articleId: `${book.id}-c1`,
    book,
    resumeChapterId: `${book.id}-c1`,
    ordinal: 2,
    total: 4,
    progress: 0.4,
    lastOpenedAt,
  };
}

const writes = {
  onMarkFinished: vi.fn(async (_entry: ResumeTargetEntry) => {}),
  onMarkUnread: vi.fn(async (_entry: ResumeTargetEntry) => {}),
};

beforeEach(() => {
  writes.onMarkFinished.mockReset().mockResolvedValue(undefined);
  writes.onMarkUnread.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  bulkGetAssets.mockReset();
  bulkGetAssets.mockResolvedValue({ ok: true, assets: [] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ContinueReadingStrip (issue #242)", () => {
  it("renders a card for every entry — no cap", () => {
    const entries = Array.from({ length: 7 }, (_, i) =>
      articleEntry(makeArticle(`a${i}`, `Reading ${i}`), 0.2, "2026-12-18T09:00:00.000Z"),
    );
    render(<ContinueReadingStrip {...writes} entries={entries} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getAllByRole("link")).toHaveLength(7);
  });

  it("an article card: the full title as its one link, author, site source, % read, last read", () => {
    const longTitle =
      "A very long title that keeps going well past what three lines of a narrow card could ever hold in one go";
    const article = makeArticle("a1", longTitle, {
      author: "Canonical Author",
      readerAuthor: "Reader Author",
      sourceUrl: "https://www.example.org/essays/1",
    });
    render(
      <ContinueReadingStrip
        {...writes}
        entries={[articleEntry(article, 0.995, new Date(2026, 11, 17, 21).toISOString())]}
      />,
    );
    const card = screen.getByRole("listitem");
    const links = within(card).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName(longTitle);
    expect(links[0]).toHaveAttribute("href", "#/article/a1");
    expect(card).toHaveTextContent("Reader Author");
    expect(card).not.toHaveTextContent("Canonical Author");
    expect(card).toHaveTextContent("example.org");
    expect(card).not.toHaveTextContent("www.");
    // percentRead keeps its 97 cap.
    expect(card).toHaveTextContent("97% read");
    expect(within(card).getByText("Yesterday")).toHaveAttribute("dateTime");
    expect(card.querySelector(".progress-hairline")).not.toBeNull();
  });

  it("a file article names its kind of file; no author line when there is none", () => {
    const article = makeArticle("a2", "Scanned Notes", { source: "pdf" });
    render(
      <ContinueReadingStrip
        {...writes}
        entries={[articleEntry(article, 0.3, "2026-12-18T08:00:00.000Z")]}
      />,
    );
    const card = screen.getByRole("listitem");
    expect(card).toHaveTextContent("PDF file");
    expect(card.querySelector(".continue-reading-author")).toBeNull();
    expect(card).toHaveTextContent("Today");
  });

  it("a book card: title link to the resume chapter, joined authors, Chapter N of M, and a cover", async () => {
    const book = makeBook("bk1", { readerCoverAssetId: "img-readercover1" });
    bulkGetAssets.mockResolvedValue({
      ok: true,
      assets: [{ assetId: "img-readercover1", data: new Blob(["x"], { type: "image/png" }) }],
    });
    const createObjectURL = vi.fn(() => "blob:img-readercover1");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    render(
      <ContinueReadingStrip {...writes} entries={[bookEntry(book, "2026-12-10T08:00:00.000Z")]} />,
    );
    const card = screen.getByRole("listitem");
    const link = within(card).getByRole("link");
    expect(link).toHaveAccessibleName("The Synthetic Book");
    expect(link).toHaveAttribute("href", "#/article/bk1-c1");
    expect(card).toHaveTextContent("Ada Author and Bo Writer");
    expect(card).toHaveTextContent("Chapter 2 of 4");
    expect(card).toHaveTextContent("40% read");
    expect(card).toHaveTextContent(formatLastRead("2026-12-10T08:00:00.000Z", NOW));
    expect(bulkGetAssets).toHaveBeenCalledWith("bk1", ["img-readercover1"]);
    await waitFor(() =>
      expect(card.querySelector(".continue-reading-cover img")).toHaveAttribute(
        "src",
        "blob:img-readercover1",
      ),
    );
    // Decorative beside the title: the cover adds no name and no stop.
    expect(card.querySelector(".continue-reading-cover img")).toHaveAttribute("alt", "");
  });
});

describe("ContinueReadingStrip ⋯ menu (issue #259)", () => {
  const entry = () =>
    articleEntry(makeArticle("a1", "Card Reading"), 0.3, "2026-12-18T08:00:00.000Z");
  const openMenu = () =>
    fireEvent.click(screen.getByRole("button", { name: "More actions for Card Reading" }));

  it("each card has one ⋯ stop besides its link, offering Mark finished and Mark unread", () => {
    render(<ContinueReadingStrip {...writes} entries={[entry()]} />);
    const card = screen.getByRole("listitem");
    expect(within(card).getAllByRole("button")).toHaveLength(1);
    openMenu();
    expect(screen.getByRole("button", { name: "Mark finished Card Reading" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark unread Card Reading" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("Mark finished writes at once and closes the menu", async () => {
    render(<ContinueReadingStrip {...writes} entries={[entry()]} />);
    openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark finished Card Reading" }));
    });
    expect(writes.onMarkFinished).toHaveBeenCalledTimes(1);
    expect(writes.onMarkFinished.mock.calls[0]![0]).toMatchObject({ articleId: "a1" });
    expect(screen.queryByRole("button", { name: "Mark finished Card Reading" })).toBeNull();
  });

  it("Mark unread is confirmed in place: nothing is written until the confirm", async () => {
    render(<ContinueReadingStrip {...writes} entries={[entry()]} />);
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: "Mark unread Card Reading" }));
    const question = screen.getByRole("group", { name: /Mark unread\? Your place goes back/ });
    expect(question).toHaveTextContent("Highlights and notes stay.");
    const confirm = within(question).getByRole("button", { name: "Mark unread Card Reading" });
    expect(confirm).toHaveFocus();
    expect(writes.onMarkUnread).not.toHaveBeenCalled();

    // Keep my place backs out, focus returning to the item.
    fireEvent.click(within(question).getByRole("button", { name: "Keep my place" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByRole("button", { name: "Mark unread Card Reading" })).toHaveFocus();
    expect(writes.onMarkUnread).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Mark unread Card Reading" }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("group")).getByRole("button", { name: "Mark unread Card Reading" }),
      );
    });
    expect(writes.onMarkUnread).toHaveBeenCalledTimes(1);
  });

  it("a failed write keeps the menu open with the calm error line", async () => {
    writes.onMarkFinished.mockRejectedValue(new Error("quota"));
    render(<ContinueReadingStrip {...writes} entries={[entry()]} />);
    openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark finished Card Reading" }));
    });
    expect(screen.getByText("Couldn't save reading status. Try again.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark finished Card Reading" })).toBeEnabled();
  });

  it("a book card's question names every chapter", () => {
    render(
      <ContinueReadingStrip
        {...writes}
        entries={[bookEntry(makeBook("bk1"), "2026-12-10T08:00:00.000Z")]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions for The Synthetic Book" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark unread The Synthetic Book" }));
    expect(screen.getByRole("group")).toHaveTextContent(
      "Mark unread? Every chapter goes back to its opening.",
    );
  });
});

describe("formatLastRead (issue #242)", () => {
  it("reads calm relative days, then a short date", () => {
    expect(formatLastRead(new Date(2026, 11, 18, 0, 5).toISOString(), NOW)).toBe("Today");
    expect(formatLastRead(new Date(2026, 11, 17, 23, 55).toISOString(), NOW)).toBe("Yesterday");
    expect(formatLastRead(new Date(2026, 11, 15, 12).toISOString(), NOW)).toBe("3 days ago");
    expect(formatLastRead(new Date(2026, 11, 12, 12).toISOString(), NOW)).toBe("6 days ago");
    const weekOld = new Date(2026, 11, 11, 12).toISOString();
    expect(formatLastRead(weekOld, NOW)).not.toMatch(/ago|Today|Yesterday/);
    // A clock ahead of this one reads as today, never a future date.
    expect(formatLastRead(new Date(2026, 11, 19, 9).toISOString(), NOW)).toBe("Today");
  });
});
