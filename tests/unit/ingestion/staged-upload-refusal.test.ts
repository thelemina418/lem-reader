// tests/unit/ingestion/staged-upload-refusal.test.ts — issue #157 × ADR 0026:
// what the reader's side makes of the upload-token route's answers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ingestPdf } from "../../../src/ingestion/IngestionClient";
import { defaultStagingTransport } from "../../../src/ingestion/stagedUpload";
import { DIRECT_UPLOAD_MAX_BODY_CHARS } from "../../../src/ingestion/types";

const { put } = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock("@vercel/blob/client", () => ({ put }));

const LARGE = "QUJD".repeat(Math.ceil(DIRECT_UPLOAD_MAX_BODY_CHARS / 4));
const PATH = "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.pdf";

/** GET says staging is on; POST answers with `token`. */
function stubRoute(token: () => Response) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? token() : Response.json({ staging: true }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  put.mockReset();
});

describe("a large file whose upload is refused", () => {
  it("is rate-limited, with the wait, and never uploaded", async () => {
    stubRoute(() =>
      Response.json({ ok: false, reason: "rate-limited", retryAfterSeconds: 42 }, { status: 429 }),
    );
    await expect(ingestPdf(LARGE, "b.pdf")).rejects.toMatchObject({
      name: "IngestionError",
      reason: "rate-limited",
      retryAfterSeconds: 42,
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("reads the wait from Retry-After when the firewall answered", async () => {
    stubRoute(() => new Response("Too many", { status: 429, headers: { "retry-after": "60" } }));
    await expect(ingestPdf(LARGE)).rejects.toMatchObject({
      reason: "rate-limited",
      retryAfterSeconds: 60,
    });
  });

  it("is unverified when the route didn't recognize the app", async () => {
    stubRoute(() => Response.json({ ok: false, reason: "request-unverified" }, { status: 403 }));
    await expect(ingestPdf(LARGE)).rejects.toMatchObject({ reason: "request-unverified" });
  });
});

describe("a large file whose upload is allowed", () => {
  it("is put in the private store with the token the route gave", async () => {
    const fetchMock = stubRoute(() => Response.json({ clientToken: "vercel_blob_client_x" }));
    put.mockResolvedValue({ pathname: "stored.pdf" });
    const stored = await defaultStagingTransport.upload(
      PATH,
      new Uint8Array([1]),
      "application/pdf",
    );
    expect(stored).toBe("stored.pdf");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({
      type: "blob.generate-client-token",
      payload: { pathname: PATH, clientPayload: null, multipart: false },
    });
    expect(put).toHaveBeenCalledWith(PATH, expect.any(Blob), {
      access: "private",
      contentType: "application/pdf",
      token: "vercel_blob_client_x",
    });
  });
});
