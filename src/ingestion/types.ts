// src/ingestion/types.ts
// Phase 7 — client-side ingestion request/response envelope schemas. The
// server-side `/server/ingest.ts` orchestrator returns the response envelope;
// the client (`src/ingestion/IngestionClient.ts`, lands in 07-06) re-validates
// it through these schemas (Zod-at-boundary on the network read — STATE-04
// defense-in-depth). `IngestionFailureReasonEnum` is the canonical catalog of
// reasons surfaced via the `.status` live region (D7-04 — calm DOC-06 voice).
//
// Single source of truth: `ArticleSchema` + `IngestionMetaSchema` +
// `httpUrl` live in `src/content/schema.ts` and are re-used here, NOT
// re-declared (mirrors the v1.0 convention — schemas are authoritative).
import { z } from "zod";
import {
  ArticleSchema,
  BookSchema,
  FeedItemPreviewSchema,
  MAX_FEED_ITEMS,
  MAX_FEED_TEXT_CHARS,
  UnplacedOutlineEntrySchema,
  httpUrl,
} from "../content/schema";

/**
 * MAX_PREFERRED_LANGUAGES — the count cap for the url variant's optional
 * `preferredLanguages` list (issue #59; decisions #56/#57). Browsers bound
 * `navigator.languages` to a handful of entries; 10 covers every real
 * browser list with headroom. Lives HERE (not /server) because the client
 * `browserPreferredLanguages` must slice to the SAME cap before posting —
 * a long browser list must degrade to a shorter preference, never a refused
 * import (the /src→/server import direction is forbidden).
 */
export const MAX_PREFERRED_LANGUAGES = 10;

/**
 * MAX_LANGUAGE_TAG_LENGTH — the per-tag length cap for `preferredLanguages`.
 * RFC 5646 §2.1.1 bounds a legal BCP-47 tag at 35 characters, so anything
 * longer cannot be a language tag (the DoS-shape guard of the limits
 * conventions — the tags are matched, never persisted).
 */
export const MAX_LANGUAGE_TAG_LENGTH = 35;

/**
 * MAX_PASTED_TRANSCRIPT_CHARS — the text cap for the transcript-paste
 * fallback variant (the youtube-bot-check companion). A 3-hour video's
 * transcript panel copy is ~40k characters; 500k leaves two orders of
 * magnitude of headroom while bounding DoS amplification (the
 * PDF_MAX_BYTES philosophy). Lives HERE so the client dialog can refuse
 * oversize pastes BEFORE any network cost (the T-16-05 earliest-enforcement
 * pattern) and the server re-checks after Zod parse (defense-in-depth).
 */
export const MAX_PASTED_TRANSCRIPT_CHARS = 500_000;

/** IngestionRequest — D7-03 input-source-agnostic envelope. Exactly one of
 * {url} | {html} | {markdown}. The url variant is httpUrl-refined (single
 * source of truth with Provenance.sourceUrl / IngestionMeta.sourceUrl); the
 * html variant requires `.min(1)` so an empty paste is rejected at the
 * boundary (D7-03). The Phase 8 markdown variant (D8-16 + D8-17) carries the
 * raw `.md` source plus an optional `filename` hint — the server uses the
 * filename ONLY for the title fallback chain (D8-17); it does NOT affect the
 * article id (D8-18 — id is content-hash, not filename-hash). */
