// @vitest-environment node — @vercel/blob signs client tokens with Node crypto, which jsdom shadows.
// tests/unit/server/staged-upload.spec.ts — ADR 0026 staged uploads, server
// side: the pathname/format guard, the streaming byte cap, delete-always,
// the token policy, the shared adapter's staged arm, and the Vercel token
// route's own guards. The object store is an in-memory fake; the
// orchestrator is mocked (the pipeline itself is covered by ingest-pdf).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../server/ingest", () => ({ ingest: vi.fn() }));

import { ingest } from "../../../server/ingest";
import { capResponseSize, handleIngestBody } from "../../../server/ingestAdapter";
import { IngestionError } from "../../../server/errors";
import {
  resolveStagedUpload,
  stagedUploadTokenPolicy,
  type StagedUploadStore,
} from "../../../server/stagedUpload";
import { EPUB_MAX_BYTES, PDF_MAX_BYTES } from "../../../src/ingestion/types";
import uploadRoute from "../../../api-src/ingest-upload";
import { UPLOAD_RATE_LIMITS } from "../../../server/ingestGuard";

const ingestMock = vi.mocked(ingest);
const PDF_PATH = "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455-Xy7AbC.pdf";
const EPUB_PATH = "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455-Xy7AbC.epub";

function streamOf(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function fakeStore(objects: Record<string, Uint8Array[]>) {
  const deleted: string[] = [];
  const read = vi.fn(async (pathname: string) => {
    const chunks = objects[pathname];
    return chunks ? streamOf(...chunks) : null;
  });
  const store: StagedUploadStore = {
    read,
    delete: vi.fn(async (pathname: string) => {
      deleted.push(pathname);
    }),
  };
  return { store, deleted, read };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof IngestionError) return err.reason;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("resolveStagedUpload", () => {
  it("reads a staged PDF back as bytes for the pipeline and deletes it", async () => {
    const { store, deleted } = fakeStore({
      [PDF_PATH]: [new Uint8Array([37, 80]), new Uint8Array([68, 70])],
    });
    const request = await resolveStagedUpload(
      { staged: { format: "pdf", pathname: PDF_PATH }, filename: "book.pdf" },
      store,
    );
    expect(request).toEqual({ pdfBytes: new Uint8Array([37, 80, 68, 70]), filename: "book.pdf" });
    expect(deleted).toEqual([PDF_PATH]);
  });

  it("reads a staged EPUB back as bytes for the pipeline", async () => {
    const { store } = fakeStore({ [EPUB_PATH]: [new Uint8Array([80, 75])] });
    const request = await resolveStagedUpload(
      { staged: { format: "epub", pathname: EPUB_PATH } },
      store,
    );
    expect(request).toEqual({ epubBytes: new Uint8Array([80, 75]) });
  });

  // Issue #235 — a staged upload is never re-encoded to base64: the joined
  // bytes go straight to the pipeline (ADR 0028's memory budget).
  it("never produces a base64 string of the file", async () => {
    const toString = vi.spyOn(Buffer.prototype, "toString");
    try {
      const { store } = fakeStore({ [PDF_PATH]: [new Uint8Array(4096).fill(7)] });
      await resolveStagedUpload({ staged: { format: "pdf", pathname: PDF_PATH } }, store);
      expect(toString.mock.calls.some(([encoding]) => encoding === "base64")).toBe(false);
    } finally {
      toString.mockRestore();
    }
  });

  it("accepts a 60 MB PDF and refuses one just over 100 MB", async () => {
    const MB = 1024 * 1024;
    const sixty = fakeStore({ [PDF_PATH]: [new Uint8Array(60 * MB)] });
    const accepted = await resolveStagedUpload(
      { staged: { format: "pdf", pathname: PDF_PATH } },
      sixty.store,
    );
    expect("pdfBytes" in accepted && accepted.pdfBytes.byteLength).toBe(60 * MB);

    const over = fakeStore({ [PDF_PATH]: [new Uint8Array(100 * MB), new Uint8Array(1)] });
    const refusal = await resolveStagedUpload(
      { staged: { format: "pdf", pathname: PDF_PATH } },
      over.store,
    ).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(IngestionError);
    expect((refusal as IngestionError).reason).toBe("pdf-too-large");
  });

  it("refuses an object over the format's cap while streaming, and still deletes it", async () => {
    const { store, deleted } = fakeStore({
      [PDF_PATH]: [new Uint8Array(PDF_MAX_BYTES), new Uint8Array(1)],
    });
    expect(
      await reasonOf(resolveStagedUpload({ staged: { format: "pdf", pathname: PDF_PATH } }, store)),
    ).toBe("pdf-too-large");
    expect(deleted).toEqual([PDF_PATH]);

    const epub = fakeStore({ [EPUB_PATH]: [new Uint8Array(EPUB_MAX_BYTES + 1)] });
    expect(
      await reasonOf(
        resolveStagedUpload({ staged: { format: "epub", pathname: EPUB_PATH } }, epub.store),
      ),
    ).toBe("epub-too-large");
  });

  it("refuses a missing object as server-error", async () => {
    const { store, deleted } = fakeStore({});
    expect(
      await reasonOf(resolveStagedUpload({ staged: { format: "pdf", pathname: PDF_PATH } }, store)),
    ).toBe("server-error");
    expect(deleted).toEqual([PDF_PATH]);
  });

  it("never touches the store for a pathname outside the staging prefix or a mismatched format", async () => {
    const { store, read } = fakeStore({});
    for (const staged of [
      { format: "pdf", pathname: "ingest-uploads/../secrets.pdf" },
      { format: "pdf", pathname: "other/0b8f3c1e-1234-4abc.pdf" },
      { format: "pdf", pathname: "https://evil.example/ingest-uploads/x.pdf" },
      { format: "epub", pathname: PDF_PATH },
      { format: "pdf", pathname: PDF_PATH, url: "https://evil.example" },
    ]) {
      expect(await reasonOf(resolveStagedUpload({ staged }, store))).toBe("server-error");
    }
    expect(read).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  it("tolerates a failed delete (the upload's TTL removes the object)", async () => {
    const { store } = fakeStore({ [PDF_PATH]: [new Uint8Array([1])] });
    store.delete = vi.fn(async () => {
      throw new Error("store unavailable");
    });
    await expect(
      resolveStagedUpload({ staged: { format: "pdf", pathname: PDF_PATH } }, store),
    ).resolves.toEqual({ pdfBytes: new Uint8Array([1]) });
  });
});

describe("stagedUploadTokenPolicy", () => {
  it("limits each format to its media type and byte cap", () => {
    expect(
      stagedUploadTokenPolicy("ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.pdf"),
    ).toEqual({ allowedContentTypes: ["application/pdf"], maximumSizeInBytes: PDF_MAX_BYTES });
    expect(
      stagedUploadTokenPolicy("ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.epub"),
    ).toEqual({
      allowedContentTypes: ["application/epub+zip"],
      maximumSizeInBytes: EPUB_MAX_BYTES,
    });
  });

  it("signs a 60 MB PDF and nothing over 100 MB (issue #235)", () => {
    const policy = stagedUploadTokenPolicy(
      "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.pdf",
    );
    expect(policy.maximumSizeInBytes).toBe(100 * 1024 * 1024);
    expect(60 * 1024 * 1024).toBeLessThanOrEqual(policy.maximumSizeInBytes);
  });

  it("refuses to sign any other pathname", () => {
    expect(() => stagedUploadTokenPolicy("avatars/me.png")).toThrow();
    expect(() => stagedUploadTokenPolicy("ingest-uploads/x.pdf")).toThrow();
  });
});

describe("handleIngestBody — staged arm", () => {
  beforeEach(() => ingestMock.mockReset());

  it("hands the orchestrator the read-back request", async () => {
    ingestMock.mockResolvedValue({ ok: false, reason: "pdf-scanned" });
    const { store } = fakeStore({ [PDF_PATH]: [new Uint8Array([1, 2, 3])] });
    const result = await handleIngestBody(
      { staged: { format: "pdf", pathname: PDF_PATH }, filename: "b.pdf" },
      {},
      store,
    );
    expect(ingestMock).toHaveBeenCalledWith(
      { pdfBytes: new Uint8Array([1, 2, 3]), filename: "b.pdf" },
      {},
    );
    expect(result).toEqual({ status: 400, body: { ok: false, reason: "pdf-scanned" } });
  });

  it("refuses a staged body as server-error on a host without a store", async () => {
    const result = await handleIngestBody({ staged: { format: "pdf", pathname: PDF_PATH } });
    expect(result).toEqual({ status: 400, body: { ok: false, reason: "server-error" } });
    expect(ingestMock).not.toHaveBeenCalled();
  });

  it("surfaces the typed refusal from the staged read", async () => {
    const { store } = fakeStore({ [PDF_PATH]: [new Uint8Array(PDF_MAX_BYTES + 1)] });
    const result = await handleIngestBody(
      { staged: { format: "pdf", pathname: PDF_PATH } },
      {},
      store,
    );
    expect(result).toEqual({ status: 400, body: { ok: false, reason: "pdf-too-large" } });
    expect(ingestMock).not.toHaveBeenCalled();
  });
});

describe("api-src/ingest-upload — the token route", () => {
  const TOKEN = `vercel_blob_rw_teststore_${"a".repeat(30)}`;
  const tokenRequest = (
    pathname: string,
    type = "blob.generate-client-token",
    headers: Record<string, string> = {},
  ) =>
    new Request("https://reader.example/api/ingest-upload", {
      method: "POST",
      headers: { origin: "https://reader.example", "x-real-ip": "203.0.113.7", ...headers },
      body: JSON.stringify({ type, payload: { pathname, multipart: false, clientPayload: null } }),
    });

  beforeEach(() => vi.unstubAllEnvs());

  it("reports staging unavailable, and signs nothing, without a Blob store", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const get = await uploadRoute.fetch(new Request("https://reader.example/api/ingest-upload"));
    expect(await get.json()).toEqual({ staging: false });
    const post = await uploadRoute.fetch(tokenRequest(PDF_PATH));
    expect(post.status).toBe(404);
  });

  it("signs a token for a staged pathname when a Blob store is connected", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
    const get = await uploadRoute.fetch(new Request("https://reader.example/api/ingest-upload"));
    expect(await get.json()).toEqual({ staging: true });
    const post = await uploadRoute.fetch(
      tokenRequest("ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455.pdf"),
    );
    expect(post.status).toBe(200);
    const body = (await post.json()) as { type: string; clientToken: string };
    expect(body.type).toBe("blob.generate-client-token");
    expect(body.clientToken).toMatch(/^vercel_blob_client_teststore_/);
  });

  it("signs nothing for another site or a script (issue #157)", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
    const post = await uploadRoute.fetch(
      tokenRequest(PDF_PATH, undefined, { origin: "https://evil.example" }),
    );
    expect(post.status).toBe(403);
    expect(await post.json()).toEqual({ ok: false, reason: "request-unverified" });
  });

  it("stops signing for a client over the upload limit, and says when to retry", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
    const ask = () =>
      uploadRoute.fetch(tokenRequest(PDF_PATH, undefined, { "x-real-ip": "203.0.113.99" }));
    for (let i = 0; i < UPLOAD_RATE_LIMITS[0]!.limit; i += 1) {
      expect((await ask()).status).toBe(200);
    }
    const refused = await ask();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ ok: false, reason: "rate-limited" });
    // Another reader is unaffected.
    expect((await uploadRoute.fetch(tokenRequest(PDF_PATH))).status).toBe(200);
  });

  it("refuses other pathnames and every non-token event", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
    expect((await uploadRoute.fetch(tokenRequest("avatars/me.png"))).status).toBe(400);
    expect((await uploadRoute.fetch(tokenRequest(PDF_PATH, "blob.upload-completed"))).status).toBe(
      400,
    );
  });
});

describe("capResponseSize — the host's response cap", () => {
  const ok = { status: 200, body: { ok: false, reason: "pdf-scanned" } } as const;

  it("passes a result under the cap through, serialized once", () => {
    expect(capResponseSize({ pdf: "AA==" }, ok, 1_000)).toEqual({
      status: 200,
      json: JSON.stringify(ok.body),
    });
  });

  it("refuses an oversized result with the request's own size reason", () => {
    const refusal = (body: unknown) => JSON.parse(capResponseSize(body, ok, 10).json).reason;
    expect(capResponseSize({ pdf: "AA==" }, ok, 10).status).toBe(400);
    expect(refusal({ pdf: "AA==" })).toBe("pdf-too-large");
    expect(refusal({ epub: "AA==" })).toBe("epub-too-large");
    expect(refusal({ staged: { format: "epub", pathname: EPUB_PATH } })).toBe("epub-too-large");
    expect(refusal({ url: "https://example.com" })).toBe("response-too-large");
  });
});
