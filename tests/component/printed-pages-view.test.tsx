// Issue #234 (ADR 0027) — the Printed pages view at the component level.
// jsdom has no canvas or layout: pdf.js sits behind a mocked printedPdf
// boundary, and the Chromium e2e owns drawing. Here: the missing-file state,
// page turning and place keeping, the text layer as plain text, highlights
// drawn only where exact, and the selection refusal.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";

vi.mock("../../src/persistence/keptFilesStore", () => ({ getKeptFile: vi.fn() }));
vi.mock("../../src/persistence/printedPagesStore", () => ({ turnOnPrintedPages: vi.fn() }));
vi.mock("../../src/reader/printedPages/printedPdf", () => ({ openPrintedPdf: vi.fn() }));
const overlay = vi.hoisted(() => ({
  current: { highlights: [] as unknown[], createHighlightAt: (() => {}) as unknown },
}));
vi.mock("../../src/reader/annotations/HighlightOverlay", () => ({
  useHighlightOverlay: () => overlay.current,
}));

import {
  PRINTED_PAGES_NO_FILE,
  PRINTED_PAGES_NOT_SHOWN,
  PRINTED_PAGES_PAGE_NOT_DRAWN,
  PRINTED_PAGES_REFUSAL,
  PRINTED_PAGES_SOFT,
  PRINTED_PAGES_SR_NOTE,
  PrintedPagesView,
  type PrintedPagesHandle,
} from "../../src/reader/printedPages/PrintedPagesView";
import { getKeptFile } from "../../src/persistence/keptFilesStore";
import { turnOnPrintedPages } from "../../src/persistence/printedPagesStore";
import { openPrintedPdf, type PrintedPdf } from "../../src/reader/printedPages/printedPdf";
import { articleGraphemeIndex } from "../../src/content/normalizeText";
import { BOOK, pdfArticle } from "../unit/ingestion/pdfBookFixture";

const pages = BOOK.map((b) => b.page);
const BOOK_TEXT = BOOK.map((b) =>
  b.block.kind === "paragraph" || b.block.kind === "heading" ? b.block.content[0]!.text : "",
);
const article = pdfArticle(undefined, { blockPages: pages });
const starts = articleGraphemeIndex(article).blockStartOffsets;
const piece = (str: string, hasEOL = true) => ({
  str,
  hasEOL,
  left: 10,
  top: 10,
  width: 100,
  height: 12,
});
const PAGE_TEXT: Record<number, ReturnType<typeof piece>[]> = {
  1: [piece("A Calm Book, printed for its readers.")],
  2: [piece("The River"), piece("The river runs past the town in the first chapter of the book.")],
  3: [
    piece("At the ford"),
    piece("Cattle cross at the ford when the water is low in late summer."),
  ],
  4: [
    piece("The Sea"),
    piece("The sea is where the river ends, past the salt marsh and the dunes."),
  ],
  5: [piece("Notes on Sources"), piece("Every source for these chapters is listed at the end.")],
};
const draw = vi.fn<PrintedPdf["draw"]>(async () => "drawn");
const fakePdf: PrintedPdf = {
  numPages: 5,
  size: async () => ({ width: 600, height: 800 }),
  draw,
  text: async (n) => ({ width: 600, height: 800, pieces: PAGE_TEXT[n] ?? [] }),
  destroy: async () => {},
};
const createHighlightAt = vi.fn(async () => ({ ok: true }));
const owner = { kind: "article" as const, articleId: article.id };
const announce = vi.fn();

function resolved(id: string, words: string, block: number) {
  const at = starts[block]! + BOOK_TEXT[block]!.indexOf(words);
  return {
    record: { id, color: "default" },
    status: "resolved",
    resolvedPosition: { start: at, end: at + words.length },
    note: null,
  };
}

beforeEach(() => {
  draw.mockReset().mockResolvedValue("drawn");
  announce.mockClear();
  createHighlightAt.mockClear();
  overlay.current = { highlights: [], createHighlightAt };
  vi.mocked(getKeptFile)
    .mockReset()
    .mockResolvedValue({ data: new Blob([new Uint8Array([37, 80, 68, 70])]) } as never);
  vi.mocked(openPrintedPdf).mockReset().mockResolvedValue(fakePdf);
  vi.mocked(turnOnPrintedPages).mockReset().mockResolvedValue({ ok: true });
});