export const IngestionRequestSchema = z.union([
  z.object({
    url: httpUrl,
    // Issue #59 (decisions #56/#57) — the reader's ordered browser language
    // list (`navigator.languages`), sent with the YouTube-URL import so the
    // server's caption-track selection prefers the reader's language. No new
    // setting, no per-import picker (decision #56). "BCP-47-ish" by design:
    // only the count/length caps below are enforced — a tag the matcher can't
    // match simply matches nothing. The FIELD-LEVEL `.catch(undefined)` is the
    // honesty-preserving degrade: absent, empty, malformed, or oversized the
    // request ALWAYS parses and selection falls back to today's rule — the
    // import can never be broken by its own preference hint (no silent
    // garbage: nothing invalid is ever applied or persisted).
    preferredLanguages: z
      .array(z.string().min(1).max(MAX_LANGUAGE_TAG_LENGTH))
      .max(MAX_PREFERRED_LANGUAGES)
      .optional()
      .catch(undefined),
  }),
  z.object({ html: z.string().min(1) }),
  // Phase 8 ING-03 + D8-17 — markdown upload with optional filename channel.
  z.object({
    markdown: z.string().min(1),
    filename: z.string().optional(),
  }),
  // Phase 11 ING-04 + D11 — PDF upload, base64-in-JSON (keeps middleware body
  // path byte-identical). The server decodes and runs pdfToBlocks; the client
  // encodes with FileReader.readAsArrayBuffer → base64. `filename` mirrors the
  // markdown variant: a title-fallback hint only, never part of the article id.
  z.object({
    pdf: z.string().base64().min(1),
    filename: z.string().optional(),
  }),
  // Phase 12 ING-05 + D12 — EPUB upload, base64-in-JSON (keeps the middleware
  // body path byte-identical, mirroring the pdf variant). The server decodes
  // and runs epubToBooks (lands in 12-02); the client encodes with
  // FileReader.readAsArrayBuffer → base64. `filename` mirrors the
  // markdown/pdf variants: a title-fallback hint only, never part of the
  // book or chapter ids (content-hash ids — the D7-07 discipline).
  z.object({
    epub: z.string().base64().min(1),
    filename: z.string().optional(),
  }),
  // The youtube-bot-check fallback — the reader pastes the transcript text
  // from YouTube's own transcript panel when the server-side fetch is
  // refused. NESTED (not a flat `{transcript, url}`) so the exactly-one-of
  // variant count in ingest() stays a simple key count: `url` here is the
  // OPTIONAL source-URL provenance channel (it drives the yt-<hash> article
  // id and the "open original" link), never a second variant key. `title`
  // is REQUIRED: the reader names the paste at ingest time, so the pipeline
  // never fabricates a neutral title (no silent "Transcript" — honesty).
  z.object({
    transcript: z.object({
      text: z.string().min(1).max(MAX_PASTED_TRANSCRIPT_CHARS),
      title: z.string().trim().min(1),
      url: httpUrl.optional(),
    }),
  }),
  // Issue #121 — the Discover subscription candidate: one RSS/Atom feed
  // URL. The SAME httpUrl refinement as the url variant (single source of
  // truth), the SAME SSRF-guarded fetch pipeline (safeFeedFetch — the
  // document profile's sibling, never a fork), and the SAME refusal
  // envelope: an invalid candidate is refused WITHOUT saving anything —
  // persistence happens client-side only after a validated response.
  z.object({
    feedUrl: httpUrl,
  }),
]);
export type IngestionRequest = z.infer<typeof IngestionRequestSchema>;

/**
 * PDF_MAX_BYTES — the one PDF byte cap (ADR 0028: 100 MB, so magazine issues
 * fit), whether or not Printed pages keeps the file. Every check follows this
 * constant: the Add dialog (submit and the outline peek), reprocessing, the
 * repair panel, the staged-upload token policy and streaming read
 * (server/stagedUpload.ts), the derived transport cap (MAX_INGEST_BODY_BYTES),
 * the orchestrator's decoded re-check, and import of a kept file. Lives HERE
 * (not in /server) because the /src→/server import direction is forbidden —
 * `server/limits.ts` re-exports it so server modules share one constant.
 * The ingest function's memory (2048 MB in vercel.json) is sized against it:
 * raise it again only with the memory figures re-measured (ADR 0028).
 */
export const PDF_MAX_BYTES = 100 * 1024 * 1024;

/**
 * EPUB_MAX_BYTES — the decoded-byte cap for the Phase 12 EPUB upload path
 * (ING-05), shared by the SAME three enforcement points as PDF_MAX_BYTES:
 * the client file picker (the add dialog refuses file.size > EPUB_MAX_BYTES
 * before reading — the 11-04 earliest-enforcement pattern), the middleware
 * content-length guard (MAX_INGEST_BODY_BYTES derives from
 * max(PDF_MAX_BYTES, EPUB_MAX_BYTES)), and the orchestrator re-check after
 * base64 decode (defense-in-depth — 12-RESEARCH assumption A2 mirrors the
 * 07-RESEARCH fetch-body philosophy: XHTML text is tiny and images are
 * deferred per D12-16, so 10MB is generous while bounding DoS amplification).
 */
