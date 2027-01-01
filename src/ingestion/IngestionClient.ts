// src/ingestion/IngestionClient.ts
// Plan 07-06 — the reader-facing half of the ingestion pipeline. This module
// is the client glue between the add-dialog UI (07-06 Task 2) and the
// /api/ingest endpoint (served by the Vite Node dev middleware for Phase 7;
// the future-production Cloudflare Pages Function shape is preserved in
// functions/api/ingest.ts per D7-05 + the 07-01 HYBRID CONTINGENCY spike).
//
// Three contracts (07-06-PLAN.md §must_haves truths):
//   1. STATE-04 defense-in-depth: every server response is RE-VALIDATED
//      through `ArticleSchema.parse` on the client read path. The network
//      is a trust boundary (STATE-04); the server's Zod-at-boundary parse
//      is necessary but not sufficient.
//   2. Typed failure surface: a refused ingest throws `IngestionError` with
//      `.reason` drawn from `IngestionFailureReasonEnum` (the 11-reason
//      catalog from 07-02). The UI maps each reason to a calm DOC-06 phrase
//      in the `.status` live region (D7-04 — zero new chrome).
//   3. Same-origin POST: `fetch("/api/ingest", ...)`. The one exception is
//      a large PDF/EPUB, which the browser uploads to the private staging
//      store first (ADR 0026, ./stagedUpload) with a token the same-origin
//      route signed for that one pathname.
//
// Threat register (07-06-PLAN.md `<threat_model>`):
//   - T-7-25 (Tampering, malformed IngestionResponse) → ArticleSchema.parse
//     refuses a malformed server response on the read path.
//   - T-7-26 (Tampering, refusal copy leaks jargon) → this module throws the
//     typed `reason`; mapReasonToCopy (lives in ./ingestCopy) is the only
//     place reason → reader-facing phrase.
import { z } from "zod";
import { ArticleSchema, type CanonicalArticle } from "../content/schema";
import type { Book } from "../content/schema";
import { sha256Hex } from "../portability/manifest";
import { downscaleCover } from "./coverImage";
import {
  AssetEnvelopeSchema,
  FeedPreviewSchema,
  IngestionResponseSchema,
  MAX_PREFERRED_LANGUAGES,
  PdfEvidenceSchema,
  RetryAfterSecondsSchema,
} from "./types";
import type {
  AssetEnvelope,
  FeedPreview,
  IngestionFailureReason,
  IngestionResponse,
  PdfEvidence,
} from "./types";
import { base64ToBytes } from "./ingestCopy";
import { botCheckClient } from "./botCheckClient";
import { StagedUploadRefusal, binaryIngestBody, type BinaryIngestBody } from "./stagedUpload";
import type { StagedUploadRequest } from "./types";

/**
 * IngestionError — the client-side mirror of server/errors.ts. Carries the
 * typed `.reason` from IngestionFailureReasonEnum so the UI can map it to a
 * calm DOC-06 phrase without parsing Error.message. Lives in src/ (not
 * /server) so it's in the client bundle.
 */
