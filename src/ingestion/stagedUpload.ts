// src/ingestion/stagedUpload.ts — choose how a PDF/EPUB reaches /api/ingest
// (ADR 0026).
//
// A file whose base64-in-JSON body fits under DIRECT_UPLOAD_MAX_BODY_CHARS is
// posted directly, exactly as before. A larger one would be refused by the
// production host's 4.5MB request cap, so when the deployment says staging is
// available (GET /api/ingest-upload → { staging: true }) the browser uploads
// the bytes to the private staging store and posts only
// `{ staged: { format, pathname } }`. Where staging is not offered (the dev
// server, a deployment without a Blob store) the body is posted directly —
// the dev middleware accepts files up to the decoded-byte caps.
//
// The upload is the one cross-origin request ingestion makes: the browser
// PUTs to the Blob API with a token the same-origin token route signed for
// this one pathname, media type, and size cap.
import { base64ToBytes } from "./ingestCopy";
import {
  DIRECT_UPLOAD_MAX_BODY_CHARS,
  STAGED_UPLOAD_PREFIX,
  type StagedUploadRequest,
} from "./types";

export type BinaryFormat = "pdf" | "epub";

export type BinaryIngestBody =
  { pdf: string; filename?: string } | { epub: string; filename?: string } | StagedUploadRequest;

const CONTENT_TYPE: Record<BinaryFormat, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
};

/** Room for the JSON envelope around the base64 payload. */
const ENVELOPE_CHARS = 1024;

/** The seams the body builder reaches outside itself through (tests swap them). */
export interface StagingTransport {
  stagingAvailable(): Promise<boolean>;
  upload(pathname: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<string>;
  newId(): string;
}

/** Whether this deployment stages large uploads. Anything but an explicit
 * `{ staging: true }` JSON answer (the dev server's SPA fallback HTML, a 404,
 * a network failure) means no. */
async function stagingAvailable(): Promise<boolean> {
  try {
    const res = await fetch("/api/ingest-upload", { headers: { Accept: "application/json" } });
    if (!res.ok) return false;
    const json: unknown = await res.json();
    return (
      typeof json === "object" && json !== null && (json as { staging?: unknown }).staging === true
    );
  } catch {
    return false;
  }
}

/** The token route refused the upload (issue #157); IngestionClient turns it
 * into the same calm copy as a refusal from /api/ingest. */
export class StagedUploadRefusal extends Error {
  readonly reason: "rate-limited" | "request-unverified";
  readonly retryAfterSeconds: unknown;

  constructor(reason: "rate-limited" | "request-unverified", retryAfterSeconds?: unknown) {
    super(reason);
    this.name = "StagedUploadRefusal";
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Ask the token route for one upload token. The Blob client's own `upload`
 * does this too, but drops a refusal's reason and wait, so the request is made
 * here (the same `handleUpload` protocol) and the token is passed to `put`. */
async function requestUploadToken(pathname: string): Promise<string> {
  const res = await fetch("/api/ingest-upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "blob.generate-client-token",
      payload: { pathname, clientPayload: null, multipart: false },
    }),
  });
  const json: unknown = await res.json().catch(() => null);
  const fields = (typeof json === "object" && json !== null ? json : {}) as {
    clientToken?: unknown;
    retryAfterSeconds?: unknown;
  };
  if (res.status === 429) {
    const header = Number(res.headers.get("retry-after") ?? Number.NaN);
    throw new StagedUploadRefusal("rate-limited", fields.retryAfterSeconds ?? header);
  }
  if (res.status === 403) throw new StagedUploadRefusal("request-unverified");
  if (!res.ok || typeof fields.clientToken !== "string") {
    throw new Error("No upload token was given.");
  }
  return fields.clientToken;
}

/** Upload the bytes to the staging store; resolves to the stored pathname
 * (the store appends a random suffix). The Blob client loads on demand —
 * only readers adding a large file pay for it. */
async function upload(
  pathname: string,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
): Promise<string> {
  const token = await requestUploadToken(pathname);
  const { put } = await import("@vercel/blob/client");
  const result = await put(pathname, new Blob([bytes], { type: contentType }), {
    access: "private",
    contentType,
    token,
  });
  return result.pathname;
}

export const defaultStagingTransport: StagingTransport = {
  stagingAvailable,
  upload,
  newId: () => crypto.randomUUID(),
};

/**
 * binaryIngestBody — the /api/ingest body for a base64-encoded PDF/EPUB:
 * direct when it fits, staged when it does not and staging is available,
 * direct otherwise. Staging failures propagate (the caller's catch-all shows
 * the calm server-error copy).
 */
export async function binaryIngestBody(
  format: BinaryFormat,
  base64: string,
  filename?: string,
  transport: StagingTransport = defaultStagingTransport,
): Promise<BinaryIngestBody> {
  const name = filename !== undefined ? { filename } : {};
  const direct: BinaryIngestBody =
    format === "pdf" ? { pdf: base64, ...name } : { epub: base64, ...name };
  // JSON escaping can grow a filename up to 6x (\uXXXX); count the worst case.
  const bodyChars = base64.length + (filename?.length ?? 0) * 6 + ENVELOPE_CHARS;
  if (bodyChars <= DIRECT_UPLOAD_MAX_BODY_CHARS) return direct;
  if (!(await transport.stagingAvailable())) return direct;

  const pathname = await transport.upload(
    `${STAGED_UPLOAD_PREFIX}${transport.newId()}.${format}`,
    base64ToBytes(base64),
    CONTENT_TYPE[format],
  );
  return { staged: { format, pathname }, ...name };
}
