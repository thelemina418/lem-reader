// src/ingestion/ingestCopy.ts
// Plan 16-02 Task 1 — the single home of the ingest refusal-copy map and
// the chunked base64 helper, extracted BYTE-IDENTICALLY from the original
// three-form ingest control (their home since Plan 07-06): same
// signatures, same doc comments, same string table. The 20-reason calm
// DOC-06 catalog is load-bearing product surface pinned byte-for-byte by
// tests/unit/pdf-copy.test.ts + tests/unit/epub-copy.test.ts — those tests
// changed ONLY their import path (T-16-03); the EXPECTED_* tables stayed
// untouched, so the extraction is provably behavior-neutral.
//
// Plan 16-03 deleted the original three-form control along with its
// LibraryView mount; AddDialog (Plan 16-02 Task 2) is the sole consumer
// of this pair — no fork.
import { PDF_MAX_BYTES, type IngestionFailureReason } from "./types";

/**
 * mapReasonToCopy — D7-04 honest-failure copy mapping. Every
 * IngestionFailureReason from the 20-reason catalog (07-02 + Phase 11
 * Pattern 7 + Phase 12) is mapped to a calm DOC-06 phrase. NEVER surfaces
 * internal jargon (fixture/Zod/schema/revision/enum hyphenation) — the
 * T-7-26 + T-11-04 mitigation. The phrases mirror the existing FixtureList +
 * ArticleView status-region vocabulary so the control feels native to the
 * rest of the reader.
 *
 * Exported (Phase 11 Plan 04) so tests/unit/pdf-copy.test.ts asserts the
 * five PDF entries against the EXACT 11-RESEARCH.md §Pattern 7 strings;
 * tests/unit/epub-copy.test.ts (Phase 12 Plan 03) pins the four EPUB
 * entries byte-for-byte at this same live exported surface.
 */
export function mapReasonToCopy(
  reason: IngestionFailureReason,
  retryAfterSeconds?: number,
): string {
  switch (reason) {
    case "ssrf-blocked-scheme":
    case "ssrf-blocked-private-ip":
    case "ssrf-blocked-metadata":
      return "This address points somewhere the reader can't reach.";
    case "fetch-failed":
      return "Couldn't reach this page.";
    case "response-too-large":
      return "This page is too large.";
    case "unsupported-content-type":
      return "This page isn't an article.";
    case "extraction-unsupported":
    case "round-trip-anchor-failed":
      return "Couldn't reliably read this page.";
    case "pdf-unreadable":
      return "This PDF couldn't be opened — it may be corrupt or not a PDF.";
    case "pdf-encrypted":
      return "This PDF is password-protected, so its text can't be read.";
    case "pdf-scanned":
      return "This PDF looks like scanned images rather than text. An OCR tool could convert it first.";
    case "pdf-too-large":
      return "This PDF is too long or too large to read here.";
    // Phase 12 (ING-05) — the four EPUB refusal reasons. Calm DOC-06
    // strings; pinned byte-for-byte by tests/unit/epub-copy.test.ts.
    case "epub-protected":
      return "This book is protected by DRM and cannot be added.";
    case "epub-unreadable":
      return "This file could not be read as an EPUB book.";
    case "epub-empty":
      return "No readable chapters were found in this book.";
    case "epub-too-large":
      return "This book is too large to add.";
    // Issue #39 — the four YouTube transcript refusals. Calm DOC-06 strings;
    // pinned byte-for-byte by tests/unit/youtube-copy.test.ts.
    case "youtube-no-captions":
      return "This video has no captions, so there is no transcript to read.";
    case "youtube-unavailable-private":
      return "This video is unavailable — it may be private or removed.";
    case "youtube-age-gated":
      return "This video is age-restricted, so its transcript can't be fetched.";
    case "youtube-bot-check":
      return "YouTube is asking for extra verification, so this video can't be added right now.";
    // Issue #121 — the feed candidate refusal. Calm DOC-06 string; pinned
    // byte-for-byte by tests/unit/feed-copy.test.ts. The Discover surface
    // maps this through mapFeedReasonToCopy below, which re-words the
    // page-shaped generic phrases for the feed context (one catalog, one
    // per-surface voice — no second reason enum).
    case "feed-unreadable":
      return "This feed couldn't be read — it may be malformed or not a feed.";
    // Issue #157 — the /api/ingest abuse guard. Pinned byte-for-byte by
    // tests/unit/ingest-guard-copy.test.ts; each says when to try again.
    case "rate-limited":
      return `You've added a lot in a short time. Try again in ${retryWait(retryAfterSeconds)}.`;
    case "request-unverified":
      return "Keepbook couldn't confirm this request came from the app. Reload Keepbook, then try again.";
    case "already-in-library":
      return "Already in your library.";
    case "server-error":
    default:
      return "Something went wrong. Try again.";
  }
}

/** Issue #159 — the Add dialog's offline sentence. The installed app opens
 * offline (service worker), but ingest always needs the network. */
export const OFFLINE_ADD_COPY =
  "You're offline. Adding an article needs a connection; your library and saved articles still open.";

/**
 * addRefusalCopy — the Add dialog's refusal phrase (issue #159). A request
 * that never reached the server while the browser reports no network
 * ("fetch-failed", or the "server-error" catch-all a raw fetch rejection
 * becomes) says the reader is offline. Every other reason — and every
 * reason while online — keeps its mapReasonToCopy phrase.
 */
export function addRefusalCopy(
  reason: IngestionFailureReason,
  online: boolean,
  retryAfterSeconds?: number,
): string {
  if (!online && (reason === "server-error" || reason === "fetch-failed")) {
    return OFFLINE_ADD_COPY;
  }
  return mapReasonToCopy(reason, retryAfterSeconds);
}

