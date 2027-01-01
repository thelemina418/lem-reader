// tests/component/contents-review.test.tsx
// Issue #208 — "Add as: Article | Book" for a picked PDF and Contents
// review, at the component level. jsdom is not authoritative for <dialog>
// behaviour (showModal/close are stubbed as in AddDialog.test.tsx); the
// Chromium e2e owns the real flow. Here: the choice's semantics and
// suggestion, when review opens, and the review tree's keyboard and ARIA
// contracts (Edit disclosures, plain buttons, announcements, focus).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

vi.mock("../../src/ingestion/IngestionClient", () => ({
  ingestUrl: vi.fn(),
  ingestHtml: vi.fn(),
  ingestMarkdown: vi.fn(),
  ingestPdf: vi.fn(),
  ingestEpub: vi.fn(),
  ingestPastedTranscript: vi.fn(),
  browserPreferredLanguages: vi.fn(),
  IngestionError: class IngestionError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  },
}));
vi.mock("../../src/ingestion/LibrarySource", () => ({
  dexieLibrarySource: { has: vi.fn(), open: vi.fn(), saveIfAbsent: vi.fn() },
}));
vi.mock("../../src/persistence/booksStore", () => ({ hasBook: vi.fn(), saveBook: vi.fn() }));
vi.mock("../../src/ingestion/pdfClient", () => ({
  peekPdfOutline: vi.fn(),
  renderPdfCover: vi.fn(async () => null),
}));
const { settingsRef } = vi.hoisted(() => ({
  settingsRef: { current: { openAfterAdd: false } as Record<string, unknown> },
}));
vi.mock("../../src/settings/SettingsContext", () => ({
  useSettings: () => ({ settings: settingsRef.current, update: vi.fn() }),
}));

import { AddDialog } from "../../src/ingestion/AddDialog";
import { ingestPdf } from "../../src/ingestion/IngestionClient";
import { dexieLibrarySource } from "../../src/ingestion/LibrarySource";
import { hasBook, saveBook } from "../../src/persistence/booksStore";
import { peekPdfOutline } from "../../src/ingestion/pdfClient";
import { ContentsReview } from "../../src/ingestion/contents/ContentsReview";
import {
  NO_EDITS,
  type ReviewDocument,
  type ReviewEdits,
} from "../../src/ingestion/contents/contentsReviewModel";
import { evidence, pdfArticle } from "../unit/ingestion/pdfBookFixture";
import { pdfFingerprint } from "../../src/persistence/keptFilesStore";

const events: string[] = [];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  });
  settingsRef.current = { openAfterAdd: false };
  events.length = 0;
  vi.mocked(ingestPdf).mockReset();
  vi.mocked(peekPdfOutline).mockReset().mockResolvedValue([]);
  vi.mocked(dexieLibrarySource.has).mockReset().mockResolvedValue(false);
  vi.mocked(dexieLibrarySource.open).mockReset().mockResolvedValue(null);
  vi.mocked(dexieLibrarySource.saveIfAbsent).mockReset().mockResolvedValue(true);
  vi.mocked(hasBook).mockReset().mockResolvedValue(false);
  vi.mocked(saveBook).mockReset().mockResolvedValue(undefined);
});

function renderDialog() {
  return render(
    <AddDialog
      open
      onCancel={() => events.push("cancel")}
      onSaved={() => events.push("saved")}
      onQuietSave={(notice) => events.push(`quiet:${notice}`)}
      tagStats={[]}
    />,
  );
}

const pdf = () => new File([new Uint8Array([37, 80, 68, 70])], "calm.pdf");

async function pickPdf(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("radio", { name: "Upload file" }));
  await user.upload(screen.getByLabelText("Upload a file"), pdf());
}

