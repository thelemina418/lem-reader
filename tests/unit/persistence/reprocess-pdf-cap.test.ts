// tests/unit/persistence/reprocess-pdf-cap.test.ts
// Issue #235 (ADR 0028) — reprocessing reads the original PDF again under the
// same 100 MB cap as adding it, and the refusal names the size and the limit
// (shown through the reprocess dialogs' shared refusal copy).
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/ingestion/IngestionClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/ingestion/IngestionClient")>()),
  ingestPdf: vi.fn(),
}));

import { IngestionError, ingestPdf } from "../../../src/ingestion/IngestionClient";
import { ingestionRefusalCopy } from "../../../src/ingestion/ingestCopy";
import { readOriginalPdf } from "../../../src/persistence/reprocessStore";

function pdfOfSize(byteLength: number): File {
  const file = new File(["%PDF"], "issue.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: byteLength });
  return file;
}

describe("readOriginalPdf — the byte cap (issue #235)", () => {
  it("refuses a PDF over 100 MB with pdf-too-large and its size detail, sending nothing", async () => {
    const refusal = await readOriginalPdf(pdfOfSize(140 * 1024 * 1024)).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(IngestionError);
    expect((refusal as IngestionError).reason).toBe("pdf-too-large");
    expect(ingestionRefusalCopy(refusal as IngestionError)).toBe(
      "This PDF is too long or too large to read here. This PDF is 140 MB; the limit is 100 MB.",
    );
    expect(ingestPdf).not.toHaveBeenCalled();
  });

  it("gives other refusals their plain copy", () => {
    expect(ingestionRefusalCopy(new IngestionError("pdf-scanned"))).toBe(
      "This PDF looks like scanned images rather than text. An OCR tool could convert it first.",
    );
  });
});