export class IngestionError extends Error {
  readonly reason: IngestionFailureReason;
  /** A reader-facing detail line that follows the reason's copy, e.g. a
   * PDF's size and the limit (issue #235). See ingestionRefusalCopy. */
  readonly detail?: string;
  /** Issue #157 — how long to wait before retrying (a `rate-limited` refusal). */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    reason: IngestionFailureReason,
    message?: string,
    options: { detail?: string; retryAfterSeconds?: number } = {},
  ) {
    super(message ?? reason);
    this.name = "IngestionError";
    this.reason = reason;
    if (options.detail !== undefined) this.detail = options.detail;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

/**
 * refusalError — the IngestionError for an ok:false envelope, carrying the
 * server's retry wait when it is a valid one (issue #157). A malformed wait is
 * dropped, never shown: the copy then falls back to "a few minutes".
 */
function refusalError(refusal: {
  reason: IngestionFailureReason;
  retryAfterSeconds?: unknown;
}): IngestionError {
  const wait = RetryAfterSecondsSchema.safeParse(refusal.retryAfterSeconds);
  return new IngestionError(refusal.reason, undefined, {
    retryAfterSeconds: wait.success ? wait.data : undefined,
  });
}

/**
 * The success shape returned by ingestUrl/ingestHtml. The article is
 * ArticleSchema-validated; confidence carries the reader-facing two-state
 * signal (the "unsupported" three-state outcome is refused upstream).
 *
 * Phase 20 (20-02 Task 3): `assets` carries the envelope's image assets
 * AFTER full transport re-validation (decode + byteLength re-check +
 * assetId re-hash — Pitfall 10: the server is not trusted). Consumption/
 * persistence wiring is 20-03/20-04 scope; this module only exposes the
 * validated array.
 */
export interface IngestionSuccess {
  article: CanonicalArticle;
  confidence: { state: "confident" | "low" };
  assets: ValidatedAsset[];
  /** Issue #208 — a PDF's book evidence (outline landings at every depth,
   * the page of each block), re-validated against the article it came
   * with. Absent for every other source. Never saved on the article. */
  pdf?: PdfEvidence;
}

/**
 * pdfEvidenceFor — Zod-parse the response's PDF evidence and check it
 * against the article it rides with: every landing must name one of the
 * article's blocks and there must be one page per block. Evidence that does
 * not fit is dropped whole (the PDF can still be added; as a book it is then
 * divided by its headings, as a PDF with no outline would be), never
 * trusted in part.
 */
export function pdfEvidenceFor(raw: unknown, article: CanonicalArticle): PdfEvidence | undefined {
  if (raw === undefined) return undefined;
  const parsed = PdfEvidenceSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const blockCount = article.blocks.length;
  if (parsed.data.blockPages.length !== blockCount) return undefined;
  if (parsed.data.outline.some((entry) => entry.blockIndex >= blockCount)) return undefined;
  return parsed.data;
}

/**
 * withCheckedBlockPages — issue #234 (ADR 0027): a PDF article's page
 * evidence must name exactly one page per block. Evidence that does not fit
 * is dropped on purpose, never trusted in part: the article still saves and
 * reads; Printed pages then open on the first page instead of the reader's
 * place, as for a PDF added before the evidence existed.
 */
export function withCheckedBlockPages(article: CanonicalArticle): CanonicalArticle {
  const meta = article.ingestionMeta;
  if (meta?.blockPages === undefined || meta.blockPages.length === article.blocks.length) {
    return article;
  }
  const { blockPages: _dropped, ...rest } = meta;
  return { ...article, ingestionMeta: rest };
}

/** ValidatedAsset — one envelope asset that crossed the network boundary and
 * passed the full re-validation chain. `bytes` are the decoded pixels keyed
 * by the content-hash assetId (identical bytes self-identify — D7-07). */
export interface ValidatedAsset {
  assetId: string;
  contentType: AssetEnvelope["contentType"];
  byteLength: number;
  bytes: Uint8Array;
}

/**
 * validateEnvelopeAssets — the Pitfall 10 / T-20-06 transport gate. For each
 * envelope asset: decode dataBase64 (chunked — the 11-04 stack-limit
 * lesson), re-check the decoded byteLength against the declared one, and
 * re-hash sha256(bytes).slice(0,12) requiring it to equal assetId. ANY
 * mismatch fails the WHOLE ingest calmly as a typed refusal
 * (IngestionError "server-error" — a tampered/buggy asset envelope is
 * indistinguishable from any other server malfunction for the reader, the
 * same calm catch-all surface a malformed article gets). Never silently
 * drops a bad asset: the article + its assets save together or not at all.
 * Exported for the 20-06 book path (ingestEpub reuses this exact chain).
 */
export async function validateEnvelopeAssets(
  envelopes: AssetEnvelope[],
): Promise<ValidatedAsset[]> {
  const out: ValidatedAsset[] = [];
  for (const env of envelopes) {
    const bytes = base64ToBytes(env.dataBase64);
    if (bytes.byteLength !== env.byteLength) {
      throw new IngestionError("server-error");
    }
    const computedId = "img-" + (await sha256Hex(bytes)).slice(0, 12);
    if (computedId !== env.assetId) {
      throw new IngestionError("server-error");
    }
    out.push({
      assetId: env.assetId,
      contentType: env.contentType,
      byteLength: env.byteLength,
      bytes,
    });
  }
  return out;
}

/**
 * browserPreferredLanguages — the reader's ordered browser language list,
 * the ONE language-preference surface for YouTube imports (issue #59,
 * decision #56: `navigator.languages` verbatim — no new setting, no
 * per-import picker). Sliced to the request schema's MAX_PREFERRED_LANGUAGES
 * (a long browser list must degrade to a shorter preference, never a
 * refused import), empty strings dropped, `undefined` when nothing usable
 * remains — an absent list is the contract's "no preference" state (the
 * server selects exactly as before this feature).
 */
export function browserPreferredLanguages(): string[] | undefined {
  const languages = typeof navigator !== "undefined" ? navigator.languages : undefined;
  if (languages === undefined) return undefined;
  const tags = Array.from(languages)
    .filter((tag) => typeof tag === "string" && tag.length > 0)
    .slice(0, MAX_PREFERRED_LANGUAGES);
  return tags.length > 0 ? tags : undefined;
}

/**
 * ingestUrl — POST {url} — or, on the YouTube-URL branch (issue #59), POST
 * {url, preferredLanguages} — to /api/ingest and re-validate the response.
 * The language list rides ONLY when the caller supplies one (addToLibrary
 * forwards `browserPreferredLanguages()` for YouTube URLs alone), so the
 * ordinary article URL body stays byte-identical.
 *
 * Throws `IngestionError` with the typed `.reason` on any ok:false response
 * OR on a non-2xx HTTP status. Throws ZodError (untyped) if the server
 * returns a malformed article — the caller's catch-all surfaces
 * "Something went wrong. Try again." (the IngestionFailureReason
 * "server-error" copy).
 */
export async function ingestUrl(
  url: string,
  preferredLanguages?: string[],
): Promise<IngestionSuccess> {
  return preferredLanguages === undefined ? ingest({ url }) : ingest({ url, preferredLanguages });
}

/**
 * ingestHtml — POST {html} to /api/ingest and re-validate the response.
 * The paste path (D7-08): the article has no canonical sourceUrl, so the
 * returned article's `provenance.sourceUrl` is undefined and the
 * ArticleView's "open original" link hides (07-02 fixed the conditional).
 */
export async function ingestHtml(html: string): Promise<IngestionSuccess> {
  return ingest({ html });
}

/**
 * ingestMarkdown — POST {markdown, filename?} to /api/ingest and re-validate
 * the response. The Phase 8 markdown upload path (D8-16 + D8-17). The
 * optional `filename` is forwarded to the server ONLY so the D8-17 title
 * fallback chain can use it when front-matter is absent; the filename does
 * NOT affect the article id (D8-18 — id is content-hash). Plan 04 passes
 * `file.name` from the file picker through this signature.
 */
export async function ingestMarkdown(
  markdown: string,
  filename?: string,
): Promise<IngestionSuccess> {
  return ingest({ markdown, filename });
}

/**
 * ingestPdf — POST {pdf, filename?} to /api/ingest and re-validate the
 * response. The Phase 11 PDF upload path (ING-04 + D11): the browser
 * base64-encodes the picked file's bytes (the add dialog's chunked
 * bytesToBase64 helper — multi-MB files must not hit the
 * String.fromCharCode call-stack limit) and posts base64-in-JSON so the
 * middleware body path stays byte-identical (locked decision). The optional
 * `filename` mirrors the markdown variant: a title-fallback hint only
 * (D11-07), NEVER part of the article id — the id is pdf-<content-hash>
 * (D11 id invariant), so identical bytes dedupe-refuse (D7-07).
 *
 * Everything below the ingest() call site (JSON parse, typed refusal throw,
 * res.ok guard, ArticleSchema.parse re-validation) is the shared pipeline —
 * this wrapper does NOT fork it.
 */
export async function ingestPdf(pdfBase64: string, filename?: string): Promise<IngestionSuccess> {
  // ADR 0026 — a body past the host's request cap is staged, not posted.
  return ingest(await fileBody("pdf", pdfBase64, filename));
}

/** binaryIngestBody, with the upload route's refusal as an IngestionError. */
async function fileBody(
  format: "pdf" | "epub",
  base64: string,
  filename?: string,
): Promise<BinaryIngestBody> {
  try {
    return await binaryIngestBody(format, base64, filename);
  } catch (e) {
    throw e instanceof StagedUploadRefusal ? refusalError(e) : e;
  }
}

/**
 * postIngest — the ONE way the client calls /api/ingest. Issue #157: the
 * invisible bot check is attached first (botCheckClient), and a feed lookup
 * names its own server allowance (`x-ingest-kind: feed`) so Discover never
 * spends the reader's article adds.
 */
async function postIngest(
  path: string,
  body: unknown,
  kind: "add" | "feed" = "add",
): Promise<Response> {
  await botCheckClient.ready();
  return fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(kind === "feed" ? { "x-ingest-kind": "feed" } : {}),
    },
    body: JSON.stringify(body),
  });
}