describe("Add as, for a picked PDF", () => {
  it("offers Article and Book, Article chosen, with no outline to suggest a book", async () => {
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    const group = screen.getByRole("group", { name: "Add as" });
    expect(within(group).getByRole("radio", { name: "Article" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Book" })).not.toBeChecked();
    await waitFor(() =>
      expect(group).toHaveAccessibleDescription(
        "This PDF has no outline. As a book, its chapters would come from its headings.",
      ),
    );
    expect(screen.getByRole("button", { name: "Review contents" })).toBeInTheDocument();
  });

  it("suggests Book when the outline lists several chapters", async () => {
    vi.mocked(peekPdfOutline).mockResolvedValue([
      { title: "The River", depth: 0 },
      { title: "At the ford", depth: 1 },
      { title: "The Sea", depth: 0 },
      { title: "Notes", depth: 0 },
    ]);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    const group = screen.getByRole("group", { name: "Add as" });
    await waitFor(() => expect(within(group).getByRole("radio", { name: "Book" })).toBeChecked());
    expect(group).toHaveAccessibleDescription(
      "Its outline lists 3 chapters, so Book is suggested. You can still add it as one article.",
    );
  });

  it("never overrides the reader's own choice with a late suggestion", async () => {
    let resolve: (v: { title: string; depth: number }[]) => void = () => undefined;
    vi.mocked(peekPdfOutline).mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    await user.click(screen.getByRole("radio", { name: "Book" }));
    await user.click(screen.getByRole("radio", { name: "Article" }));
    resolve([
      { title: "One", depth: 0 },
      { title: "Two", depth: 0 },
    ]);
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Add as" })).toHaveAccessibleDescription(
        /suggested/,
      ),
    );
    expect(screen.getByRole("radio", { name: "Article" })).toBeChecked();
  });

  it("shows no Add as choice for an EPUB, which is always a book", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("radio", { name: "Upload file" }));
    await user.upload(screen.getByLabelText("Upload a file"), new File(["PK"], "b.epub"));
    expect(screen.queryByRole("group", { name: "Add as" })).toBeNull();
    expect(screen.getByText("An EPUB is added as a book.")).toBeInTheDocument();
  });
});

describe("Open in, for a picked PDF (issue #234)", () => {
  it("offers Text and Printed pages, Text chosen, saying nothing about keeping files", async () => {
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    const group = screen.getByRole("group", { name: "Open in" });
    expect(within(group).getByRole("radio", { name: "Text" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Printed pages" })).not.toBeChecked();
    expect(group).not.toHaveAccessibleDescription();
  });

  it("says the PDF is kept once Printed pages is chosen, and saves it with the article", async () => {
    const hash = await pdfFingerprint(new Uint8Array([37, 80, 68, 70]));
    const base = pdfArticle();
    vi.mocked(ingestPdf).mockResolvedValue({
      article: {
        ...base,
        provenance: { ...base.provenance, originalHtmlHash: hash },
        ingestionMeta: { ...base.ingestionMeta, originalHtmlHash: hash },
      },
      assets: [],
      pdf: evidence(),
    } as never);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    const group = screen.getByRole("group", { name: "Open in" });
    await user.click(within(group).getByRole("radio", { name: "Printed pages" }));
    expect(group).toHaveAccessibleDescription(
      "Keepbook keeps this PDF to show its pages. The text is always there too.",
    );
    await user.click(screen.getByRole("button", { name: "Add file" }));
    await waitFor(() => expect(events).toContain("saved"));
    const [saved, , , kept] = vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]!;
    expect(saved.printedPages).toBe(true);
    expect(kept?.ownerId).toBe(saved.id);
  });

  it("shows no Open in choice for an EPUB", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("radio", { name: "Upload file" }));
    await user.upload(screen.getByLabelText("Upload a file"), new File(["PK"], "b.epub"));
    expect(screen.queryByRole("group", { name: "Open in" })).toBeNull();
  });
});

