// tests/unit/ingestion/staged-upload-body.test.ts — ADR 0026 staged uploads,
// client side: which body a base64 PDF/EPUB is sent as.
import { describe, expect, it, vi } from "vitest";
import { binaryIngestBody, type StagingTransport } from "../../../src/ingestion/stagedUpload";
import { DIRECT_UPLOAD_MAX_BODY_CHARS } from "../../../src/ingestion/types";

function transport(staging: boolean): StagingTransport & { upload: ReturnType<typeof vi.fn> } {
  return {
    stagingAvailable: vi.fn(async () => staging),
    upload: vi.fn(async (pathname: string) => pathname.replace(/\.(pdf|epub)$/, "-Rnd0m.$1")),
    newId: () => "0b8f3c1e-1234-4abc-9def-001122334455",
  };
}

// A base64 string long enough that its JSON body passes the direct cap.
const LARGE = "QUJD".repeat(Math.ceil(DIRECT_UPLOAD_MAX_BODY_CHARS / 4));

describe("binaryIngestBody", () => {
  it("posts a body that fits directly, without asking about staging", async () => {
    const t = transport(true);
    expect(await binaryIngestBody("pdf", "QUJD", "a.pdf", t)).toEqual({
      pdf: "QUJD",
      filename: "a.pdf",
    });
    expect(t.stagingAvailable).not.toHaveBeenCalled();
  });

  it("stages a body past the direct cap when the deployment offers staging", async () => {
    const t = transport(true);
    const body = await binaryIngestBody("pdf", LARGE, "Broue.pdf", t);
    expect(body).toEqual({
      staged: {
        format: "pdf",
        pathname: "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455-Rnd0m.pdf",
      },
      filename: "Broue.pdf",
    });
    const [pathname, bytes, contentType] = t.upload.mock.calls[0]!;
    expect(pathname).toBe("ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.pdf");
    expect((bytes as Uint8Array).byteLength).toBe((LARGE.length / 4) * 3);
    expect(contentType).toBe("application/pdf");
  });

  it("stages an EPUB with its own media type", async () => {
    const t = transport(true);
    const body = await binaryIngestBody("epub", LARGE, undefined, t);
    expect(body).toMatchObject({ staged: { format: "epub" } });
    expect(body).not.toHaveProperty("filename");
    expect(t.upload.mock.calls[0]![2]).toBe("application/epub+zip");
  });

  it("posts directly when staging is not offered (dev server, no Blob store)", async () => {
    const t = transport(false);
    expect(await binaryIngestBody("pdf", LARGE, undefined, t)).toEqual({ pdf: LARGE });
    expect(t.upload).not.toHaveBeenCalled();
  });

  it("lets a failed upload propagate to the caller's catch-all", async () => {
    const t = transport(true);
    t.upload.mockRejectedValueOnce(new Error("network"));
    await expect(binaryIngestBody("pdf", LARGE, undefined, t)).rejects.toThrow("network");
  });
});