/**
 * retryAfterHeader — a `Retry-After` header as seconds (delta-seconds or an
 * HTTP date), or undefined when it is missing or not a wait we can show.
 */
function retryAfterHeader(value: string | null): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  const seconds = /^\d+$/.test(trimmed)
    ? Number(trimmed)
    : Math.ceil((Date.parse(trimmed) - Date.now()) / 1000);
  const wait = RetryAfterSecondsSchema.safeParse(seconds);
  return wait.success ? wait.data : undefined;
}

/**
 * readIngestResponse — the response body as an IngestionResponse. A 429
 * that is not our own rate-limited envelope (the Vercel firewall's rule
 * answers with its own body) is still a rate limit: it reads the wait from
 * `Retry-After`. Any other non-JSON body (e.g. an HTML 502 page from a
 * misconfigured proxy) is the catch-all server-error.
 */
async function readIngestResponse(res: Response): Promise<IngestionResponse> {
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  if (res.status === 429) {
    const ours =
      typeof json === "object" &&
      json !== null &&
      (json as { ok?: unknown }).ok === false &&
      (json as { reason?: unknown }).reason === "rate-limited";
    if (!ours) {
      const retryAfterSeconds = retryAfterHeader(res.headers.get("retry-after"));
      throw new IngestionError(
        "rate-limited",
        undefined,
        retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
      );
    }
  }
  if (json === undefined) throw new IngestionError("server-error");
  return json as IngestionResponse;
}