export const EPUB_MAX_BYTES = 10 * 1024 * 1024;

// ── Staged uploads — large PDF/EPUB files past the host's body cap (ADR 0026) ─
// Vercel refuses a function request body over 4.5MB before our code runs, and
// a PDF/EPUB travels base64-in-JSON (~4/3 inflation), so any file over ~3.3MB
// never reached the pipeline in production. A file whose JSON body would pass
// DIRECT_UPLOAD_MAX_BODY_CHARS is instead uploaded by the browser to a
// PRIVATE, short-lived object store (staging); /api/ingest then reads it from
// there by pathname, deletes it, and runs the SAME pipeline on the same bytes.
// The staged request carries a pathname only — never a URL — so the server
// never fetches an address the client chose (SSRF stays closed).

/** The largest JSON body (in characters ≈ bytes) the client posts directly.
 * Under Vercel's 4.5MB request cap with headroom for the JSON envelope. */
export const DIRECT_UPLOAD_MAX_BODY_CHARS = 4_000_000;

/** Every staged object lives under this prefix; nothing else is ever read. */
export const STAGED_UPLOAD_PREFIX = "ingest-uploads/";

/** A staged pathname: the prefix, a client UUID, the store's random suffix,
 * and the format's extension. Checked on BOTH the token route (what may be
 * uploaded) and the ingest route (what may be read and deleted). */
export const STAGED_UPLOAD_PATHNAME = /^ingest-uploads\/[A-Za-z0-9-]{8,80}\.(pdf|epub)$/;

export const StagedUploadRequestSchema = z.strictObject({
  staged: z.strictObject({
    format: z.enum(["pdf", "epub"]),
    pathname: z.string().regex(STAGED_UPLOAD_PATHNAME),
  }),
  filename: z.string().optional(),
});
export type StagedUploadRequest = z.infer<typeof StagedUploadRequestSchema>;

// ── Phase 20 — image asset caps (Plan 20-01 Task 1; IMG-02; T-20-03/T-20-04) ─
// D20-11: these numbers are GENEROUS bomb-stoppers, corpus-tunable — they stop
// decode bombs, huge originals, and image-spam pages, NOT ordinary reading
// (photo essays + wikimedia articles save whole). 20-07 re-checks every value
// against the corpus evidence this phase produces (tuning is a named follow-up,
// never a silent edit). Lives HERE (not /server) for the same /src→/server
// import-direction reason as PDF_MAX_BYTES/EPUB_MAX_BYTES — the client asset
// surfaces (20-02 picker guards, 20-03 renderer) need the same constants;
// server/limits.ts re-exports them so server modules import every cap from
// ONE module (the PDF_MAX_BYTES three-enforcement-point pattern).

/** Per-asset decoded-byte cap (fetch + EPUB container paths share it). 16MB
 * covers full-resolution editorial photography with headroom while bounding
 * per-asset memory; enforced post-read via bytes.byteLength (the 12-04
 * header-lie discipline — content-length can lie/absent/chunked). */
export const MAX_ASSET_BYTES = 16 * 1024 * 1024;

/** Per-asset pixel cap (sniffed width×height, checked BEFORE any store).
 * Deliberately the SAME value as server/limits.ts MAX_IMAGE_PIXELS — one
 * auditable bomb-cap family (a tiny PNG declaring a 65,000×65,000 canvas
 * refuses here exactly like pdf.js decompression would). */
export const MAX_ASSET_PIXELS = 16_777_216;

/** Per-asset fetch timeout (AbortSignal cap for the image profile). Tighter
 * than the 30s document REQUEST_TIMEOUT_MS: an asset is a secondary resource
 * inline-fetched at ingest (D20-04) — one slow image must not eat the whole
 * per-article stage deadline. */
export const ASSET_FETCH_TIMEOUT_MS = 15_000;

/** Overall per-article inline image budget (D20-04: assets fetch INLINE at
 * ingest — a saved article is ALWAYS complete). The stage refuses further
 * per-figure fetches beyond this wall-clock budget. */
export const ASSET_STAGE_DEADLINE_MS = 60_000;

/** Bounded-concurrency parallel asset fetching (A6: ≈4 keeps inline ingest
 * latency acceptable; the stage is sequential-safe fallback). */
export const ASSET_FETCH_CONCURRENCY = 4;