describe("when Contents review opens", () => {
  it("opens by itself for a PDF with no outline, saying why, focused on its heading", async () => {
    vi.mocked(ingestPdf).mockResolvedValue({ article: pdfArticle(), assets: [] } as never);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    await user.click(screen.getByRole("button", { name: "Add file" }));
    const heading = await screen.findByRole("heading", { name: "Review contents" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(
      screen.getByText(/This PDF has no outline, so its headings were found from the text/),
    ).toBeInTheDocument();
    expect(dexieLibrarySource.saveIfAbsent).not.toHaveBeenCalled();
    // "Add now" saves exactly the article as read, with no corrections.
    await user.click(screen.getByRole("button", { name: "Add now" }));
    await waitFor(() => expect(events).toContain("saved"));
    expect(vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]).toEqual([
      pdfArticle(),
      [],
      [],
    ]);
  });

  it("saves at once, without review, for a PDF with an outline", async () => {
    vi.mocked(ingestPdf).mockResolvedValue({
      article: pdfArticle(),
      assets: [],
      pdf: evidence(),
    } as never);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    await user.click(screen.getByRole("button", { name: "Add file" }));
    await waitFor(() =>
      expect(events).toEqual(["saved", "quiet:Saved to your library.", "cancel"]),
    );
    expect(screen.queryByRole("heading", { name: "Review contents" })).toBeNull();
  });

  it("opens when the reader asks, and Back returns to the picked file", async () => {
    vi.mocked(ingestPdf).mockResolvedValue({
      article: pdfArticle(),
      assets: [],
      pdf: evidence(),
    } as never);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    await user.click(screen.getByRole("button", { name: "Review contents" }));
    await screen.findByRole("heading", { name: "Review contents" });
    expect(screen.queryByText(/so its headings were found from the text/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to file" }));
    expect(screen.queryByRole("heading", { name: "Review contents" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add file" })).toBeEnabled();
  });

  it("saves the reader's heading edit as a correction from Add", async () => {
    vi.mocked(ingestPdf).mockResolvedValue({ article: pdfArticle(), assets: [] } as never);
    const user = userEvent.setup();
    renderDialog();
    await pickPdf(user);
    await user.click(screen.getByRole("button", { name: "Add file" }));
    await screen.findByRole("heading", { name: "Review contents" });
    await user.click(screen.getByRole("button", { name: "Edit The River" }));
    const field = screen.getByRole("textbox", { name: "Heading text" });
    await user.clear(field);
    await user.type(field, "Rivers");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(events).toContain("saved"));
    const corrections = vi.mocked(dexieLibrarySource.saveIfAbsent).mock.calls[0]![2]!;
    expect(corrections.map((c) => c.kind)).toEqual(["rename-heading"]);
  });
});

function Harness({
  doc,
  initial = NO_EDITS,
  headingEdits,
}: {
  doc: ReviewDocument;
  initial?: ReviewEdits;
  headingEdits?: boolean;
}) {
  const [edits, setEdits] = useState(initial);
  return (
    <ContentsReview
      doc={doc}
      edits={edits}
      onChange={setEdits}
      reason={null}
      {...(headingEdits !== undefined ? { headingEdits } : {})}
    />
  );
}

describe("the review tree", () => {
  const article: ReviewDocument = {
    kind: "pdf",
    article: pdfArticle(),
    evidence: evidence(),
    asBook: false,
  };
  const book: ReviewDocument = { ...article, asBook: true };

  it("is nested lists whose rows each have an Edit disclosure", async () => {
    const user = userEvent.setup();
    render(<Harness doc={article} />);
    const tree = screen.getByRole("list", { name: "Contents" });
    const river = within(tree).getByRole("button", { name: "Edit The River" });
    expect(river).toHaveAttribute("aria-expanded", "false");
    // "At the ford" nests under "The River".
    const ford = within(tree).getByRole("button", { name: "Edit At the ford" });
    expect(ford.closest("ul")).not.toBe(tree);
    river.focus();
    await user.keyboard("{Enter}");
    expect(river).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("group", { name: "Edit The River" });
    expect(river).toHaveAttribute("aria-controls", panel.id);
    await user.keyboard("{Enter}");
    expect(river).toHaveAttribute("aria-expanded", "false");
  });

  it("raises, lowers and removes a heading with plain buttons, announcing each", async () => {
    const user = userEvent.setup();
    render(<Harness doc={article} />);
    await user.click(screen.getByRole("button", { name: "Edit At the ford" }));
    const panel = () => screen.getByRole("group", { name: "Edit At the ford" });
    await user.click(within(panel()).getByRole("button", { name: "Raise level" }));
    expect(screen.getByRole("status")).toHaveTextContent("At the ford is now Level 1.");
    expect(within(panel()).getByRole("button", { name: "Raise level" })).toBeDisabled();
    await user.click(within(panel()).getByRole("button", { name: "Lower level" }));
    expect(screen.getByRole("status")).toHaveTextContent("At the ford is now Level 2.");
    await user.click(within(panel()).getByRole("button", { name: "Remove from Contents" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "At the ford is out of the Contents. Its text stays in the reading.",
    );
    expect(screen.getByText("Not in Contents")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Put back in Contents" })).toHaveFocus(),
    );
    expect(within(panel()).getByRole("button", { name: "Put back in Contents" })).toBeEnabled();
  });

  it("turns a found line into a heading", async () => {
    const user = userEvent.setup();
    render(<Harness doc={article} />);
    await user.click(screen.getByText("Turn a line into a heading"));
    await user.type(screen.getByRole("textbox", { name: "Find a line" }), "calm book");
    await user.click(
      screen.getByRole("button", {
        name: "Make “A Calm Book, printed for its readers.” a heading",
      }),
    );
    expect(
      within(screen.getByRole("list", { name: "Contents" })).getByText(
        "A Calm Book, printed for its readers.",
      ),
    ).toBeInTheDocument();
  });

  it("lists a book's chapters with Chapters from, merge and leave out", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} />);
    const levels = screen.getByRole("group", { name: "Chapters from" });
    expect(within(levels).getByRole("radio", { name: "Level 1" })).toBeChecked();
    const chapters = screen.getByRole("list", { name: "Chapters" });
    expect(
      within(chapters)
        .getAllByRole("button", { name: /^Edit / })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      "Edit Opening pages",
      "Edit The River",
      "Edit At the ford",
      "Edit The Sea",
      "Edit Notes on Sources",
    ]);
    await user.click(screen.getByRole("button", { name: "Edit The Sea" }));
    await user.click(screen.getByRole("button", { name: "Merge into previous chapter" }));
    expect(screen.getByRole("status")).toHaveTextContent("The Sea is now part of The River.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit The River" })).toHaveFocus(),
    );
    await user.click(within(levels).getByRole("radio", { name: "Level 2" }));
    expect(screen.getByRole("status")).toHaveTextContent("Chapters now start at outline level 2.");
  });

  it("never offers to leave out the last chapter kept", async () => {
    const user = userEvent.setup();
    const one: ReviewDocument = { ...book, evidence: evidence([]) };
    render(<Harness doc={one} initial={{ ...NO_EDITS, leftOut: new Set(["open", "s1", "s6"]) }} />);
    await user.click(screen.getByRole("button", { name: "Edit Notes on Sources" }));
    expect(screen.queryByRole("button", { name: "Leave out of book" })).toBeNull();
    expect(screen.getByText("A book keeps at least one chapter.")).toBeInTheDocument();
  });

  const chapterNames = () =>
    within(screen.getByRole("list", { name: "Chapters" }))
      .getAllByRole("button", { name: /^Edit / })
      .filter((b) => b.closest("li")?.parentElement?.getAttribute("aria-label") === "Chapters")
      .map((b) => b.getAttribute("aria-label")!.replace(/^Edit /, ""));

  it("merges a chapter up in one click, focus moving on down the list", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} />);
    await user.click(screen.getByRole("button", { name: "Merge The Sea into The River" }));
    expect(chapterNames()).toEqual(["Opening pages", "The River", "Notes on Sources"]);
    expect(screen.getByRole("status")).toHaveTextContent("The Sea is now part of The River.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit Notes on Sources" })).toHaveFocus(),
    );
  });

  it("walks the rows with the arrows and merges or starts chapters with M and S", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} />);
    const river = screen.getByRole("button", { name: "Edit The River" });
    expect(river).toHaveAttribute("aria-keyshortcuts", "M");
    river.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "Edit At the ford" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "Edit The Sea" })).toHaveFocus();
    await user.keyboard("m");
    expect(chapterNames()).toEqual(["Opening pages", "The River", "Notes on Sources"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit Notes on Sources" })).toHaveFocus(),
    );
    await user.keyboard("m");
    expect(chapterNames()).toEqual(["Opening pages", "The River"]);
    // The last chapter merged: focus goes back to the one it joined.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit The River" })).toHaveFocus(),
    );
    screen.getByRole("button", { name: "Edit At the ford" }).focus();
    await user.keyboard("s");
    expect(chapterNames()).toEqual(["Opening pages", "The River", "At the ford"]);
    expect(screen.getByRole("status")).toHaveTextContent("A chapter now starts at At the ford.");
  });

  it("undoes the last change, by button or Ctrl+Z", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Merge The Sea into The River" }));
    await user.click(screen.getByRole("button", { name: "Merge Notes on Sources into The River" }));
    expect(chapterNames()).toEqual(["Opening pages", "The River"]);
    await user.click(undo);
    expect(chapterNames()).toEqual(["Opening pages", "The River", "Notes on Sources"]);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Undone: Notes on Sources is now part of The River.",
    );
    screen.getByRole("button", { name: "Edit The River" }).focus();
    await user.keyboard("{Control>}z{/Control}");
    expect(chapterNames()).toEqual(["Opening pages", "The River", "The Sea", "Notes on Sources"]);
    expect(undo).toBeDisabled();
  });

  it("can hide the headings inside chapters, to scan a long book", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} />);
    expect(screen.getByText("4 chapters · 1 heading")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Show headings inside chapters" }));
    expect(screen.queryByRole("button", { name: "Edit At the ford" })).toBeNull();
  });

  it("offers only chapter changes for a book already in the library", async () => {
    const user = userEvent.setup();
    render(<Harness doc={book} headingEdits={false} />);
    await user.click(screen.getByRole("button", { name: "Edit At the ford" }));
    const panel = screen.getByRole("group", { name: "Edit At the ford" });
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Raise level" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Start a chapter here" })).toBeEnabled();
    expect(screen.queryByText("Turn a line into a heading")).toBeNull();
  });
});