/**
 * EpubIngestionSuccess — the book-shaped success returned by ingestEpub
 * (Phase 12 ING-05). `book` is BookSchema-validated (through the envelope
 * parse below); `articles` are the admitted chapter articles (min 1 — the
 * envelope refuses zero-chapter books as epub-empty server-side, D12-11);
 * `skippedCount` is the D12-11 skip-disclosure count surfaced additively
 * by the success copy.
 *
 * Phase 20 (20-04 Task 1): `assets` carries the book envelope's image
 * assets AFTER the SAME re-validation chain as the single-article path
 * (validateEnvelopeAssets — decode + byteLength re-check + assetId
 * re-hash). The server emits zero book assets until 20-06's container
 * extraction lands (the envelope field defaults to []), so today this is
 * always an empty array — the wiring exists NOW so the AddDialog book arm
 * threads validated assets into saveBook the moment 20-06 fills the
 * envelope (D20-04: a saved book is always complete).
 */
export interface EpubIngestionSuccess {
  book: Book;
  articles: CanonicalArticle[];
  skippedCount: number;
  assets: ValidatedAsset[];
  /** Issue #207 — the book's declared cover, re-validated like every asset
   * and scaled to the stored cover height (coverImage.ts). When present,
   * `book.coverAssetId` names it; it is stored as an asset of the BOOK. */
  cover?: ValidatedAsset;
}

/**
 * ingestEpub — POST {epub, filename?} (or, past the host's body cap, the
 * staged `{staged, filename?}` body — ADR 0026) to /api/ingest?format=epub and
 * re-validate the book envelope (Phase 12 ING-05). The base64 encoding
 * mirrors ingestPdf (the add dialog's chunked bytesToBase64); `filename`
 * is a title-fallback hint ONLY — the book + chapter ids are content-hash
 * (D7-07 discipline), so identical bytes dedupe-refuse at the book level.
 *
 * The `?format=epub` query param is a COPY-ONLY hint for the middleware's
 * pre-read 413 reason selection (12-RESEARCH Pitfall 2 resolution —
 * enforcement stays content-length-based and body-agnostic; the
 * authoritative reason comes from the post-read parsed shape on the
 * server). It does NOT fork the endpoint.
 *
 * T-12-10 (STATE-04 defense-in-depth, two layers):
 *   1. the response is parsed through the widened IngestionResponseSchema
 *      (validates the Book ok-variant — or the refusal — against the
 *      committed contract);
 *   2. EVERY article in the book variant is re-validated through
 *      ArticleSchema.parse in an explicit loop — the network is a trust
 *      boundary, and the per-article contract is the load-bearing one.
 *
 * Refusals throw `IngestionError` with the typed `.reason`; a malformed
 * envelope throws ZodError (the caller's catch-all surfaces the calm
 * server-error copy).
 */
