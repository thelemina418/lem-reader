// src/persistence/keptFilesStore.ts
// Issue #234 (ADR 0027, CONTEXT.md "Printed pages") — the persistence seam
// for kept PDF files. Keepbook keeps a PDF ONLY while the reader has
// Printed pages turned on for it: one row per owning article (ownerId = the
// article id) or PDF book (ownerId = the book id). Turning Printed pages
// off deletes the row; removing the owner deletes it in the same
// transaction (LibrarySource.remove / booksStore.removeBook).
//
// Contracts (the assetsStore conventions):
//   1. Zod-at-boundary on every read: a row that does not parse is dropped
//      calmly, never coerced — the reader then sees the "file is not on
//      this device" state and can choose the file again.
//   2. A kept file is always the file its text came from: `fingerprint`
//      is the source fingerprint saved at add time, and every write path
//      checks the bytes against it first (pdfFingerprint below — the same
//      hash the server stamps as originalHtmlHash).
//   3. Rows are built (Blob constructed, keptAt stamped) BEFORE any
//      transaction opens — the closure stays a pure put/delete sequence.
import { z } from "zod";
import { db } from "./db";
import type { KeptFileRecordRow } from "./db";
import type { Book, CanonicalArticle } from "../content/schema";
import { bytesToBase64 } from "../ingestion/ingestCopy";
import { sha256Hex } from "../portability/manifest";

/** The Zod twin of KeptFileRecordRow (db.ts). */
export const KeptFileRecordSchema = z.object({
  ownerId: z.string().regex(/^[a-z0-9-]+$/),
  contentType: z.literal("application/pdf"),
  fingerprint: z.string().min(1),
  byteLength: z.number().int().min(1),
  data: z.instanceof(Blob),
  keptAt: z.string().datetime(),
});

/**
 * pdfFingerprint — the source fingerprint of PDF bytes, exactly as server
 * ingest stamps it (`originalHtmlHash` for a PDF is "sha256:" + the hex
 * SHA-256 of the base64 the client uploads — server/ingest.ts hashes
 * `sourceBytes`, the base64 channel). The same chunked encoder the upload
 * uses, so a picked file and its saved article agree byte for byte.
 */
export async function pdfFingerprint(bytes: Uint8Array): Promise<string> {
  const b64 = bytesToBase64(bytes);
  return "sha256:" + (await sha256Hex(new TextEncoder().encode(b64)));
}

/** The fingerprint a kept file must match: its owner's saved source
 * fingerprint (an article's originalHtmlHash, a book's originalFileHash). */
export function sourceFingerprintOf(owner: CanonicalArticle | Book): string {
  return "originalFileHash" in owner
    ? owner.originalFileHash
    : (owner.ingestionMeta?.originalHtmlHash ?? owner.provenance.originalHtmlHash);
}

/** Build a row for `bytes` (outside any transaction). */
export function keptFileRow(
  ownerId: string,
  fingerprint: string,
  bytes: Uint8Array,
): KeptFileRecordRow {
  return {
    ownerId,
    contentType: "application/pdf",
    fingerprint,
    byteLength: bytes.byteLength,
    data: new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    keptAt: new Date().toISOString(),
  };
}

/** The kept file of one article or book, or null (none kept on this
 * device, or a row that failed validation). Never throws. */
export async function getKeptFile(ownerId: string): Promise<KeptFileRecordRow | null> {
  try {
    const row = await db.keptFiles.get(ownerId);
    if (!row) return null;
    const parsed = KeptFileRecordSchema.safeParse(row);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Every kept file (the export side). Rows that fail validation are
 * dropped, as loadAllAssets drops a corrupt asset: one bad row must not
 * block the reader's export. */
export async function loadAllKeptFiles(): Promise<KeptFileRecordRow[]> {
  const rows = await db.keptFiles.toArray();
  const valid: KeptFileRecordRow[] = [];
  for (const row of rows) {
    const parsed = KeptFileRecordSchema.safeParse(row);
    if (parsed.success) valid.push(parsed.data);
    // else: dropped — the article then says its file is not on this device.
  }
  return valid;
}