function renderView(
  props: Partial<Parameters<typeof PrintedPagesView>[0]> = {},
  ref = createRef<PrintedPagesHandle>(),
) {
  const onPlaceChange = vi.fn();
  const onNotShownChange = vi.fn();
  const { unmount } = render(
    <PrintedPagesView
      ref={ref}
      owner={owner}
      article={article}
      pages={pages}
      chapter={false}
      entryOffset={starts[4]! + 5}
      onPlaceChange={onPlaceChange}
      onNotShownChange={onNotShownChange}
      announce={announce}
      {...props}
    />,
  );
  return { ref, onPlaceChange, onNotShownChange, unmount };
}

describe("Printed pages (issue #234)", () => {
  it("opens on the page of the reader's place, telling screen readers where the text is", async () => {
    renderView();
    expect(await screen.findByText("Page 3 of 5")).toBeInTheDocument();
    expect(screen.getByText(PRINTED_PAGES_SR_NOTE)).toHaveClass("visually-hidden");
    expect(screen.getByRole("region", { name: "Printed pages" })).toBeInTheDocument();
    await waitFor(() => expect(draw).toHaveBeenCalled());
    expect(draw.mock.calls.at(-1)![0]).toBe(3);
  });

  it("renders the page's words as plain text spans, hidden from screen readers, with no links", async () => {
    renderView();
    const words = await screen.findByText(
      "Cattle cross at the ford when the water is low in late summer.",
    );
    expect(words.tagName).toBe("SPAN");
    expect(words.closest("[aria-hidden='true']")).not.toBeNull();
    expect(document.querySelector(".printed-pages a, .printed-pages form")).toBeNull();
  });

  it("turns pages by the chevrons and the arrow keys, and the page is the reader's place", async () => {
    const user = userEvent.setup();
    const { ref, onPlaceChange } = renderView();
    await screen.findByText("Page 3 of 5");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Page 4 of 5")).toBeInTheDocument();
    expect(onPlaceChange).toHaveBeenLastCalledWith(starts[6]);
    expect(announce).toHaveBeenLastCalledWith("Page 4 of 5.");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByText("Page 2 of 5")).toBeInTheDocument();
    await user.keyboard("{PageUp}{PageUp}");
    expect(screen.getByText("Page 1 of 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(ref.current!.captureOffset()).toBe(starts[0]);
  });

  it("keeps the exact entry place when the reader leaves from the page they entered on", async () => {
    const { ref } = renderView();
    await screen.findByText("Page 3 of 5");
    expect(ref.current!.captureOffset()).toBe(starts[4]! + 5);
    act(() => ref.current!.goToOffset(starts[8]!));
    expect(screen.getByText("Page 5 of 5")).toBeInTheDocument();
  });

  it("shows a PDF book chapter's pages only", async () => {
    const chapter = pdfArticle(
      BOOK.slice(1, 6).map((b) => b.block),
      {
        blockPages: [2, 2, 3, 3, 3],
      },
    );
    renderView({
      article: chapter,
      pages: [2, 2, 3, 3, 3],
      chapter: true,
      entryOffset: 0,
      owner: { kind: "book", bookId: "book-1" },
    });
    expect(await screen.findByText("Page 2 of 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("draws a highlight whose words occur once on its page, and lists the rest as not shown", async () => {
    overlay.current = {
      highlights: [resolved("h-low", "water is low", 4), resolved("h-the", "the", 4)],
      createHighlightAt,
    };
    const { onNotShownChange } = renderView();
    await waitFor(() =>
      expect(document.querySelector("mark[data-highlight-id='h-low']")).not.toBeNull(),
    );
    expect(document.querySelector("mark[data-highlight-id='h-low']")!.textContent).toBe(
      "water is low",
    );
    expect(document.querySelector("mark[data-highlight-id='h-the']")).toBeNull();
    await waitFor(() => expect(onNotShownChange).toHaveBeenLastCalledWith(new Set(["h-the"])));
  });

  it("highlights an exact selection, and refuses one it can't match exactly", async () => {
    const user = userEvent.setup();
    renderView();
    const span = await screen.findByText(
      "Cattle cross at the ford when the water is low in late summer.",
    );
    const select = (from: number, to: number) => {
      const range = document.createRange();
      range.setStart(span.firstChild!, from);
      range.setEnd(span.firstChild!, to);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const text = span.textContent!;
    select(text.indexOf("water"), text.indexOf("water") + "water is low".length);
    await user.click(screen.getByRole("button", { name: "Highlight" }));
    const at = starts[4]! + text.indexOf("water");
    expect(createHighlightAt).toHaveBeenCalledWith({ blockIndex: 4, start: at, end: at + 12 });

    select(text.indexOf("the"), text.indexOf("the") + 3);
    await user.click(screen.getByRole("button", { name: "Highlight" }));
    expect(createHighlightAt).toHaveBeenCalledTimes(1);
    expect(screen.getByText(PRINTED_PAGES_REFUSAL)).toBeInTheDocument();
  });

  it("says the file did not come with the article and asks for it", async () => {
    vi.mocked(getKeptFile).mockResolvedValueOnce(null);
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByText(PRINTED_PAGES_NO_FILE)).toBeInTheDocument();
    await user.upload(screen.getByLabelText("PDF file"), new File([new Uint8Array([1])], "a.pdf"));
    await user.click(screen.getByRole("button", { name: "Use this file" }));
    expect(turnOnPrintedPages).toHaveBeenCalled();
    expect(await screen.findByText("Page 3 of 5")).toBeInTheDocument();
  });
});

describe("Printed pages within a memory budget (issue #252)", () => {
  it("opens the kept file as its Blob, never copying the whole file into memory", async () => {
    const data = new Blob([new Uint8Array([37, 80, 68, 70])]);
    vi.mocked(getKeptFile).mockResolvedValue({ data } as never);
    renderView();
    await screen.findByText("Page 3 of 5");
    expect(vi.mocked(openPrintedPdf).mock.calls[0]![0]).toBe(data);
  });

  it("says the printed pages can't be shown when the kept file stops being readable", async () => {
    let unreadable: (() => void) | undefined;
    vi.mocked(openPrintedPdf).mockImplementation(async (_file, onUnreadable) => {
      unreadable = onUnreadable;
      return fakePdf;
    });
    renderView();
    await screen.findByText("Page 3 of 5");
    act(() => unreadable!());
    expect(await screen.findByText(PRINTED_PAGES_NOT_SHOWN)).toBeInTheDocument();
    expect(screen.queryByText(PRINTED_PAGES_PAGE_NOT_DRAWN)).toBeNull();
  });

  it("says in place when a page can't be drawn, and the other pages still turn and draw", async () => {
    draw.mockImplementation(async (page) => {
      if (page === 3) throw new Error("canvas too large");
      return "drawn";
    });
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByText(PRINTED_PAGES_PAGE_NOT_DRAWN)).toBeInTheDocument();
    expect(screen.queryByText(PRINTED_PAGES_NOT_SHOWN)).toBeNull();
    // Its words are still there to select.
    expect(
      screen.getByText("Cattle cross at the ford when the water is low in late summer."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Page 4 of 5")).toBeInTheDocument();
    await waitFor(() => expect(draw.mock.calls.at(-1)![0]).toBe(4));
    await waitFor(() => expect(screen.queryByText(PRINTED_PAGES_PAGE_NOT_DRAWN)).toBeNull());
  });

  it("says when a page is drawn at lower detail to stay within memory", async () => {
    draw.mockResolvedValue("soft");
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByText(PRINTED_PAGES_SOFT)).toBeInTheDocument();
    draw.mockResolvedValue("drawn");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(draw.mock.calls.at(-1)![0]).toBe(4));
    await waitFor(() => expect(screen.queryByText(PRINTED_PAGES_SOFT)).toBeNull());
  });

  it("gives back the page's canvas memory when printed pages close", async () => {
    const view = renderView();
    await screen.findByText("Page 3 of 5");
    await waitFor(() => expect(draw).toHaveBeenCalled());
    const canvas = document.querySelector<HTMLCanvasElement>(".printed-pages-canvas")!;
    canvas.width = 800;
    canvas.height = 600;
    view.unmount();
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });
});
