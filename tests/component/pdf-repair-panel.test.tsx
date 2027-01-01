// tests/component/pdf-repair-panel.test.tsx
// Issue #235 (ADR 0028) — the PDF repair panel refuses an original PDF over
// the byte cap the moment it is chosen, with the same `pdf-too-large`
// refusal and size detail every other cap check gives, and never sends it.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanonicalArticle } from "../../src/content/schema";

vi.mock("../../src/persistence/pdfRepairStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/persistence/pdfRepairStore")>()),
  hasPdfRepairRecovery: vi.fn().mockResolvedValue(false),
  previewPdfRepair: vi.fn(),
}));
vi.mock("../../src/ingestion/IngestionClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/ingestion/IngestionClient")>()),
  ingestPdf: vi.fn(),
}));

import { PdfRepairPanel } from "../../src/ingestion/library/PdfRepairPanel";
import { ingestPdf } from "../../src/ingestion/IngestionClient";

const article = { id: "pdf-0123456789ab" } as CanonicalArticle;

function pdfOfSize(byteLength: number): File {
  const file = new File(["%PDF"], "issue.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: byteLength });
  return file;
}

describe("PdfRepairPanel — the byte cap (issue #235)", () => {
  it("refuses an oversized original PDF when it is chosen, naming its size and the limit", async () => {
    const user = userEvent.setup();
    render(<PdfRepairPanel article={article} onSaved={() => {}} onBusy={() => {}} />);
    await user.upload(screen.getByLabelText("Original PDF"), pdfOfSize(140 * 1024 * 1024));
    expect(screen.getByRole("status")).toHaveTextContent(
      "This PDF is too long or too large to read here. This PDF is 140 MB; the limit is 100 MB.",
    );
    expect(screen.getByRole("button", { name: "Preview repair" })).toBeDisabled();
    expect(ingestPdf).not.toHaveBeenCalled();
  });

  it("lets a PDF within the cap be previewed", async () => {
    const user = userEvent.setup();
    render(<PdfRepairPanel article={article} onSaved={() => {}} onBusy={() => {}} />);
    await user.upload(screen.getByLabelText("Original PDF"), pdfOfSize(60 * 1024 * 1024));
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByRole("button", { name: "Preview repair" })).toBeEnabled();
  });
});
