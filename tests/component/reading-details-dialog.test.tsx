// tests/component/reading-details-dialog.test.tsx
// Reading details (CONTEXT.md) — the one editor for an article's tags and
// display details. Tags are a draft until Save: Save writes them with the
// display fields in ONE put; Cancel writes nothing. A chapter edits only
// its tags. The source tools show only where the library asks for them.
// Issue #221 — a book edits its tags, title, author and date through the
// same dialog, in ONE books-table put.

import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  });
  vi.clearAllMocks();
});

vi.mock("../../src/persistence/db", () => ({
  db: {
    articles: { put: vi.fn().mockResolvedValue("ok"), get: vi.fn().mockResolvedValue({}) },
    books: { put: vi.fn().mockResolvedValue("ok"), get: vi.fn().mockResolvedValue(undefined) },
    assets: { put: vi.fn().mockResolvedValue("ok"), delete: vi.fn().mockResolvedValue(undefined) },
    transaction: vi.fn(async (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)()),
  },
}));
// The cover picker's file decode and canvas drawing are browser work: stub
// them here (the real crop is proven in a real browser, e2e).
vi.mock("../../src/ingestion/library/coverCrop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/ingestion/library/coverCrop")>()),
  openCoverPicture: vi.fn(),
  renderCoverCrop: vi.fn(),
}));
vi.mock("../../src/ingestion/library/tagsStore", () => ({
  setArticleTags: vi.fn(),
  loadTagStats: vi.fn().mockResolvedValue([]),
  routeToStoredCasing: vi.fn(async (tags: string[]) => tags),
}));
vi.mock("../../src/ingestion/library/PdfRepairPanel", () => ({
  PdfRepairPanel: () => <p>pdf repair tools</p>,
}));
vi.mock("../../src/ingestion/library/ReprocessPanel", () => ({
  ReprocessPanel: () => <p>reprocess tools</p>,
}));

import { ReadingDetailsDialog } from "../../src/ingestion/library/ReadingDetailsDialog";
import { db } from "../../src/persistence/db";
import { setArticleTags } from "../../src/ingestion/library/tagsStore";
import {
  openCoverPicture,
  renderCoverCrop,
  type CoverPicture,
} from "../../src/ingestion/library/coverCrop";
import type { CanonicalArticle } from "../../src/content/types";
import type { Book } from "../../src/content/schema";

const putMock = vi.mocked(db.articles.put);
const bookPutMock = vi.mocked(db.books.put);
const bookGetMock = vi.mocked(db.books.get);

function article(extra: Partial<CanonicalArticle> = {}): CanonicalArticle {
  return {
    id: "a1",
    revision: 1,
    lang: "en",
    provenance: {
      sourceUrl: "https://example.com/a1",
      title: "Canonical Title",
      author: "Canonical Author",
      retrievedAt: "2026-07-28T00:00:00Z",
      originalHtmlHash: "hash-a1",
    },
    blocks: [{ kind: "paragraph", content: [{ text: "Body.", marks: [] }] }],
    footnotes: [],
    tags: ["existing"],
    ingestionMeta: {
      source: "url",
      sourceUrl: "https://example.com/a1",
      fetchedAt: "2026-07-28T00:00:00Z",
      originalHtmlHash: "hash-a1",
      extractionConfidence: "high",
    },
    ...extra,
  } as CanonicalArticle;
}

async function addTag(user: ReturnType<typeof userEvent.setup>, tag: string) {
  const input = screen.getByLabelText("Add or search a tag");
  await user.click(input);
  await user.type(input, tag);
  await user.keyboard("{Enter}");
}