/**
 * retryWait — a rate-limit wait as a reader says it (issue #157): up to a
 * minute is "a minute", then whole minutes rounded up, then whole hours. No
 * wait from the server reads as "a few minutes".
 */
function retryWait(seconds: number | undefined): string {
  if (seconds === undefined) return "a few minutes";
  if (seconds <= 60) return "a minute";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
}

/**
 * STORAGE_SAVE_FAILED_COPY — issue #250: the browser's storage refused a
 * library save. Error copy, not a refusal: it names the app's own failure,
 * says nothing was added, and gives a next step other than trying again.
 * Every surface that adds to the library shows this one sentence pair.
 */
export const STORAGE_SAVE_FAILED_COPY =
  "Keepbook couldn't save this in this browser's storage, so nothing was added. Freeing up space or using another browser may help.";

/**
 * mapFeedReasonToCopy — the Discover surface's feed-aware copy mapping
 * (issue #121). Delegates EVERY cataloged reason to mapReasonToCopy except
 * the ones whose shipped phrases assume an article page or an add:
 * a feed candidate refused for content-type, size, or reachability gets the
 * same calm voice pointed at the feed. Everything else (SSRF blocks,
 * already-in-library, server-error) is already feed-neutral.
 */
export function mapFeedReasonToCopy(
  reason: IngestionFailureReason,
  retryAfterSeconds?: number,
): string {
  switch (reason) {
    // Review P2 — feed lookups have their own allowance (they never spend
    // the reader's adds), so the copy is about feeds; it still says when.
    case "rate-limited":
      return `Feeds have been checked a lot in a short time. Try again in ${retryWait(retryAfterSeconds)}.`;
    case "unsupported-content-type":
      return "This address isn't an RSS or Atom feed.";
    case "response-too-large":
      return "This feed is too large.";
    case "fetch-failed":
      return "Couldn't reach this feed.";
    default:
      return mapReasonToCopy(reason);
  }
}

const MB = 1024 * 1024;

/**
 * pdfTooLargeDetail — issue #235 (ADR 0028): the detail line every PDF
 * byte-cap check gives with `pdf-too-large`, in the shape of the page cap's
 * ("This PDF has N pages; the limit is 1500."). Sizes round to whole MB; a
 * size that would round to the limit shows one decimal (never below the
 * limit + 0.1), so an over-cap file never reads as "100 MB; the limit is 100 MB".
 */
export function pdfTooLargeDetail(byteLength: number): string {
  return `This PDF is ${pdfSizeMb(byteLength)}; the limit is ${pdfSizeMb(PDF_MAX_BYTES)}.`;
}

/** A PDF's size for reader copy, by the pdfTooLargeDetail rounding rule. */
export function pdfSizeMb(byteLength: number): string {
  const limit = Math.round(PDF_MAX_BYTES / MB);
  const whole = Math.round(byteLength / MB);
  const size =
    whole === limit && byteLength > PDF_MAX_BYTES
      ? Math.max(Math.round((byteLength / MB) * 10) / 10, limit + 0.1).toFixed(1)
      : String(whole);
  return `${size} MB`;
}

/** The `pdf-too-large` refusal copy followed by its size detail. */
export function pdfTooLargeCopy(byteLength: number): string {
  return `${mapReasonToCopy("pdf-too-large")} ${pdfTooLargeDetail(byteLength)}`;
}

/** A refusal's copy, followed by its detail line when it carries one. */
export function ingestionRefusalCopy(refusal: {
  reason: IngestionFailureReason;
  detail?: string;
  retryAfterSeconds?: number | undefined;
}): string {
  const copy = mapReasonToCopy(refusal.reason, refusal.retryAfterSeconds);
  return refusal.detail !== undefined ? `${copy} ${refusal.detail}` : copy;
}

/**
 * bytesToBase64 — binary→base64 for the PDF upload arm (ING-04). Converts
 * in 0x8000-element chunks (String.fromCharCode spread + btoa) so a
 * multi-MB PDF never hits the Function.prototype.apply / spread
 * call-stack limit — a one-shot String.fromCharCode(...bytes) on a 10MB
 * file throws RangeError. The server decodes the base64 back to bytes and
 * runs pdfToBlocks (server-only; unpdf never crosses into this bundle —
 * Pitfall 12).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK_SIZE = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * skippedChaptersCopy — the D12-11 honest skipped-chapter disclosure
 * sentence, the ONE copy home for the byte-stable pair the BookRow renders
 * durably and the issue-#163 quiet-save confirmation appends. Zero means
 * silence is the caller's contract (the all-chapters-admitted state —
 * never a placeholder); a positive count picks the grammatical arm.
 * Pinned byte-for-byte by the component + e2e suites (the DOC-06
 * load-bearing-copy discipline).
 */
export function skippedChaptersCopy(skippedChapterCount: number): string {
  return skippedChapterCount === 1
    ? "1 chapter could not be read."
    : `${skippedChapterCount} chapters could not be read.`;
}

/**
 * base64ToBytes — the decode sibling of bytesToBase64, for the Phase 20
 * asset response envelope (20-02 Task 3). atob returns the full binary
 * string C++-side (no spread, no apply — the encode-side stack limit does
 * not apply), and the fill loop walks 0x8000-char chunks mirroring the
 * encoder's shape so the pair reads as one discipline. The result is
 * ArrayBuffer-backed (sha256Hex's Uint8Array<ArrayBuffer> contract).
 */
export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  const CHUNK_SIZE = 0x8000;
  for (let start = 0; start < binary.length; start += CHUNK_SIZE) {
    const end = Math.min(start + CHUNK_SIZE, binary.length);
    for (let i = start; i < end; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  }
  return bytes;
}