export async function ingestEpub(
  epubBase64: string,
  filename?: string,
): Promise<EpubIngestionSuccess> {
  // ADR 0026 — a body past the host's request cap is staged, not posted.
  const res = await postIngest(
    "/api/ingest?format=epub",
    await fileBody("epub", epubBase64, filename),
  );
  const json = await readIngestResponse(res);

  // T-12-10 layer 1: the envelope parse. Unlike the single-article
  // pipeline (which narrows by key), the book call parses the FULL widened
  // schema so the Book ok-variant itself is validated at the boundary.
  const parsed = IngestionResponseSchema.parse(json);

  // Typed refusal: ok:false carries the cataloged reason.
  if (!parsed.ok) {
    throw refusalError(parsed);
  }

  // HTTP non-2xx with an ok:true body is a contract violation — refuse
  // rather than trust a partial payload.
  if (!res.ok) {
    throw new IngestionError("server-error");
  }

  // A single-article envelope on an epub call is a contract violation for
  // THIS call (the 12-01 narrowing rule, mirrored from ingest()).
  if (!("book" in parsed)) {
    throw new IngestionError("server-error");
  }

  // T-12-10 layer 2: re-validate EVERY article through ArticleSchema.parse
  // in an explicit loop. ZodError propagates; the caller's catch-all
  // surfaces "Something went wrong. Try again."
  const articles: CanonicalArticle[] = [];
  for (const article of parsed.articles) {
    articles.push(ArticleSchema.parse(article));
  }

  // Phase 20 (20-04 Task 1): the book envelope's assets ride the SAME
  // re-validation chain as the single-article path (the function was
  // exported in 20-02 exactly for this reuse). Empty until 20-06's
  // container extraction emits chapter assets.
  const assets = await validateEnvelopeAssets(parsed.assets);

  // Issue #207 — the cover rides the SAME transport gate (decode + length
  // re-check + id re-hash; a tampered cover fails the whole ingest like any
  // asset), then the ingest-time size cap. The server's book row never
  // names a cover itself: the id is the STORED bytes' id, known only here.
  const { coverAssetId: _untrusted, ...book } = parsed.book;
  const validatedCover =
    parsed.cover !== undefined ? (await validateEnvelopeAssets([parsed.cover]))[0] : undefined;
  const cover = validatedCover !== undefined ? await downscaleCover(validatedCover) : undefined;

  return {
    book: cover !== undefined ? { ...book, coverAssetId: cover.assetId } : book,
    articles,
    skippedCount: parsed.skippedCount,
    assets,
    ...(cover !== undefined ? { cover } : {}),
  };
}

/**
 * ingestPastedTranscript — POST {transcript: {text, title, url?}} to
 * /api/ingest and re-validate the response. The youtube-bot-check fallback:
 * the reader pastes the transcript text from YouTube's own transcript panel
 * when the server-side fetch is refused (datacenter bot-check). `title` is
 * REQUIRED — the reader names the paste in the dialog's title field, so the
 * pipeline never fabricates a neutral title. The optional `url` is the
 * source-video URL — it drives the yt-<videoId-hash> article id (the SAME
 * identity a successful fetch derives, so the two paths dedupe to one
 * article) and the provenance "open original" link; it is provenance ONLY.
 *
 * Throws `IngestionError` with the typed `.reason` on any ok:false response
 * OR on a non-2xx HTTP status (the same shared pipeline as every other
 * single-article variant — no fork).
 */
export async function ingestPastedTranscript(
  text: string,
  title: string,
  url?: string,
): Promise<IngestionSuccess> {
  return ingest({
    transcript: {
      text,
      title,
      ...(url !== undefined ? { url } : {}),
    },
  });
}

/**
 * discoverFeed — POST {feedUrl} to /api/ingest and re-validate the feed
 * preview envelope (issue #121). The Discover subscription candidate: the
 * server runs the SAME SSRF-guarded safeFeedFetch + bounded parse and
 * returns the FeedPreview ok-variant; this wrapper re-validates it through
 * the widened IngestionResponseSchema (the T-12-10 full-envelope parse —
 * the network is a trust boundary, STATE-04) and returns the validated
 * preview. NO persistence happens here: the caller saves the subscription
 * only after this response validates (an invalid candidate is refused
 * without saving — the D7-07 save-after-validate discipline).
 *
 * Throws `IngestionError` with the typed `.reason` on any ok:false response
 * OR on a non-2xx HTTP status; a malformed envelope throws ZodError (the
 * caller's catch-all surfaces the calm server-error copy).
 */