describe("ReadingDetailsDialog", () => {
  it("is titled Reading details and shows the article's tags", () => {
    render(<ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Reading details" })).toBeInTheDocument();
    expect(screen.getByText("existing")).toBeInTheDocument();
  });

  it("a tags-only edit saves on an article with no title override, in one put", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<ReadingDetailsDialog open article={article()} onSaved={onSaved} onCancel={vi.fn()} />);
    await addTag(user, "essays");
    // The draft never reaches the store on its own.
    expect(setArticleTags).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(putMock).toHaveBeenCalledTimes(1);
    const row = putMock.mock.calls[0]![0] as CanonicalArticle;
    expect(row.tags).toEqual(["existing", "essays"]);
    expect(row.readerTitle).toBeUndefined();
    expect(onSaved.mock.calls[0]![0]).toEqual(row);
  });

  it("Cancel discards tag changes — nothing is written", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={onCancel} />);
    await addTag(user, "essays");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(putMock).not.toHaveBeenCalled();
    expect(setArticleTags).not.toHaveBeenCalled();
  });

  it("tags and display fields save together", async () => {
    const user = userEvent.setup();
    render(<ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await addTag(user, "essays");
    await user.type(screen.getByLabelText("Title"), "My Title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const row = putMock.mock.calls[0]![0] as CanonicalArticle;
    expect(row.tags).toEqual(["existing", "essays"]);
    expect(row.readerTitle).toBe("My Title");
  });

  it("clearing an existing title override still needs Reset title", async () => {
    const user = userEvent.setup();
    render(
      <ReadingDetailsDialog
        open
        article={article({ readerTitle: "Old Override" })}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.clear(screen.getByLabelText("Title"));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Reset title" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("Reset shows only on a changed value, and hands focus to its field", async () => {
    const user = userEvent.setup();
    render(<ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={vi.fn()} />);
    const resets = () =>
      screen.queryAllByRole("button", { name: /^Reset/ }).map((button) => button.textContent);
    expect(resets()).toEqual([]);
    const author = screen.getByLabelText("Author");
    await user.type(author, "Someone");
    expect(resets()).toEqual(["Reset author"]);
    await user.click(screen.getByRole("button", { name: "Reset author" }));
    expect(resets()).toEqual([]);
    expect(author).toHaveFocus();
  });

  it("the source tools fold under Source and repair; a reading without any has no fold", () => {
    const props = { open: true, sourceTools: true, onSaved: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<ReadingDetailsDialog {...props} article={article()} />);
    const fold = screen.getByText("Source and repair").closest("details")!;
    expect(fold.open).toBe(false);
    expect(fold).toContainElement(screen.getByText("reprocess tools"));
    rerender(<ReadingDetailsDialog {...props} article={article({ ingestionMeta: undefined })} />);
    expect(screen.queryByText("Source and repair")).toBeNull();
  });

  it("a book chapter edits only its tags: display fields are read-only and carried through", async () => {
    const user = userEvent.setup();
    const chapter = article({
      readerTitle: "Kept Override",
      ingestionMeta: {
        source: "epub-chapter",
        fetchedAt: "2026-07-28T00:00:00Z",
        originalHtmlHash: "hash-a1",
        extractionConfidence: "high",
        bookId: "book-1",
      },
    } as Partial<CanonicalArticle>);
    render(<ReadingDetailsDialog open article={chapter} onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/belong to the book/)).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
    await addTag(user, "essays");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const row = putMock.mock.calls[0]![0] as CanonicalArticle;
    expect(row.tags).toEqual(["existing", "essays"]);
    expect(row.readerTitle).toBe("Kept Override");
  });

  it("source tools show only when asked (the library row), never by default (the reader)", () => {
    const { rerender } = render(
      <ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.queryByText("reprocess tools")).toBeNull();
    rerender(
      <ReadingDetailsDialog
        open
        article={article()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        sourceTools
      />,
    );
    expect(screen.getByText("reprocess tools")).toBeInTheDocument();
  });
});

describe("ReadingDetailsDialog — built-in articles", () => {
  it("a built-in article (no stored row) says so and offers only Close — nothing can be written", async () => {
    vi.mocked(db.articles.get).mockResolvedValueOnce(undefined);
    const onCancel = vi.fn();
    render(<ReadingDetailsDialog open article={article()} onSaved={vi.fn()} onCancel={onCancel} />);
    expect(await screen.findByText(/comes with Keepbook/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByLabelText("Add or search a tag")).toBeNull();
    screen.getByRole("button", { name: "Close" }).click();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

function book(extra: Partial<Book> = {}): Book {
  return {
    id: "book-1",
    title: "Ingested Book",
    authors: ["Ada Lovelace", "Charles Babbage"],
    language: "en",
    chapterArticleIds: ["a1"],
    publishedDate: "1999",
    skippedChapterCount: 0,
    source: "epub-upload",
    originalFileHash: "sha256:" + "b".repeat(64),
    tags: ["shelved"],
    addedAt: "2026-08-18T00:00:00.000Z",
    ...extra,
  };
}

function chapterOf(bookId: string): CanonicalArticle {
  return article({
    ingestionMeta: {
      source: "epub-chapter",
      fetchedAt: "2026-07-28T00:00:00Z",
      originalHtmlHash: "hash-a1",
      extractionConfidence: "high",
      bookId,
    },
  } as Partial<CanonicalArticle>);
}

describe("ReadingDetailsDialog — books (issue #221)", () => {
  it("edits the book's tags, title, author and date — no source link — and starts the author filled", () => {
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Reading details" })).toBeInTheDocument();
    expect(screen.getByText("shelved")).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("");
    expect(screen.getByLabelText("Title")).toHaveAttribute("placeholder", "Ingested Book");
    expect(screen.getByLabelText("Author")).toHaveValue("Ada Lovelace and Charles Babbage");
    expect(screen.getByLabelText("Published date")).toHaveValue("");
    expect(screen.getByLabelText("Published date")).toHaveAccessibleDescription(
      "Publication metadata: 1999",
    );
    expect(screen.queryByLabelText("Source URL")).toBeNull();
    // The dialog grammar: initial focus on the non-destructive Cancel.
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("saving unchanged stores no override — one books-table put, the ingested record untouched", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onSaved).toHaveBeenCalledWith(undefined);
    expect(putMock).not.toHaveBeenCalled();
    expect(bookPutMock).toHaveBeenCalledTimes(1);
    const row = bookPutMock.mock.calls[0]![0] as Book;
    expect(row).toEqual(book());
    expect("readerAuthor" in row).toBe(false);
    expect("readerTitle" in row).toBe(false);
    expect("readerPublishedAt" in row).toBe(false);
  });

  it("tags, title, author and date save together as overrides over the ingested values", async () => {
    const user = userEvent.setup();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await addTag(user, "essays");
    await user.type(screen.getByLabelText("Title"), "My Book");
    await user.clear(screen.getByLabelText("Author"));
    await user.type(screen.getByLabelText("Author"), "A. Lovelace");
    await user.type(screen.getByLabelText("Published date"), "2001-05-03");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bookPutMock).toHaveBeenCalledTimes(1));
    const row = bookPutMock.mock.calls[0]![0] as Book;
    expect(row.tags).toEqual(["shelved", "essays"]);
    expect(row.readerTitle).toBe("My Book");
    expect(row.readerAuthor).toBe("A. Lovelace");
    expect(row.readerPublishedAt).toBe("2001-05-03T12:00:00.000Z");
    expect(row.title).toBe("Ingested Book");
    expect(row.authors).toEqual(["Ada Lovelace", "Charles Babbage"]);
    expect(row.publishedDate).toBe("1999");
  });

  it("a blank title disables Save with the calm explanation; Reset title brings back the ingested one", async () => {
    const user = userEvent.setup();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book({ readerTitle: "Old Override" })}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Title")).toHaveValue("Old Override");
    await user.clear(screen.getByLabelText("Title"));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByText("Type a title, or choose Reset to keep the original.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reset title" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bookPutMock).toHaveBeenCalledTimes(1));
    expect("readerTitle" in (bookPutMock.mock.calls[0]![0] as Book)).toBe(false);
  });

  it("each field resets to the ingested value, removing its override", async () => {
    const user = userEvent.setup();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book({
          readerAuthor: "Someone Else",
          readerPublishedAt: "2010-01-02T12:00:00.000Z",
        })}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Author")).toHaveValue("Someone Else");
    expect(screen.getByLabelText("Published date")).toHaveValue("2010-01-02");
    await user.click(screen.getByRole("button", { name: "Reset author" }));
    expect(screen.getByLabelText("Author")).toHaveValue("Ada Lovelace and Charles Babbage");
    await user.click(screen.getByRole("button", { name: "Reset date" }));
    expect(screen.getByLabelText("Published date")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bookPutMock).toHaveBeenCalledTimes(1));
    const row = bookPutMock.mock.calls[0]![0] as Book;
    expect("readerAuthor" in row).toBe(false);
    expect("readerPublishedAt" in row).toBe(false);
  });

  it("Esc cancels without writing", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={onCancel}
      />,
    );
    await user.type(screen.getByLabelText("Title"), "Draft");
    const dialog = document.querySelector("dialog")!;
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(bookPutMock).not.toHaveBeenCalled();
  });
});

