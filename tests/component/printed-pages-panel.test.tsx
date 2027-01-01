// Issue #234 (ADR 0027) — the Printed pages panel in Reading details: on by
// choosing the same PDF again, off deletes the kept PDF, and an article that
// arrived without its file says so and asks for it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../src/persistence/keptFilesStore", () => ({ getKeptFile: vi.fn() }));
vi.mock("../../src/persistence/printedPagesStore", () => ({
  turnOnPrintedPages: vi.fn(),
  turnOffPrintedPages: vi.fn(),
}));

import {
  PRINTED_PAGES_MISSING_FILE_COPY,
  PRINTED_PAGES_OFF_COPY,
  PRINTED_PAGES_ON_COPY,
  PrintedPagesPanel,
} from "../../src/ingestion/library/PrintedPagesPanel";
import { getKeptFile } from "../../src/persistence/keptFilesStore";
import { turnOffPrintedPages, turnOnPrintedPages } from "../../src/persistence/printedPagesStore";
import { pdfArticle } from "../unit/ingestion/pdfBookFixture";

const onSaved = vi.fn();

beforeEach(() => {
  onSaved.mockReset();
  vi.mocked(getKeptFile).mockReset().mockResolvedValue(null);
  vi.mocked(turnOnPrintedPages).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(turnOffPrintedPages).mockReset().mockResolvedValue({ ok: true });
});

function renderPanel(printedPages: boolean) {
  const article = { ...pdfArticle(), ...(printedPages ? { printedPages: true as const } : {}) };
  render(<PrintedPagesPanel target={{ article }} onSaved={onSaved} onBusy={() => {}} />);
  return article;
}

describe("the Printed pages panel (issue #234)", () => {
  it("asks for the PDF the reader added to turn them on, and saves on a match", async () => {
    const user = userEvent.setup();
    const article = renderPanel(false);
    await user.click(screen.getByText("Printed pages"));
    expect(screen.getByText(PRINTED_PAGES_OFF_COPY)).toBeInTheDocument();
    const turnOn = screen.getByRole("button", { name: "Turn on printed pages" });
    expect(turnOn).toBeDisabled();
    await user.upload(screen.getByLabelText("PDF file"), new File([new Uint8Array([1])], "a.pdf"));
    await user.click(turnOn);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(vi.mocked(turnOnPrintedPages).mock.calls[0]![0]).toEqual({
      kind: "article",
      articleId: article.id,
    });
    expect(screen.queryByRole("button", { name: "Turn off printed pages" })).toBeNull();
  });

  it("shows a refusal calmly and stays open when the file is not the original", async () => {
    vi.mocked(turnOnPrintedPages).mockResolvedValue({ ok: false, message: "Not that file." });
    const user = userEvent.setup();
    renderPanel(false);
    await user.click(screen.getByText("Printed pages"));
    await user.upload(screen.getByLabelText("PDF file"), new File([new Uint8Array([1])], "b.pdf"));
    await user.click(screen.getByRole("button", { name: "Turn on printed pages" }));
    expect(await screen.findByText("Not that file.")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("turns them off, deleting the kept PDF, when they are on with the file", async () => {
    vi.mocked(getKeptFile).mockResolvedValue({} as never);
    const user = userEvent.setup();
    renderPanel(true);
    await user.click(screen.getByText("Printed pages"));
    expect(await screen.findByText(PRINTED_PAGES_ON_COPY)).toBeInTheDocument();
    expect(screen.queryByLabelText("PDF file")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Turn off printed pages" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(turnOffPrintedPages).toHaveBeenCalled();
  });

  it("says the file did not come with the article and asks for it", async () => {
    const user = userEvent.setup();
    renderPanel(true);
    await user.click(screen.getByText("Printed pages"));
    expect(await screen.findByText(PRINTED_PAGES_MISSING_FILE_COPY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use this file" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn off printed pages" })).toBeEnabled();
  });
});