export async function discoverFeed(feedUrl: string): Promise<FeedPreview> {
  let res: Response;
  try {
    res = await postIngest("/api/ingest", { feedUrl }, "feed");
  } catch {
    // A raw network failure (offline, DNS, abort) is the cataloged
    // "fetch-failed" — the honest "Couldn't reach this feed." copy, not
    // the catch-all server-error (issue #123 stale-state voice).
    throw new IngestionError("fetch-failed");
  }

  const json = await readIngestResponse(res);

  // The full envelope parse (the ingestEpub pattern) — validates the feed
  // ok-variant, or the refusal, against the committed contract.
  const parsed = IngestionResponseSchema.parse(json);

  // Typed refusal: ok:false carries the cataloged reason.
  if (!parsed.ok) {
    throw refusalError(parsed);
  }

  // HTTP non-2xx with an ok:true body is a contract violation — refuse
  // rather than trust a partial payload.
  if (!res.ok) {
    throw new IngestionError("server-error");
  }

  // An article/book envelope on a feed call is a contract violation for
  // THIS call (the 12-01 narrowing rule, mirrored from ingest()).
  if (!("feed" in parsed)) {
    throw new IngestionError("server-error");
  }

  return FeedPreviewSchema.parse(parsed.feed);
}

/**
 * Private ingest — the shared POST + parse + throw pipeline. ingestUrl,
 * ingestHtml, ingestMarkdown, ingestPdf, and ingestPastedTranscript all
 * delegate here. The body is always exactly one of {url} | {url,
 * preferredLanguages} | {html} | {markdown, filename?} | {pdf, filename?} |
 * | {transcript: {text, title, url?}} (IngestionRequestSchema on the server
 * enforces
 * this, but the client constructs the body so the contract is by
 * construction).
 *
 * STATE-04 defense-in-depth: the network response is RE-VALIDATED through
 * `ArticleSchema.parse`. A server that returns a malformed article (whether
 * by bug or by tampering) is refused on the client read path. This is the
 * second Zod parse — the server already parsed at ingest time (07-05).
 */
async function ingest(
  body:
    | { url: string }
    | { url: string; preferredLanguages: string[] }
    | { html: string }
    | { markdown: string; filename?: string }
    | { pdf: string; filename?: string }
    | StagedUploadRequest
    | { epub: string; filename?: string }
    | { transcript: { text: string; title: string; url?: string } },
): Promise<IngestionSuccess> {
  const res = await postIngest("/api/ingest", body);
  const json = await readIngestResponse(res);

  // Typed refusal: ok:false carries the cataloged reason.
  if (!json.ok) {
    throw refusalError(json);
  }

  // HTTP non-2xx with an ok:true body is a contract violation — refuse
  // rather than trust a partial payload.
  if (!res.ok) {
    throw new IngestionError("server-error");
  }

  // Phase 12 (Plan 12-01 Task 2): the envelope widened with a second
  // {ok:true, book, articles, skippedCount} variant (ING-05). The
  // single-article wrappers only accept the article variant — a book
  // envelope arriving here is a contract violation for THIS call, refused
  // as the catch-all server-error (the ingestEpub wrapper with its
  // book-shaped return lands in 12-04).
  if (!("article" in json)) {
    throw new IngestionError("server-error");
  }

  // STATE-04 re-validation. ArticleSchema.parse throws ZodError on a
  // malformed article; the caller's catch-all surfaces "Something went
  // went wrong. Try again." (server-error copy). This is the load-bearing
  // defense against a tampered or buggy server response.
  const article = withCheckedBlockPages(ArticleSchema.parse(json.article));

  // Phase 20 (20-02 Task 3) — the SAME discipline for the asset envelope:
  // the single-article path narrows by key (it never runs the full
  // IngestionResponseSchema parse), so the assets field gets its own
  // Zod-at-network-boundary parse here, then the crypto re-validation
  // (decode + byteLength + assetId re-hash — Pitfall 10) before exposure.
  const envelopeAssets = z.array(AssetEnvelopeSchema).parse(json.assets ?? []);
  const assets = await validateEnvelopeAssets(envelopeAssets);
  const pdf = pdfEvidenceFor((json as { pdf?: unknown }).pdf, article);

  return { article, confidence: json.confidence, assets, ...(pdf !== undefined ? { pdf } : {}) };
}