/** Per-article figure count cap (image-spam page stopper; D20-11). 120 covers
 * the most figure-dense longform (photo essays run 20-60). */
export const MAX_FIGURES_PER_ARTICLE = 120;

/** Model-level per-article total asset bytes (the D20-15 article-owned budget
 * upper bound — dev/persistence side; the transport-side number is the tighter
 * MAX_ASSET_RESPONSE_BYTES below). */
export const MAX_ARTICLE_ASSET_BYTES = 150 * 1024 * 1024;

/** Decoded asset total allowed in the single-article JSON transport path.
 * Base64 inflation (~4/3) puts a 3MB decoded budget at ≈4MB on the wire —
 * keeping the Vercel 4.5MB response ceiling honest; assets beyond it refuse
 * per-figure (D20-05). Dev middleware is uncapped but the constant keeps
 * dev/prod behavior uniform. */
export const MAX_ASSET_RESPONSE_BYTES = 3 * 1024 * 1024;

// ── Phase 20 (Plan 20-02 Task 3) — the asset response envelope ──────────────

/** AssetEnvelopeSchema — the wire shape of ONE accepted image asset on the
 * ingest response (base64-in-JSON, mirroring the pdf/epub upload transport
 * decision; the server-side twin is server/ingest.ts AssetEnvelope).
 * `assetId` is the assetRef BODY — `img-<12 lowercase hex>`, i.e. exactly the
 * FigureBlock `asset:img-…` reference minus the scheme prefix (the schema
 * module's assetRef regex carries the prefixed form; this dedicated chain
 * keeps the envelope field self-describing at the network boundary).
 * `dataBase64` is validated by the CLIENT re-validation pipeline
 * (IngestionClient: decode + byteLength re-check + assetId re-hash —
 * Pitfall 10: the server is not trusted), not by length here — Zod's job is
 * shape, the crypto check is the load-bearing integrity gate. */
export const AssetEnvelopeSchema = z.object({
  assetId: z.string().regex(/^img-[a-z0-9]{12}$/),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]),
  byteLength: z.number().int().min(1),
  dataBase64: z.string().min(1),
});
export type AssetEnvelope = z.infer<typeof AssetEnvelopeSchema>;

/** IngestionFailureReasonEnum — the honest-failure reasons surfaced to the
 * reader. Cataloged at 07-RESEARCH.md §Code Examples Example 1 L793-795 (the 9
 * pipeline reasons) plus `already-in-library` (D7-07 dedupe-refuse) plus
 * `extraction-unsupported` (ING-06 three-state — the "couldn't reliably read
 * this page" refusal). The "server-error" catch-all closes the catalog. The
 * Phase 11 PDF members (Pattern 7 of 11-RESEARCH.md) slot in after
 * `round-trip-anchor-failed`: pdf-unreadable (parser refuses — includes the
 * corrupt-fixture class), pdf-encrypted (password-protected), pdf-scanned (no
 * text layer — zero extractable items), pdf-too-large (over PDF_MAX_BYTES
 * decoded / PDF_MAX_PAGES). (`pdf-multi-column` was removed by ADR 0016 —
 * columns are read in order from the page geometry, never refused.) The Phase 12 EPUB members slot in after `pdf-too-large`:
 * epub-protected (DRM — ADEPT/LCP/FairPlay/unknown-vendor detection-only
 * refusal, never decrypt), epub-unreadable (corrupt/unparseable
 * container/OPF/zip, Zip Slip, entity/proto hostility), epub-empty (zero
 * chapters admit — whole-document refusal per D12-11), epub-too-large (over
 * EPUB_MAX_BYTES / EPUB_MAX_CHAPTERS). `already-in-library` and
 * `server-error` stay LAST. The client maps each to a calm DOC-06 phrase in
 * the `.status` live region (D7-04). */
/** The ceiling on a refusal's `retryAfterSeconds` (issue #157): one day. */
export const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

/** A refusal's wait before retrying, in whole seconds (issue #157). */
export const RetryAfterSecondsSchema = z.number().int().min(1).max(MAX_RETRY_AFTER_SECONDS);

