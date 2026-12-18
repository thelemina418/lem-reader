// server/stagedUpload.ts — staged uploads for large PDF/EPUB files (ADR 0026).
//
// Production's host refuses a request body over 4.5MB before our code runs,
// so a large file is uploaded by the browser to a private, short-lived object
// store and /api/ingest receives only `{ staged: { format, pathname } }`.
// This module turns that request back into the ordinary `{ pdf | epub }`
// request the orchestrator already handles, so the pipeline, its caps, and
// its refusals are the same for every file, however it arrived.
//
// Platform-agnostic (D7-05): the object store is injected. The Vercel
// adapter (api-src/) wires @vercel/blob; tests pass an in-memory store.
//
// Guarantees:
//   - Only a pathname matching STAGED_UPLOAD_PATHNAME is ever read or
//     deleted, and its extension must match the declared format. The server
//     never fetches a client-supplied URL (SSRF stays closed).
//   - The read is capped at the format's decoded-byte cap while streaming;
//     an over-cap object refuses with the format's `*-too-large` reason.
//   - The staged object is deleted once read, whatever the outcome. The
//     upload token also sets a one-day TTL, so an object a failed request
//     never reaches still expires on its own.
import { IngestionError } from "./errors";
import {
  EPUB_MAX_BYTES,
  PDF_MAX_BYTES,
  StagedUploadRequestSchema,
  STAGED_UPLOAD_PATHNAME,
  type IngestionFailureReason,
} from "../src/ingestion/types";

/** The two operations the ingest route needs from the object store. */
export interface StagedUploadStore {
  /** The object's bytes as a stream, or null when it does not exist. */
  read(pathname: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(pathname: string): Promise<void>;
}

/** The media types a staged upload may declare, per format. */
export const STAGED_CONTENT_TYPES = {
  pdf: ["application/pdf"],
  epub: ["application/epub+zip"],
} as const;

const MAX_BYTES = { pdf: PDF_MAX_BYTES, epub: EPUB_MAX_BYTES } as const;
const TOO_LARGE = { pdf: "pdf-too-large", epub: "epub-too-large" } as const;

/** True when the body claims to be a staged upload (shape-checked later). */
export function isStagedUploadBody(body: unknown): boolean {
  return typeof body === "object" && body !== null && !Array.isArray(body) && "staged" in body;
}

/** The format a staged pathname may hold, or null when it is not one. */
function formatOfPathname(pathname: string): "pdf" | "epub" | null {
  const match = STAGED_UPLOAD_PATHNAME.exec(pathname);
  return match ? (match[1] as "pdf" | "epub") : null;
}

/**
 * The upload-token policy for a requested pathname: which media types and how
 * many bytes it may hold. Throws when the pathname is not a staged pathname,
 * so the token route never signs an upload anywhere else in the store.
 */
export function stagedUploadTokenPolicy(pathname: string): {
  allowedContentTypes: string[];
  maximumSizeInBytes: number;
} {
  const format = formatOfPathname(pathname);
  if (format === null) throw new Error("Not a staged-upload pathname.");
  return {
    allowedContentTypes: [...STAGED_CONTENT_TYPES[format]],
    maximumSizeInBytes: MAX_BYTES[format],
  };
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  tooLarge: IngestionFailureReason,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new IngestionError(tooLarge);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * resolveStagedUpload — read a staged upload and return the ordinary
 * `{ pdf | epub, filename? }` request for the orchestrator. Deletes the
 * staged object whether or not the read succeeds. Throws IngestionError:
 * `server-error` for a malformed request or a missing object, the format's
 * `*-too-large` reason for an object over the format's cap.
 */
export async function resolveStagedUpload(
  body: unknown,
  store: StagedUploadStore,
): Promise<{ pdf: string; filename?: string } | { epub: string; filename?: string }> {
  const parsed = StagedUploadRequestSchema.safeParse(body);
  if (!parsed.success) throw new IngestionError("server-error");
  const { staged, filename } = parsed.data;
  if (formatOfPathname(staged.pathname) !== staged.format) {
    throw new IngestionError("server-error");
  }

  let bytes: Uint8Array;
  try {
    const stream = await store.read(staged.pathname);
    if (stream === null) throw new IngestionError("server-error");
    bytes = await readCapped(stream, MAX_BYTES[staged.format], TOO_LARGE[staged.format]);
  } finally {
    // Best effort: a failed delete must not fail the reader's ingest — the
    // upload's one-day TTL removes the object anyway.
    await store.delete(staged.pathname).catch(() => undefined);
  }

  const encoded = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  const name = filename !== undefined ? { filename } : {};
  return staged.format === "pdf" ? { pdf: encoded, ...name } : { epub: encoded, ...name };
}