describe("ReadingDetailsDialog — a chapter and its book (issue #221)", () => {
  it("shows the book's EFFECTIVE values read-only, and opens the book's Reading details in place", async () => {
    const user = userEvent.setup();
    bookGetMock.mockResolvedValue(
      book({ readerTitle: "Reader's Book", readerAuthor: "Reader's Author" }),
    );
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={chapterOf("book-1")}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue("Reader's Book"));
    expect(screen.getByLabelText("Title")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Author")).toHaveValue("Reader's Author");

    await user.click(screen.getByRole("button", { name: "Open the book's Reading details" }));
    // Now the book's own form: editable, its override in the field, no
    // source link, focus on the initial control.
    expect(screen.getByText(/This is a book/)).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).not.toHaveAttribute("readonly");
    expect(screen.getByLabelText("Title")).toHaveValue("Reader's Book");
    expect(screen.queryByLabelText("Source URL")).toBeNull();
    expect(screen.getByText("shelved")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());

    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "Renamed");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(putMock).not.toHaveBeenCalled();
    expect(bookPutMock).toHaveBeenCalledTimes(1);
    expect((bookPutMock.mock.calls[0]![0] as Book).readerTitle).toBe("Renamed");
  });

  it("a chapter whose book can't be read keeps its own read-only fields and offers no switch", async () => {
    bookGetMock.mockResolvedValue(undefined);
    render(
      <ReadingDetailsDialog
        open
        article={chapterOf("book-1")}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(bookGetMock).toHaveBeenCalledWith("book-1"));
    expect(screen.queryByRole("button", { name: "Open the book's Reading details" })).toBeNull();
  });
});