export const IngestionFailureReasonEnum = z.enum([
  "ssrf-blocked-scheme", // Pitfall 3 measure 1 — non-http(s) scheme
  "ssrf-blocked-private-ip", // Pitfall 3 — private/loopback/link-local/CGNAT
  "ssrf-blocked-metadata", // Pitfall 3 measure 5 — 169.254.169.254 et al
  "fetch-failed", // network error, DNS unresolved, timeout, abort
  "response-too-large", // content-length cap (RESEARCH.md §Timeout/Cap)
  "unsupported-content-type", // not (text|application)/(xhtml+)?html
  "extraction-unsupported", // zero extractable blocks — nothing reliable to show (ADR-0003)
  "round-trip-anchor-failed", // SC#1 — TextQuoteSelector resolution returned orphan (a normalization-bug canary; ambiguous now admits flagged per ADR-0003)
  "pdf-unreadable", // Phase 11 — parser refusal (corrupt/malformed bytes)
  "pdf-encrypted", // Phase 11 — password-protected document
  "pdf-scanned", // Phase 11 — no text layer (zero extractable text items)
  "pdf-too-large", // Phase 11 — decoded size/pages over cap
  "epub-protected", // Phase 12 — DRM (ADEPT/LCP/FairPlay/unknown) — detection-only refusal
  "epub-unreadable", // Phase 12 — corrupt/unparseable container/OPF/zip, Zip Slip, entity/proto hostility
  "epub-empty", // Phase 12 — zero chapters admit — whole-document refusal (D12-11)
  "epub-too-large", // Phase 12 — decoded size/chapters over cap (EPUB_MAX_BYTES / EPUB_MAX_CHAPTERS)
  // Issue #39 — the FOUR structured YouTube-state refusals from the #35
  // transcript client (TranscriptRefusalReasonEnum in ./youtube), each mapped
  // 1:1 to a cataloged reason. Terminal: never retried, never cached (the
  // library is the cache — issue #27).
  "youtube-no-captions", // the video plays but exposes no caption tracks
  "youtube-unavailable-private", // removed or private — indistinguishable reader-side
  "youtube-age-gated", // LOGIN_REQUIRED age verification
  "youtube-bot-check", // LOGIN_REQUIRED "confirm you're not a bot"
  // Issue #121 — the feed candidate was fetched but is not readable as RSS
  // or Atom: malformed XML, a hostile DTD, or XML with no feed structure
  // (no channel/feed root). The non-XML content-type refusal reuses the
  // cataloged `unsupported-content-type` (the Discover surface maps it to
  // feed-specific copy — one catalog, per-surface voice).
  "feed-unreadable",
  // Issue #157 — the /api/ingest abuse guard. `rate-limited`: this client
  // sent more requests than the documented per-client limit allows (the
  // refusal carries `retryAfterSeconds`). `request-unverified`: the request
  // did not come from the app's own page, or the invisible bot check
  // classified it as scripted. Neither is a login wall.
  "rate-limited",
  "request-unverified",
  "already-in-library", // D7-07 — save-once-read-forever dedupe-refuse
  "server-error", // catch-all for unexpected exceptions (5xx)
]);
export type IngestionFailureReason = z.infer<typeof IngestionFailureReasonEnum>;

/** FeedPreviewSchema — the wire shape of ONE accepted feed candidate
 * (issue #121). `url` is the NORMALIZED post-redirect feed URL (the import
 * merge key — normalizeFeedUrl over safeFetch's finalUrl); `title` is the
 * feed's own channel/feed name; `items` is the bounded recent-preview cache
 * the Discover surface renders and the subscription persists. Composed from
 * the record schemas in ../content/schema (never re-declared — the schemas
 * are the trust boundary); bounds are enforced here so a hostile server
 * response cannot smuggle oversized/overcounted rows past the client
 * re-validation (STATE-04 — the ArticleSchema.parse discipline). */
export const FeedPreviewSchema = z.object({
  url: httpUrl,
  title: z.string().min(1).max(MAX_FEED_TEXT_CHARS),
  description: z.string().max(MAX_FEED_TEXT_CHARS).optional(),
  items: z.array(FeedItemPreviewSchema).max(MAX_FEED_ITEMS),
});
export type FeedPreview = z.infer<typeof FeedPreviewSchema>;

/** Issue #208 — one PDF outline entry that landed on a block: its block
 * index (into the article's blocks), the outline's own title text, and its
 * depth in the outline tree (top level = 0). */
