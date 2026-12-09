// tests/component/reading-details-dialog.test.tsx
// Reading details (CONTEXT.md) — the one editor for an article's tags and
// display details. Tags are a draft until Save: Save writes them with the
// display fields in ONE put; Cancel writes nothing. A chapter edits only
// its tags. The source tools show only where the library asks for them.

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
  db: { articles: { put: vi.fn().mockResolvedValue("ok"), get: vi.fn().mockResolvedValue({}) } },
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
import type { CanonicalArticle } from "../../src/content/types";

const putMock = vi.mocked(db.articles.put);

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
    expect(screen.getByRole("button", { name: "Reset title" })).toBeDisabled();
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