describe("ReadingDetailsDialog — a book's cover", () => {
  const picture = (): CoverPicture => ({
    source: document.createElement("img"),
    width: 1200,
    height: 600,
    close: vi.fn(),
  });
  const drawn = {
    assetId: "img-0c0ffee0c0de",
    contentType: "image/webp" as const,
    byteLength: 3,
    bytes: new Uint8Array([1, 2, 3]),
  };
  const assetPut = () => vi.mocked(db.assets.put);
  const assetDelete = () => vi.mocked(db.assets.delete);

  beforeEach(() => {
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
  });

  async function choosePicture(user: ReturnType<typeof userEvent.setup>) {
    const file = new File([new Uint8Array([1])], "cover.png", { type: "image/png" });
    await user.upload(screen.getByLabelText("Choose a picture"), file);
    await screen.findByLabelText("Zoom");
  }

  it("a chosen, cropped picture saves as the reader's cover with the book row, in one transaction", async () => {
    vi.mocked(openCoverPicture).mockResolvedValue({ ok: true, picture: picture() });
    vi.mocked(renderCoverCrop).mockResolvedValue(drawn);
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book({ coverAssetId: "img-000000000001" })}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await choosePicture(user);
    // A wide picture: room to move left and right, none up and down.
    expect(screen.getByLabelText("Left to right")).toBeEnabled();
    expect(screen.getByLabelText("Top to bottom")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(assetPut()).toHaveBeenCalledWith(
      expect.objectContaining({
        articleId: "book-1",
        assetId: drawn.assetId,
        contentType: "image/webp",
      }),
    );
    const row = bookPutMock.mock.calls[0]![0] as Book;
    expect(row.readerCoverAssetId).toBe(drawn.assetId);
    // The book's own cover is never replaced or deleted.
    expect(row.coverAssetId).toBe("img-000000000001");
    expect(assetDelete()).not.toHaveBeenCalled();
  });

  it("replacing a reader cover deletes the earlier picture with the same save", async () => {
    vi.mocked(openCoverPicture).mockResolvedValue({ ok: true, picture: picture() });
    vi.mocked(renderCoverCrop).mockResolvedValue(drawn);
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book({ readerCoverAssetId: "img-0000000000aa" })}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await choosePicture(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(assetDelete()).toHaveBeenCalledWith(["book-1", "img-0000000000aa"]);
    expect((bookPutMock.mock.calls[0]![0] as Book).readerCoverAssetId).toBe(drawn.assetId);
  });

  it("Use the book's own cover drops the reader's cover and its picture", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book({ coverAssetId: "img-000000000001", readerCoverAssetId: "img-0000000000aa" })}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Use the book's own cover" }));
    expect(screen.getByText("The book's own cover shows after you save.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const row = bookPutMock.mock.calls[0]![0] as Book;
    expect("readerCoverAssetId" in row).toBe(false);
    expect(row.coverAssetId).toBe("img-000000000001");
    expect(assetDelete()).toHaveBeenCalledWith(["book-1", "img-0000000000aa"]);
  });

  it("Cancel writes nothing and lets the picture go", async () => {
    const chosen = picture();
    vi.mocked(openCoverPicture).mockResolvedValue({ ok: true, picture: chosen });
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={onCancel}
      />,
    );
    await choosePicture(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(
      <ReadingDetailsDialog
        open={false}
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(chosen.close).toHaveBeenCalled());
    expect(bookPutMock).not.toHaveBeenCalled();
    expect(assetPut()).not.toHaveBeenCalled();
  });

  it("a file that isn't a picture is refused calmly, and nothing changes", async () => {
    vi.mocked(openCoverPicture).mockResolvedValue({ ok: false, reason: "not-a-picture" });
    const user = userEvent.setup();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.upload(
      screen.getByLabelText("Choose a picture"),
      new File(["x"], "notes.png", { type: "image/png" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Keepbook couldn't read that file as a picture.",
    );
    expect(screen.queryByLabelText("Zoom")).toBeNull();
  });

  it("a picture the browser can't draw keeps the dialog open with a calm line, writing nothing", async () => {
    vi.mocked(openCoverPicture).mockResolvedValue({ ok: true, picture: picture() });
    vi.mocked(renderCoverCrop).mockResolvedValue(null);
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <ReadingDetailsDialog
        open
        article={null}
        book={book()}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await choosePicture(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Couldn't make a cover from that picture/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(bookPutMock).not.toHaveBeenCalled();
  });
});