export const PdfOutlineEntrySchema = UnplacedOutlineEntrySchema.extend({
  blockIndex: z.number().int().min(0),
});
export type PdfOutlineEntry = z.infer<typeof PdfOutlineEntrySchema>;

/** The most outline entries a PDF response carries (a bomb-stopper far
 * above any real book's bookmarks; the server never sends more). */
export const MAX_PDF_OUTLINE_ENTRIES = 5000;

/** Issue #208 — what the PDF ingest knows about the source that a PDF
 * added as a BOOK needs: every outline entry that landed (any depth) and
 * the page each block came from. Rides the single-article response for
 * PDFs only. The outline is never stored on the article; since issue #234
 * the pages are, as `ingestionMeta.blockPages` (ADR 0027). */
export const PdfEvidenceSchema = z.object({
  outline: z.array(PdfOutlineEntrySchema).max(MAX_PDF_OUTLINE_ENTRIES),
  blockPages: z.array(z.number().int().min(1)),
});
export type PdfEvidence = z.infer<typeof PdfEvidenceSchema>;

/** IngestionResponse — discriminated envelope. Single-article success carries
 * the validated `CanonicalArticle` plus the two-state `confidence` derived
 * signal (confident | low); book success (Phase 12) carries the validated
 * `Book` plus its chapter articles (min 1) and the D12-11 skip disclosure
 * count; feed success (issue #121) carries the validated `FeedPreview`.
 * Failure carries the cataloged reason. `extractionConfidence:
 * "unsupported"` never reaches this envelope — it is refused upstream as
 * `extraction-unsupported`. The article(s) are RE-VALIDATED through
 * ArticleSchema here (Zod-at-boundary — defense-in-depth; the server also
 * runs parse() but the network is a trust boundary per STATE-04). */
export const IngestionResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    article: ArticleSchema,
    confidence: z.object({
      state: z.enum(["confident", "low"]),
    }),
    // Phase 20 (20-02 Task 3) — accepted image assets on the response
    // (default [] keeps pre-update server responses + every refusal
    // back-compat; the client re-validates each entry before exposure).
    assets: z.array(AssetEnvelopeSchema).default([]),
    // Issue #208 — PDF-only source evidence for adding the PDF as a book
    // (absent for every other source and on older servers).
    pdf: PdfEvidenceSchema.optional(),
  }),
  // Phase 12 ING-05 — the multi-article book ok-variant. Planner resolution
  // of 12-RESEARCH Pitfall 3: NO top-level confidence field — each article
  // carries its own ingestionMeta.extractionConfidence (the byte-stable
  // per-article contract; a duplicated envelope signal would fork the truth).
  // articles min(1): an admitted book always has at least one chapter —
  // epub-empty refuses upstream when zero chapters admit (D12-11). The
  // existing single-article ok-variant above stays byte-stable for
  // url/paste/markdown/pdf.
  z.object({
    ok: z.literal(true),
    book: BookSchema,
    articles: z.array(ArticleSchema).min(1),
    skippedCount: z.number().int().min(0),
    // Phase 20 (20-02 Task 3) — the book ok-variant carries assets the same
    // way (the 20-06 EPUB container path emits chapter assets on this
    // envelope; default [] until then).
    assets: z.array(AssetEnvelopeSchema).default([]),
    // Issue #207 — the book's declared cover image, when it has one (absent
    // on older servers and on books that declare none).
    cover: AssetEnvelopeSchema.optional(),
  }),
  // Issue #121 — the feed ok-variant. No assets, no confidence: a feed
  // candidate is a preview payload, not saved content — the SUBSCRIPTION
  // save happens client-side after this response validates.
  z.object({
    ok: z.literal(true),
    feed: FeedPreviewSchema,
  }),
  z.object({
    ok: z.literal(false),
    reason: IngestionFailureReasonEnum,
    // Issue #157 — how long until the client may try again, sent with a
    // `rate-limited` refusal so the reader is told when, not just "later".
    // Bounded to a day. A malformed value degrades to absent (the copy then
    // says "a few minutes") rather than failing the whole envelope.
    retryAfterSeconds: RetryAfterSecondsSchema.optional().catch(undefined),
  }),
]);
export type IngestionResponse = z.infer<typeof IngestionResponseSchema>;
