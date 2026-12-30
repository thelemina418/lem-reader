// src/content/schema.ts
// Frozen Zod document model for Lem Reader (D-04 inline marks, D-06 identity,
// D-05 coordinate substrate). Lifted from 01-RESEARCH.md §Code Examples
// "Normalized Block Schema" with the locked design choices enforced.
//
// Security boundaries (Pitfall 5): every URL field carries a scheme allow-list
// refinement so javascript:/data:/file:/vbscript: hrefs are rejected at parse
// time, before they can reach the renderer.
//
// Recursive types (Pitfall 7): BlockquoteBlock.children and ListItem.content
// reference Block recursively. Zod's getter form handles runtime laziness, but
// TS cannot infer a self-referential const without a type annotation. We use
// the Zod-documented two-pass pattern: hand-write the recursive Block union,
// then annotate `BlockSchema: z.ZodType<Block>`. The hand-written type mirrors
// the discriminatedUnion below and is validated by tests/unit/schema.test.ts.
import { z } from "zod";

// ── URL scheme allow-lists (Pitfall 5 — stored XSS defense at the boundary) ──

/** http/https/mailto — for clickable link hrefs (mailto is valid in articles). */
const linkableUrl = z
  .string()
  .url()
  .refine((u) => /^(https?|mailto):$/i.test(new URL(u).protocol), {
    message: "Only http, https, mailto schemes allowed",
  });

/** http/https only — for figure sources and provenance sourceUrl (no mailto/data).
 * Exported so `src/ingestion/types.ts` can reuse the SAME refinement (single
 * source of truth for the URL-safety refinement — the Phase 7 ingestion
 * envelope imports this rather than re-declaring it inline). */
export const httpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:$/i.test(new URL(u).protocol), {
    message: "Only http and https schemes allowed",
  });

// ── D-04: locked inline mark set (link, code, strong, em + footnote-ref #55) ──

export const LinkMark = z.object({
  type: z.literal("link"),
  href: linkableUrl, // Security: scheme allow-list (Pitfall 5)
  title: z.string().optional(),
});
export const CodeMark = z.object({ type: z.literal("code") });
export const StrongMark = z.object({ type: z.literal("strong") });
export const EmMark = z.object({ type: z.literal("em") });
/** Spec #66 / issue #55 — the inline Footnote reference (the fifth member of
 * the locked mark set). The run's text is the publisher's marker ("1",
 * "[12]", "†") and stays in the D-05 stream; `footnoteId` names the note in
 * the controlled `fn-<n>` format (DOM-clobbering guard, Pitfall 4), and
 * `occurrence` (1-based, document order per note) gives each reference its
 * own controlled anchor identity — see src/content/footnoteReferences.ts. */
export const FootnoteRefMark = z.object({
  type: z.literal("footnote-ref"),
  footnoteId: z.string().regex(/^fn-\d+$/),
  occurrence: z.number().int().min(1).default(1),
});
export const Mark = z.union([LinkMark, CodeMark, StrongMark, EmMark, FootnoteRefMark]);

export const InlineRun = z.object({
  text: z.string().min(1),
  marks: z.array(Mark).default([]),
});

// ── Block kinds — discriminated union (O(1) parse + clean TS narrowing) ─────

export const HeadingBlock = z.object({
  kind: z.literal("heading"),
  level: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
  ]), // Pitfall 10 — heading-order guard at parse time
  content: z.array(InlineRun),
});

export const ParagraphBlock = z.object({
  kind: z.literal("paragraph"),
  content: z.array(InlineRun),
});

export const BulletedListBlock = z.object({
  kind: z.literal("bulleted-list"),
  items: z.array(
    z.object({
      // recursive: a list item contains blocks (getter form — Pitfall 7)
      get content() {
        return z.array(BlockSchema);
      },
    }),
  ),
});

export const NumberedListBlock = z.object({
  kind: z.literal("numbered-list"),
  items: z.array(
    z.object({
      get content() {
        return z.array(BlockSchema);
      },
    }),
  ),
  start: z.number().int().min(1).default(1),
});

/** Phase 20 (D20-12) — the local-asset reference arm of FigureBlock.src.
 * `asset:img-<12 lowercase hex>`: the img- prefix is the D7-07 shortHash
 * locality precedent; the regex-locked shape means the union can never
 * smuggle a javascript:/data: URI through this arm (Pitfall 5 discipline
 * survives at parse time). Exported for the asset-id construction contract
 * (server/fetchImageAsset.ts) and renderer discrimination. */
export const assetRef = z.string().regex(/^asset:img-[a-z0-9]{12}$/);

/** Phase 20 (20-RESEARCH Pattern 2) — the three figure states, all ONE block
 * kind (D20-06 — no new block kinds):
 *   - legacy row:  src = remote httpUrl (hydration-only; the renderer NEVER
 *     fetches it — IMG-03 for pre-v2.1 articles)
 *   - accepted:    src = asset:img-… (+ optional originalSrc/width/height)
 *   - refused:     src omitted (alt + caption render with the placeholder)
 * `width`/`height` are the D20-13 orientation-corrected intrinsic pixels the
 * pagination reserved box consumes; `originalSrc` is provenance/diagnostic
 * (D20-12) — where the bytes came from, never a fetch target. alt + caption
 * are byte-identical in every state (D-05 substrate; D19-01 caption marks). */
export const FigureBlock = z.object({
  kind: z.literal("figure"),
  alt: z.string(), // required for accessibility
  // D20-12 + D20-02: union has NO arm for data: URIs (one no-exceptions
  // media boundary, Pitfall 5) and no arm for javascript:/file:/vbscript:.
  src: z.union([httpUrl, assetRef]).optional(), // refused figures omit src
  originalSrc: httpUrl.optional(), // provenance only (D20-12)
  width: z.number().int().min(1).optional(), // D20-13 intrinsic px
  height: z.number().int().min(1).optional(), // D20-13 intrinsic px
  caption: z.array(InlineRun).default([]),
});

export const CodeBlock = z.object({
  kind: z.literal("code-block"),
  language: z.string().optional(), // e.g. "ts", "py" — for future highlighting
  source: z.string(),
});

export const FootnoteReferenceBlock = z.object({
  kind: z.literal("footnote-reference"),
  footnoteId: z.string().regex(/^fn-\d+$/), // controlled id format (Pitfall 4)
  marker: z.string(), // visible text, e.g. "[1]"
});

export const UnsupportedBlock = z.object({
  kind: z.literal("unsupported"),
  originalKind: z.string(), // internal, for diagnostics
  plainDescription: z.string().min(1), // human-written, user-facing
});

/** Spec #81 / ADR 0015 — the embed card: what the article shows in place of
 * embedded content from another service, captured when the article was added.
 * Its own block kind, never a figure or quotation variant (ADR 0015's
 * rejected option), so it can never be mistaken for the author's own words.
 * Every content field is an optional addition ("no article schema version"):
 * a card that captured nothing is just kind + provider + url + capture.
 *
 *   - `embedKind`: what opening it gives the reader (`kind` is the union
 *     discriminator, hence the prefix).
 *   - `provider.id`: the stable id; `provider.name` is what the reader sees —
 *     for `unknown` it is the source's own site name.
 *   - `url`: the original's canonical http(s) address (a YouTube /embed/ or
 *     nocookie address is stored as its watch URL, start time kept).
 *   - `title` (video caption-like) and `text` (post paragraphs) are reading
 *     text: the text stream holds title then text and nothing else.
 *   - `thumbnail` mirrors a figure's image, but its `src` is a stored asset
 *     reference or absent — never a remote URL (no remote fetch while reading).
 *   - `capture`: `captured` (provider lookup), `from-markup` (the page's own
 *     markup supplied the content), `not-captured` (only a link is known; the
 *     card shows its own notice). */
export const EMBED_PROVIDER_IDS = [
  "youtube",
  "vimeo",
  "x",
  "bluesky",
  "mastodon",
  "instagram",
  "tiktok",
  "spotify",
  "unknown",
] as const;
export const EmbedProviderId = z.enum(EMBED_PROVIDER_IDS);
export const EmbedCaptureState = z.enum(["captured", "from-markup", "not-captured"]);

export const EmbedCardBlock = z.object({
  kind: z.literal("embed-card"),
  embedKind: z.enum(["video", "post", "other"]),
  provider: z.object({ id: EmbedProviderId, name: z.string().min(1) }),
  url: httpUrl,
  author: z
    .object({
      name: z.string().min(1),
      handle: z.string().min(1).optional(),
      url: httpUrl.optional(),
    })
    .optional(),
  title: z.array(InlineRun).min(1).optional(),
  text: z.array(z.array(InlineRun).min(1)).min(1).optional(),
  publishedAt: z.string().datetime().optional(),
  thumbnail: z
    .object({
      src: assetRef.optional(), // absent = no stored image (refused or none)
      originalSrc: httpUrl.optional(), // provenance only, never a fetch target
      alt: z.string(),
      width: z.number().int().min(1).optional(),
      height: z.number().int().min(1).optional(),
    })
    .optional(),
  mediaNotShown: z.literal(true).optional(),
  capture: EmbedCaptureState,
});

// ── Recursive Block union (two-pass — Pitfall 7) ────────────────────────────
// Hand-written to give TS a concrete type for the self-referential fields
// (Blockquote.children, ListItem.content). The const below is annotated
// `: z.ZodType<Block>` so z.infer yields this precise union, not `unknown`.

type HeadingT = z.infer<typeof HeadingBlock>;
type ParagraphT = z.infer<typeof ParagraphBlock>;
type FigureT = z.infer<typeof FigureBlock>;
type CodeT = z.infer<typeof CodeBlock>;
type FootnoteRefT = z.infer<typeof FootnoteReferenceBlock>;
type UnsupportedT = z.infer<typeof UnsupportedBlock>;
type EmbedCardT = z.infer<typeof EmbedCardBlock>;

export const BlockquoteBlock = z.object({
  kind: z.literal("blockquote"),
  // recursive: a blockquote contains blocks (getter form — Pitfall 7)
  get children() {
    return z.array(BlockSchema);
  },
});

export type Block =
  | HeadingT
  | ParagraphT
  | { kind: "blockquote"; children: Block[] }
  | { kind: "bulleted-list"; items: { content: Block[] }[] }
  | { kind: "numbered-list"; items: { content: Block[] }[]; start: number }
  | FigureT
  | CodeT
  | FootnoteRefT
  | UnsupportedT
  | EmbedCardT;

export const BlockSchema: z.ZodType<Block> = z.discriminatedUnion("kind", [
  HeadingBlock,
  ParagraphBlock,
  BlockquoteBlock,
  BulletedListBlock,
  NumberedListBlock,
  FigureBlock,
  CodeBlock,
  FootnoteReferenceBlock,
  UnsupportedBlock,
  EmbedCardBlock,
]);

// ── Footnote bodies — participate in the coordinate stream at the footnotes region ──

// Issue #59 — a Footnote can hold several paragraphs. `content` is the note's
// FIRST paragraph (a stored single-content note parses as a one-paragraph
// note, byte-identically); `laterParagraphs` carries the rest and is ABSENT
// for a one-paragraph note, so single-paragraph rows and exports are
// unchanged. Read a note's paragraphs through `footnoteParagraphs`
// (src/content/footnoteBody.ts), never the fields directly.
export const FootnoteBody = z.object({
  id: z.string().regex(/^fn-\d+$/), // Pitfall 4 — DOM clobbering guard
  content: z.array(InlineRun),
  laterParagraphs: z.array(z.array(InlineRun)).min(1).optional(),
});

// ── Work structure (issue #236 — stable chapter/reading-part destinations) ──
// An OPTIONAL versioned content-division snapshot on the article record. It
// is a destination map over the canonical source — never page layout: page
// counts change with typography, structural destinations do not. Destinations
// are revision-scoped source ranges (block span + optional intra-block
// grapheme bounds + canonical D-05 offsets), so duplicate headings stay
// distinct and page indices are never identity. Generated reading parts are
// honest subdivisions (`titleSource: "generated"`, title "Part N") and are
// never conflated with chapters; publisher-authored evidence and heading-
// derived sections are the only chapter title sources.

export const WORK_STRUCTURE_SCHEMA_VERSION = 1;

export const StructureDestinationSchema = z.object({
  /** Deterministic range-encoded id — `ch-<startBlock>.<g|b>` /
   * `pt-<startBlock>.<g|b>` ("b" = block start). Unique within one structure
   * because destinations tile the source exactly; stable across typography,
   * reloads, and devices because the range is. Titles/ordinals are NEVER
   * identity. */
  id: z.string().regex(/^(?:ch|pt)-\d+\.(?:b|\d+)$/),
  kind: z.enum(["chapter", "part"]),
  title: z.string().min(1),
  /** Where the title came from: publisher outline evidence or a canonical
   * heading for chapters; generated parts always say "generated". */
  titleSource: z.enum(["publisher", "heading", "generated"]),
  /** Parts carved out of a chapter point at that chapter's id. Absent on
   * chapters and on work-level parts (a headingless work has no chapters —
   * its parts stand alone rather than inventing one). */
  parentChapterId: z.string().optional(),
  /** Body block range [startBlock, endBlock) — endBlock EXCLUSIVE, the
   * BlockWindow semantics. */
  startBlock: z.number().int().nonnegative(),
  endBlock: z.number().int().positive(),
  /** Intra-block D-05 start within blocks[startBlock]; absent = block start. */
  startGrapheme: z.number().int().nonnegative().optional(),
  /** Intra-block D-05 exclusive end within blocks[endBlock - 1]; absent =
   * full block. */
  endGrapheme: z.number().int().positive().optional(),
  /** Canonical D-05 offsets — startOffset inclusive, endOffset exclusive.
   * The LAST destination's endOffset is exactly the work's totalGraphemes,
   * so trailing text, zero-text visual blocks, separators, and footnote
   * bodies stay covered (coordinate glue belongs to the earlier range). */
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
});
export type StructureDestination = z.infer<typeof StructureDestinationSchema>;

/** Spec #68 — the text-stamp fingerprint a stored record's coordinates
 * were saved against (src/content/sameText.ts): the applied corrections, or
 * a PDF repair of the original (#78). Absent = the original as ingested —
 * so rows saved against an unchanged original stay byte-identical. One
 * fragment for every record that carries it (the work-structure snapshot,
 * reading positions, highlights). */
export const TextFingerprintSchema = z.string().min(1).optional();

/** #144 — the cross-device identity of the original as ingested that a
 * stored record's coordinates were saved against (`textIdOf`,
 * src/content/sameText.ts). Optional: records saved before #144 omit it and
 * are compared by revision and fingerprint alone. */
export const TextIdSchema = z.string().min(1).optional();

export const WorkStructureSchema = z.object({
  schemaVersion: z.literal(WORK_STRUCTURE_SCHEMA_VERSION), // STATE-04 migration hook
  /** Derivation algorithm stamp. An ESTABLISHED snapshot is frozen — readers
   * never re-derive over it (a future generator bump must not renumber an
   * existing work's parts). */
  generatorVersion: z.number().int().min(1),
  /** The article revision the ranges were derived from. Validation refuses
   * any snapshot whose revision or ranges do not match the row's canonical
   * content. */
  revision: z.number().int().min(1),
  fingerprint: TextFingerprintSchema,
  textId: TextIdSchema,
  /** Ordered destinations tiling [0, totalGraphemes) exactly — no gaps, no
   * overlaps, source order. */
  destinations: z.array(StructureDestinationSchema).min(1),
});
export type WorkStructure = z.infer<typeof WorkStructureSchema>;

// ── Provenance ───────────────────────────────────────────────────────────────

export const Provenance = z.object({
  // D7-08 + Pitfall 9: sourceUrl is `.optional()` so paste-HTML articles
  // (ING-02) — which have no canonical source URL — can omit it. Existing v1.0
  // fixtures always supply it, so they parse identically (additive change,
  // source-compatible). The renderer's "open original" affordance hides when
  // sourceUrl is absent (07-06). originalHtmlHash still provides traceability
  // for paste-sourced articles.
  sourceUrl: httpUrl.optional(), // scheme-allow-listed when present (Pitfall 5)
  sourceAliases: z.array(httpUrl).optional(), // resolved input URLs; additive local metadata
  title: z.string().min(1),
  author: z.string().optional(),
  publishedAt: z.string().datetime().optional(),
  retrievedAt: z.string().datetime(),
  originalHtmlHash: z.string(), // SHA-256 of source HTML, for traceability
  license: z.string().optional(),
});

// ── Article ──────────────────────────────────────────────────────────────────

// ── Phase 7 ingestion metadata (D7-02, D7-08) ───────────────────────────────
// Additive sub-schemas introduced by Phase 7. Backward-compatible with v1.0
// fixtures by construction: ArticleSchema.ingestionMeta is `.optional()`, so a
// v1.0 fixture (which omits the field) hydrates to `undefined` on read — the
// Pitfall 9 `.optional()`/`.default()` migration mechanism mirroring
// ReaderSettingsSchema.readingMode at L233-237. The compositeLibraryRepository
// (07-06) synthesizes { source: "fixture" } for display only; the canonical
// v1.0 row never carries ingestionMeta.

/** ArticleSourceSchema — D7-08 + D8-15 + D8-16 origin discriminator. The enum
 * is CLOSED; future phases widen it additively ("pdf" Phase 11, "epub-chapter"
 * Phase 12). Phase 8 adds "markdown" (D8-16 — `.md` upload via
 * markdownToBlocks) and "html-upload" (D8-15 — `.html` file-upload reuses the
 * paste path but carries a distinct badge per D8-02). Both widenings are
 * anticipated by ARCHITECTURE.md L390 and are forward-compatible. */
export const ArticleSourceSchema = z.enum([
  "fixture",
  "url",
  "paste",
  "markdown", // Phase 8 — D8-16 (.md upload via markdownToBlocks)
  "html-upload", // Phase 8 — D8-15 (.html file-upload; paste textarea stays as "paste")
  "pdf", // Phase 11 — ING-04 (.pdf upload via pdfToBlocks)
  "epub-chapter", // Phase 12 — ING-05 (.epub upload via epubToBooks; one article per chapter, Option A)
  "youtube", // Issue #39 — transcript-as-article (InnerTube captions via server/youtubeTranscript.ts)
]);
export type ArticleSource = z.infer<typeof ArticleSourceSchema>;

// ── Issue #39 (decision #26) — transcript block-keyed timing metadata ────────

/** YOUTUBE_VIDEO_ID_REGEX — the canonical 11-character YouTube video id
 * alphabet (A-Za-z0-9_-). Lives HERE (not in src/ingestion/youtube.ts, which
 * re-exports it) because TranscriptMetaSchema below validates videoId with it
 * and the /src→ingestion import direction is forbidden — ingestion imports
 * content, never the reverse (the httpUrl single-source-of-truth precedent
 * above). Server/youtubeTranscript.ts keeps consuming it via the re-export. */
export const YOUTUBE_VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

/** BCP47_LANGUAGE_TAG_REGEX — a pragmatic BCP-47 language-tag shape:
 * language subtag (2-3 alpha), optional script (4 alpha), optional region
 * (2 alpha or 3 digits — "en", "pt-BR", "zh-Hans", "zh-Hant-TW", "es-419"),
 * optional variant subtags (5-8 alphanumerics). Deliberately NOT the full
 * RFC 5646 grammar (grandfathered and private-use primary subtags excluded)
 * — the boundary's job is refusing junk strings, not certifying compliance.
 * Decision #26: captionLanguage carries the chosen track's FULL code here,
 * so it is validated as a language tag, not merely min(1). */
export const BCP47_LANGUAGE_TAG_REGEX =
  /^[A-Za-z]{2,3}(-[A-Za-z]{4})?(-(?:[A-Za-z]{2}|\d{3}))?(-[A-Za-z0-9]{5,8})*$/;

/** TranscriptSegmentAnchorSchema — ONE block-keyed timestamp: `blockIndex`
 * indexes the article's persisted `blocks` array (stable per revision — the
 * same stability the pagination annotations depend on; any future change that
 * re-derives blocks must re-derive `segments` with them), `startMs` is the
 * block's start time. START-only granularity (decision #26): a block's end
 * time is derivable from the next mapped block's start (the last ends at
 * `durationSeconds`). Timestamps are metadata — NEVER rendered, never part of
 * normalizeText — so selectors, highlights, and reading position are
 * untouched. */
export const TranscriptSegmentAnchorSchema = z.object({
  blockIndex: z.number().int().min(0),
  startMs: z.number().int().min(0),
});
export type TranscriptSegmentAnchor = z.infer<typeof TranscriptSegmentAnchorSchema>;

/** TranscriptMetaSchema — the cohesive optional `ingestionMeta.transcript`
 * object (decision #26). Block-keyed metadata on the additive bag, NOT new
 * block fields: the block unions stay untouched (D20-06 — no new block
 * kinds). `captionSource` distinguishes human tracks from auto-generated ASR
 * (which forces `extractionConfidence: "low"` — never a silent upgrade to
 * trusted); "pasted" marks a transcript the reader pasted manually (the
 * youtube-bot-check fallback) — it ALSO forces "low" (unverified provenance).
 * `captionLanguage` is the chosen track's full BCP-47 code (the article's
 * `lang` carries its base language); "und" is the honest value when the
 * paste's language is unknowable. Nothing here is Dexie-indexed — the
 * bookId/chapterIndex additive precedent (no schema bump). */
export const TranscriptMetaSchema = z.object({
  videoId: z.string().regex(YOUTUBE_VIDEO_ID_REGEX),
  durationSeconds: z.number().int().min(0),
  captionSource: z.enum(["manual", "asr", "pasted"]),
  captionLanguage: z.string().regex(BCP47_LANGUAGE_TAG_REGEX), // decision #26: BCP-47, validated at the boundary
  segments: z.array(TranscriptSegmentAnchorSchema),
});
export type TranscriptMeta = z.infer<typeof TranscriptMetaSchema>;

/** IngestionMetaSchema — derived per-article metadata written at ingest time.
 * Shape per 07-RESEARCH.md §IngestionMeta/ArticleSource Schema L566-574.
 * `extractionConfidence` is two-state "high" | "low" (ADR-0003): readable
 * text is never refused — thin/imperfect extraction admits flagged "low";
 * the only content-based web refusal left is ZERO extracted blocks (the
 * client sees that as the failure envelope reason `extraction-unsupported`). */
/** Issue #121 — one PDF outline chapter entry: the block its destination
 * landed on and the outline's own title text (capped at ingest). */
export const OutlineChapterSchema = z.object({
  blockIndex: z.number().int().min(0),
  title: z.string().max(1000),
});
export type OutlineChapter = z.infer<typeof OutlineChapterSchema>;

/** Issue #191 — a PDF outline entry whose destination landed on no block
 * (the shape a landed entry extends with its block index — issue #208):
 * the outline's own title and its depth in the outline tree (top level = 0).
 * Kept so the publisher's entry is never dropped without trace. */
export const UnplacedOutlineEntrySchema = z.object({
  title: z.string().max(1000),
  depth: z.number().int().min(0).max(64),
});
export type UnplacedOutlineEntry = z.infer<typeof UnplacedOutlineEntrySchema>;
/** The most unplaced entries an article keeps (a bomb-stopper far above any
 * real book's bookmarks; ingest keeps the first this many). */
export const MAX_UNPLACED_OUTLINE_ENTRIES = 5000;

export const IngestionMetaSchema = z.object({
  source: ArticleSourceSchema,
  // D7-08 + D8-15: origin discriminator widens additively. "upload" covers
  // BOTH markdown + html-upload (both come from the file picker); the
  // `source` field carries the format distinction. Hides "open original"
  // for paste + upload (neither has a canonical sourceUrl).
  origin: z.enum(["url", "paste", "upload"]).optional(),
  sourceUrl: httpUrl.optional(), // D7-08: Provenance.sourceUrl mirror (present for url; absent for paste/upload)
  originalHtmlHash: z.string(), // SHA-256 of fetched/pasted/uploaded source bytes — traceability
  fetchedAt: z.string().datetime().optional(), // ISO-8601 (present for url; absent for paste/upload)
  extractionConfidence: z.enum(["high", "low"]), // the derived signal; two-state per ADR-0003 ("low" = admitted flagged)
  extractionWarnings: z.array(z.string()).default([]), // e.g. "3 unsupported blocks omitted"
  // ADR-0003 — true when the round-trip anchor probe found ambiguous samples:
  // the text is fully readable, but highlight anchoring may be unreliable on
  // it. The reader sees "Highlights may be unreliable on this article."
  // Additive-optional (Pitfall 9): absent = false, existing rows unchanged.
  annotationsDegraded: z.boolean().optional(),
  // Issue #120 / ADR 0016 — 1-based numbers of the PDF pages whose reading
  // order was worked out from the layout without confidence. The reader sees
  // "The reading order on pages 1 and 20 was worked out from the layout and
  // may be out of sequence." Additive-optional (Pitfall 9): absent = every
  // page confident (and every non-PDF source), existing rows unchanged.
  readingOrderUncertainPages: z.array(z.number().int().min(1)).optional(),
  // Issue #121 / ADR 0016 — the PDF outline's chapter entries (top level, or
  // the children of a single wrapping entry), each with the block its
  // destination landed on and the outline's own title text. Position
  // evidence for the work structure's chapters, stored so every re-derivation
  // (legacy rows, corrections, repair) finds the same boundaries and ids.
  // Additive-optional (Pitfall 9): absent = no usable outline, and every
  // non-PDF source.
  outlineChapters: z.array(OutlineChapterSchema).optional(),
  // Issue #191 — the PDF outline's entries (any depth) whose destination
  // landed on no block, in outline order. Ingest evidence: nothing records
  // the publisher's entry otherwise. Additive-optional (Pitfall 9): absent =
  // every entry landed, no outline, and every non-PDF source.
  unplacedOutlineEntries: z
    .array(UnplacedOutlineEntrySchema)
    .max(MAX_UNPLACED_OUTLINE_ENTRIES)
    .optional(),
  // Issue #234 / ADR 0027 — the 1-based PDF page each block came from, one
  // entry per block of the STORED (uncorrected) article, in block order.
  // Ingest evidence: Printed pages use it to keep the reader's place when
  // they switch between the text and the PDF's own pages. Reprocessing
  // re-derives it (adoptCandidate takes the fresh ingestionMeta whole);
  // corrections never rewrite it (they layer over the original, ADR 0014).
  // Positions ON the page stay out of the text model. Additive-optional
  // (Pitfall 9): absent = a PDF added before #234 (it gains the evidence
  // only through reprocessing) and every non-PDF source.
  blockPages: z.array(z.number().int().min(1)).optional(),
  // Phase 12 (Plan 12-01 Task 2) — ARCHITECTURE L401-402: epub-chapter
  // articles carry their book + position within it. Additive-optional;
  // existing rows parse unchanged (absent fields — Pitfall 9 backward-compat,
  // the same mechanism as `source`-era widenings above).
  bookId: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(), // FK → BookSchema.id (grouping reads key on this)
  chapterIndex: z.number().int().min(0).optional(), // position within BookSchema.chapterArticleIds (admitted order — D12-10/D12-11 numbering)
  // Issue #39 (decision #26) — block-keyed transcript timing for youtube
  // articles. Additive-optional (Pitfall 9 — every non-youtube row omits the
  // field and hydrates to `undefined`, the bookId/chapterIndex mechanism
  // above); timestamps live HERE, never in blocks, never rendered.
  transcript: TranscriptMetaSchema.optional(),
});
export type IngestionMeta = z.infer<typeof IngestionMetaSchema>;

export const ArticleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), // stable slug; never the source URL (D-06)
  revision: z.number().int().min(1), // monotonic (D-06)
  lang: z.string().min(2), // BCP-47, e.g. "en", "en-US", "ja" — drives Intl.Segmenter locale
  provenance: Provenance,
  blocks: z.array(BlockSchema).min(1),
  footnotes: z.array(FootnoteBody).default([]),
  // Phase 7 — additive. v1.0 fixtures omit this field and parse to `undefined`
  // (Pitfall 9 backward-compat). Ingester path (07-05) always supplies it.
  ingestionMeta: IngestionMetaSchema.optional(),
  // Phase 8 — D8-05..D8-08 + RESEARCH §Pattern 2: document tags denormalized
  // on the article row. Additive; v1.0 fixtures + Phase 7 rows omit the field
  // and hydrate to `[]` via `.default([])` (Pitfall 9 backward-compat — same
  // migration mechanism as `ingestionMeta` above + readingMode at L280).
  // Plan 02 builds the tag store + the `*tags` Dexie multi-entry index on top
  // of this field; Plan 01 only lands the schema field so Plan 02 is additive.
  tags: z.array(z.string().min(1)).default([]).optional(),
  // Phase 17 (META-01..04, D17-12/D17-04) — reader-owned display overrides.
  // Additive-optional so existing rows parse unchanged (Pitfall 9 hydration,
  // the same mechanism as ingestionMeta above + tags); overrides travel
  // INSIDE the article record (D17-12), never a separate table or bundle
  // block. min(1) makes the empty-string override UNREPRESENTABLE (D17-04):
  // no override can ever produce an untitled article (canonical
  // provenance.title is min(1)), and an empty author field means
  // no-author-override, not an empty-string override.
  readerTitle: z.string().min(1).optional(),
  readerAuthor: z.string().min(1).optional(),
  // Reader-owned display overrides for the provenance date and source link
  // (the readerTitle/readerAuthor mechanism extended: same additive-optional
  // Pitfall 9 hydration, same min-guard discipline — a blank publishedAt or
  // sourceUrl is unrepresentable, and clearing an override means the key is
  // omitted from the whole-row put). readerPublishedAt stays ISO datetime so
  // every consumer can feed it to the shared formatters unchanged; the edit
  // dialog converts a date-only input to UTC-noon ISO (the reader knows the
  // day, not the clock time). readerSourceUrl is httpUrl like its canonical
  // mirror — it corrects the "Originally published at {domain}" link only.
  readerPublishedAt: z.string().datetime().optional(),
  readerSourceUrl: httpUrl.optional(),
  // Issue #236 — the OPTIONAL versioned structural snapshot (chapters and
  // generated reading parts) over this article's canonical content. Rides the
  // row (the readerTitle mechanism — never a separate table or bundle block),
  // so backup round trips preserve structural destinations with no new
  // envelope block. Additive-optional (Pitfall 9): legacy rows, bundled
  // fixtures, and pre-#236 bundles omit the field and derive the structure
  // from canonical content instead. Persistence is lazy and revision-guarded
  // (structureStore.saveWorkStructure — a partial row update that can never
  // clobber a concurrent reader-metadata edit), and import validates
  // revision/range compatibility against the winning row before accepting a
  // snapshot (an invalid snapshot is stripped, never trusted as structure).
  structure: WorkStructureSchema.optional(),
  // Spec #68 / #78 — set by an explicit PDF repair, which rewrites block
  // kinds without a revision bump: the repaired original's own text identity
  // (src/content/sameText.ts), so records saved against the unrepaired
  // original are never trusted for the repaired one. Absent = never
  // repaired (or recovered). Additive-optional (Pitfall 9).
  repairStamp: z.string().min(1).optional(),
  // Issue #114 — the IMMUTABLE added-to-library stamp (Recently added is the
  // trustworthy default order for the mixed article+book list). Stamped ONCE
  // at the save seams (DexieLibrarySource.save / saveBook) the moment the row
  // first enters the library, never updated afterwards; it rides the export/
  // import bundle via ArticleSchema composition, so the date survives a round
  // trip. Additive-optional (Pitfall 9): legacy rows and bundled fixtures
  // omit the field and hydrate to `undefined` — NO historical date is ever
  // invented; undated rows follow dated ones in stable relative order (the
  // libraryOrder policy). Not a conflict dimension (metadataDiffers reads
  // only the reader-override keys), and the v3 Dexie `addedAt` index
  // (db.ts) already reserved the slot.
  addedAt: z.string().datetime().optional(),
  // Issue #234 (ADR 0027, CONTEXT.md "Printed pages") — the reader turned on
  // Printed pages for this PDF article: Keepbook keeps its PDF (the
  // keptFiles store, keyed by this id) and offers its own pages beside the
  // text. A reader choice, never guessed: Reprocessing carries it over
  // (READER_OWNED) and it travels in export/import with the kept file. Set
  // only on a standalone PDF article; a PDF book's chapters are covered by
  // the book's own flag. Additive-optional (Pitfall 9): absent = off.
  printedPages: z.literal(true).optional(),
  // Issue #234 (ADR 0027) — the view this article was last read in, so it
  // opens there again: "printed-pages" while Printed pages are on (for this
  // article, or for its PDF book). Absent = the text. A reader choice like
  // printedPages above. Additive-optional (Pitfall 9).
  lastView: z.literal("printed-pages").optional(),
});

// Inferred types — also re-exported from types.ts. Schemas are the single
// source of truth (Zod-at-boundary); never hand-write a parallel type for
// non-recursive shapes. Block is hand-written above ONLY because Zod cannot
// infer a self-referential const without a type annotation (Pitfall 7).
export type CanonicalArticle = z.infer<typeof ArticleSchema>;
export type InlineRun = z.infer<typeof InlineRun>;

// ── Book (Phase 12 — ING-05, Option A: one article per chapter + thin record) ─

/** Issue #208 — one chapter start of a PDF book: the block it starts at,
 * found by its text (the quote of the whole block, the highlight shape —
 * never a block index, so the choice survives Reprocessing), the chapter's
 * name, whether the reader left the chapter out, and whether the start
 * block is the chapter's own title heading (shown as the chapter's title,
 * not repeated in its text — the D11-09 doubled-title rule). */
export const PdfChapterStartSchema = z.object({
  quote: z.object({
    prefix: z.string(),
    exact: z.string().min(1),
    suffix: z.string(),
  }),
  title: z.string().min(1).max(1000),
  leftOut: z.boolean().optional(),
  titleBlock: z.boolean().optional(),
});
export type PdfChapterStart = z.infer<typeof PdfChapterStartSchema>;

/** Issue #208 — the most chapter starts a choice holds (a bomb-stopper:
 * far above any real book's chapter count). */
export const MAX_CHAPTER_CHOICES = 2000;

/** Issue #208 (ADR 0023) — the reader's chapter choice for a book.
 *   - "pdf": the "Chapters from" level chosen in review, every chapter
 *     start in book order, and the pages before the first start (the
 *     opening chapter, present only when the first start is not the
 *     document's first block).
 *   - "epub": per chapter, found by its source document's fingerprint
 *     (the chapter article's provenance.originalHtmlHash), a name the
 *     reader gave it and whether they left it out. An EPUB's chapters are
 *     its own documents, so where they begin is not a choice. */
export const ChapterChoiceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pdf"),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    opening: z
      .object({
        title: z.string().min(1).max(1000),
        leftOut: z.boolean().optional(),
      })
      .optional(),
    starts: z.array(PdfChapterStartSchema).max(MAX_CHAPTER_CHOICES),
  }),
  z.object({
    kind: z.literal("epub"),
    chapters: z
      .array(
        z.object({
          source: z.string().min(1),
          title: z.string().min(1).max(1000).optional(),
          leftOut: z.boolean().optional(),
        }),
      )
      .max(MAX_CHAPTER_CHOICES),
  }),
]);
export type ChapterChoice = z.infer<typeof ChapterChoiceSchema>;

/** BookSchema — the thin book record grouping epub-chapter articles
 * (ARCHITECTURE Pattern 4; shape per 12-RESEARCH.md L565-577 lifted verbatim
 * PLUS two planner additions the sketch omitted: `tags` (D12-04 — tags live
 * on the Book record, mirroring the ArticleSchema.tags Phase 8 mechanism)
 * and `addedAt` (library default-sort + continue-strip ordering)).
 * `chapterArticleIds` is ORDERED — the book's own TOC per D12-06: "Chapter
 * N of M" numbering runs over this list, and `skippedChapterCount` is
 * disclosed additively (D12-11) rather than renumbering it. `source` is the
 * literal "epub-upload" (the only book-producing source in Phase 12). */
export const BookSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), // `epub-<12hex>` — content-hash, dedupe-refuse (D7-07 precedent)
  title: z.string().min(1), // OPF dc:title (spec-REQUIRED; fallback filename)
  authors: z.array(z.string()).default([]), // dc:creator (repeatable; all kept)
  language: z.string().min(2), // OPF dc:language (spec-REQUIRED)
  chapterArticleIds: z.array(z.string().regex(/^[a-z0-9-]+$/)), // ordered — the book's TOC (D12-06)
  publisher: z.string().optional(), // dc:publisher
  publishedDate: z.string().optional(), // dc:date (raw OPF string; publisher formats vary — not datetime-refined)
  identifier: z.string().optional(), // dc:identifier (ISBN/UUID — traceability only)
  skippedChapterCount: z.number().int().min(0).default(0), // D12-11 disclosure derives from this
  // Issue #208 — "pdf-upload": a PDF the reader chose to add as a book
  // (CONTEXT.md "Book"). Additive enum widening; EPUB books are unchanged.
  source: z.enum(["epub-upload", "pdf-upload"]),
  originalFileHash: z.string(), // sha256 of the EPUB bytes
  tags: z.array(z.string().min(1)).default([]).optional(), // D12-04 — tags live on the Book record
  addedAt: z.string().datetime(), // library default-sort + continue-strip ordering stamp
  // Issue #207 (CONTEXT.md "Cover") — the book's cover image: the assetRef
  // BODY (img-<12hex>) of an asset row owned by the BOOK (articleId = the
  // book id), captured at ingest from the cover the EPUB declares.
  // Additive-optional (Pitfall 9): books added before #207, and books that
  // declare no cover, omit it and show a typeset cover instead.
  coverAssetId: z
    .string()
    .regex(/^img-[a-z0-9]{12}$/)
    .optional(),
  // Issue #208 (ADR 0023) — the reader's chapter choice made in Contents
  // review: where a PDF book's chapters begin, which chapters were left
  // out, and the names given to them. A reader choice, not ingest evidence:
  // Reprocessing carries it over, like the display title. Additive-optional
  // (Pitfall 9): books added before #208, and books added without review
  // changes, may omit it.
  chapterChoice: ChapterChoiceSchema.optional(),
  // Issue #220 (#180) — reader-owned display overrides for the book, the
  // article readerTitle/readerAuthor/readerPublishedAt mechanism mirrored:
  // additive-optional (Pitfall 9 — older rows parse unchanged), layered OVER
  // the ingested title/authors/publishedDate, which are never overwritten.
  // min(1) makes a blank override unrepresentable: an absent key means the
  // ingested value. readerAuthor is ONE free-text line (the ingested
  // authors[] stays the list). readerPublishedAt is ISO datetime like the
  // article's; the ingested publishedDate stays the raw OPF string. Read
  // them only through effectiveMetadata's effectiveBook* derivation.
  readerTitle: z.string().min(1).optional(),
  readerAuthor: z.string().min(1).optional(),
  readerPublishedAt: z.string().datetime().optional(),
  // Reader-chosen cover (CONTEXT.md "Cover"): the assetRef BODY of a
  // picture the reader uploaded and cropped in Reading details, stored as
  // an asset of the BOOK beside the ingested cover. Layered OVER
  // coverAssetId (ADR 0014 — the ingested cover is never replaced, so "Use
  // the book's own cover" can always bring it back). Reprocessing and
  // export/import carry it like the other reader overrides. Read it only
  // through effectiveMetadata's bookCoverAssetIds.
  readerCoverAssetId: z
    .string()
    .regex(/^img-[a-z0-9]{12}$/)
    .optional(),
  // Issue #225 (#191) — a PDF book's unplaced outline entries: the outline
  // entries (any depth) whose destination landed on no block, in outline
  // order, as the PDF's ingest recorded them. Ingest evidence about the
  // whole source file, so it lives on the book row, not on a chapter; book
  // Reprocessing re-derives it from the fresh ingest and never carries a
  // saved value over. Additive-optional (Pitfall 9): absent = every entry
  // landed, no outline, every EPUB book, and PDF books added before #225.
  unplacedOutlineEntries: z
    .array(UnplacedOutlineEntrySchema)
    .max(MAX_UNPLACED_OUTLINE_ENTRIES)
    .optional(),
  // Issue #234 (ADR 0027) — Printed pages are on for this PDF book: ONE kept
  // PDF for the whole book (the keptFiles store, keyed by this id), and
  // each chapter shows the pages its text spans. A reader choice: book
  // Reprocessing carries it over. Additive-optional (Pitfall 9): absent =
  // off (and every EPUB book).
  printedPages: z.literal(true).optional(),
});
export type Book = z.infer<typeof BookSchema>;

// ── Collections (issue #242 — non-owning arrangements of whole readings) ─────
// A collection is a reader-named, ORDERED grouping of references (ADR 0011):
// it never owns its readings, never clones their content, positions,
// annotations, or completion, and never introduces a second saved passage
// position (ADR 0001 — the collection's remembered context is navigation
// state, not location). ONE row per collection with the ordered entries
// riding the record (the BookSchema.chapterArticleIds ordered-array
// precedent): a collection is small (a reading plan), order is intrinsic to
// the row, and the single-row put makes every membership write atomic.
// Entry targets are WHOLE readings (issue #242: whole articles and whole
// books) plus CHAPTER targets (issue #244 — the additive union arms below,
// the Pitfall 9 discipline: new `kind` literals keep v1 rows parse-
// unchanged). Chapter targets are only the STABLE chapter identities:
// existing EPUB chapter articles (`book-chapter`) and chapter destinations
// of an article's established work structure (`work-chapter`). Generated
// reading parts (`pt-*` ids) and arbitrary passage ranges are
// unrepresentable — the work-chapter destinationId regex admits `ch-*`
// only, and the store seam re-validates every target against the live
// library before a write lands.

export const COLLECTION_SCHEMA_VERSION = 1;

/** The WORK_STRUCTURE destination-id grammar restricted to CHAPTERS —
 * `ch-<startBlock>.<b|grapheme>`. Generated reading parts carry `pt-*` ids
 * (StructureDestinationSchema) and are deliberately UNREPRESENTABLE here:
 * generated parts are not collection targets (issue #244 AC), so a part id
 * fails the shape itself (`invalid-target`), before any library lookup. */
export const WORK_CHAPTER_DESTINATION_ID_REGEX = /^ch-\d+\.(?:b|\d+)$/;

/** Where one collection entry points: a whole standalone article, a whole
 * book/works (the issue #242 slice), or a particular chapter (issue #244 —
 * an existing EPUB chapter article, or a chapter destination of a saved
 * web work's structure). The id charsets match the validated record
 * grammars (article/book ids `^[a-z0-9-]+$`; destination ids the
 * StructureDestinationSchema rule restricted to chapters), so a record id
 * from any side of the library parses unchanged. */
export const CollectionEntryTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("article"), articleId: z.string().regex(/^[a-z0-9-]+$/) }),
  z.object({ kind: z.literal("book"), bookId: z.string().regex(/^[a-z0-9-]+$/) }),
  // Issue #244 — one EXISTING chapter article of one EPUB book. Both ids
  // are stored so the write seam can verify the membership (the article's
  // ingestionMeta.bookId must equal bookId) and the detail view can resolve
  // the chapter title without re-deriving the book's TOC.
  z.object({
    kind: z.literal("book-chapter"),
    bookId: z.string().regex(/^[a-z0-9-]+$/),
    articleId: z.string().regex(/^[a-z0-9-]+$/),
  }),
  // Issue #244 — one chapter destination of a saved web work's structural
  // snapshot. `destinationId` is the range-encoded StructureDestination id —
  // stable across typography and reloads because the RANGE is (issue #236);
  // the store seam re-validates it against the article's live structure.
  z.object({
    kind: z.literal("work-chapter"),
    articleId: z.string().regex(/^[a-z0-9-]+$/),
    destinationId: z.string().regex(WORK_CHAPTER_DESTINATION_ID_REGEX),
  }),
]);
export type CollectionEntryTarget = z.infer<typeof CollectionEntryTargetSchema>;

/** One place in a collection's order. `id` is the STABLE entry identity
 * (crypto.randomUUID) — later slices (#243 reorder/remove, #247 continue)
 * address entries by it, never by array position alone. */
export const CollectionEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  target: CollectionEntryTargetSchema,
  addedAt: z.string().datetime(), // membership order is array order; addedAt is the audit stamp
});
export type CollectionEntry = z.infer<typeof CollectionEntrySchema>;

/** The whole collection record. `name` is min(1) AFTER the store seam trims
 * (an unnamed collection is unrepresentable — the readerTitle min(1)
 * discipline). `entries` is the ordered arrangement; array order IS the
 * collection order. `updatedAt` drives the collections-list recency sort. */
export const CollectionSchema = z.object({
  schemaVersion: z.literal(COLLECTION_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z0-9-]+$/), // crypto.randomUUID()
  name: z.string().min(1),
  entries: z.array(CollectionEntrySchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;

// ── Completion (issue #246 — shared work/chapter completion) ────────────────
// ONE persisted completion truth per READING TARGET (ADR 0011 — collections
// reference rather than own, so completion lives on the TARGET, never on a
// membership): a record is written by a valid chapter-reading transition in
// the reader (source "reading") or by an explicit reader correction (source
// "reader") — never derived from a legacy saved position or end pin (issue
// #246 AC: a later offset does not prove skipped chapters were read). There
// is no completion HISTORY: the row is an upsert per target (the correction
// replaces the earlier state — one truth, no log), and the canonical passage
// position is untouched by every write here (ADR 0001).
//
// The record's primary key (`targetKey`) is the COMPUTED target identity
// (content/completion.ts's completionTargetKey — the same normalization that
// makes a book-chapter target and its chapter article ONE reading), carried
// on the row so Dexie can key it; every read verifies key === computed
// (content/completion.ts), and a mismatching row is corrupt (dropped calmly,
// the STATE-04 discipline).
export const COMPLETION_SCHEMA_VERSION = 1;

/** Where a completion record's truth came from. "reading" — a valid
 * chapter-reading transition observed by the reader (traversing past a
 * chapter's end, finishing a chapter assignment by page, scroll, or ear);
 * "reader" — the explicit finished/unfinished correction control. The
 * source rides the row for honesty (a correction and a traversal are
 * different assertions) — no behavior branches on it today. */
export const CompletionRecordSchema = z.object({
  schemaVersion: z.literal(COMPLETION_SCHEMA_VERSION),
  targetKey: z.string().min(1), // the computed completionTargetKey — the row's primary key
  target: CollectionEntryTargetSchema, // the structured target (display + validation)
  finished: z.boolean(),
  source: z.enum(["reading", "reader"]),
  updatedAt: z.string().datetime(), // the arbitration stamp against newer reading signals
  // Issue #259 (CONTEXT.md "Mark unread") — when the reader last returned
  // this reading to unread. Time read from visits begun before it no longer
  // counts toward in progress (reading stats keep it). Absent when the
  // reading was never marked unread. Only article targets carry it (a book's
  // Mark unread stamps each chapter's article row). Every completion write
  // carries it forward, and import keeps the later of two stamps, so a
  // newer finished/unfinished signal never revives time the reader gave up.
  markedUnreadAt: z.string().datetime().optional(),
});
export type CompletionRecord = z.infer<typeof CompletionRecordSchema>;

// ── Collection active entry (issue #247 — remembered navigation context) ────
// ONE row per collection: the remembered ACTIVE entry the Continue collection
// action resumes. The record carries an entry ID and NOTHING else — never a
// passage offset, never a separate reading attempt (ADR 0011's deferred
// decision: "their remembered active entry is navigation context only"; ADR
// 0001's single canonical location stays untouched). The entry id is the
// STABLE CollectionEntry identity, so reorders and membership edits cannot
// invalidate it by shifting positions — the collection's CURRENT entries
// decide validity at Continue time (a removed/deleted/completed remembered
// entry falls back safely; the selection algebra owns that, not the row).
export const COLLECTION_ACTIVE_ENTRY_SCHEMA_VERSION = 1;

export const CollectionActiveEntrySchema = z.object({
  schemaVersion: z.literal(COLLECTION_ACTIVE_ENTRY_SCHEMA_VERSION),
  collectionId: z.string().regex(/^[a-z0-9-]+$/), // the collection whose memory this is — the row's primary key
  entryId: z.string().regex(/^[a-z0-9-]+$/), // the STABLE CollectionEntry id — never an array position
  updatedAt: z.string().datetime(), // the last remember write (no behavior reads it today; upsert, never history)
});
export type CollectionActiveEntry = z.infer<typeof CollectionActiveEntrySchema>;

// ── Reader settings (Phase 2 — READ-02/03, STATE-02/04) ──────────────────────
// Single composite record under Dexie key "reader-prefs" (D2 discretion /
// 02-RESEARCH.md Pattern 3). Closed-set enums + literal schemaVersion so any
// persisted value outside the contract is rejected at the read boundary
// (T-02-01 — Tampering V5). applyTheme consumes the inferred type directly.
// No recursion here — Pitfall 7 (the two-pass recursive Block pattern above)
// does NOT apply.
// Issue #120 — ONE record shape shared by both custom slots (the issue #86
// customTheme record): baseTheme names the preset the slot was seeded from /
// resets to, and the reader-editable tokens. Kept module-private (the #86
// discipline — unexported until a real shape consumer appears); the inferred
// types below are the public surface.
// Issue #146 — the surface extends ADDITIVELY with the four Wayfinder chrome
// tokens (board / boardText / lit / brass — issue #86's five seeds plus the
// Reading Room's enamel band, its lit current-location board, and its metal
// rules). OPTIONAL fields: a pre-#146 record (five tokens, no chrome fields)
// parses byte-unchanged — NO schemaVersion bump. An absent chrome token is
// DERIVED at apply time (src/settings/customTheme.ts, derive-until-edited);
// only an edited token is stored.
// Issue #171 — a custom theme can be duplicated from ANY built-in version,
// so baseTheme widens from the three original presets to every hand-authored
// palette (an additive widening: every earlier record still parses). It
// names the palette "Reset to base colors" restores, and — for the two High
// Contrast palettes — the stricter contrast targets the version keeps.
export const CUSTOM_THEME_BASE_PALETTES = [
  "sepia",
  "light",
  "dark",
  "paper-dark",
  "marxism-light",
  "marxism-dark",
  "high-contrast-light",
  "high-contrast-dark",
] as const;
const CustomThemeRecordSchema = z.object({
  baseTheme: z.enum(CUSTOM_THEME_BASE_PALETTES),
  tokens: z.object({
    surface: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    surfaceRaised: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    ink: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    hairline: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    board: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    boardText: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    lit: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    brass: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
  }),
});

// Issue #171 (ADR 0022, GLOSSARY "Custom theme") — the reader's NAMED custom
// themes: each has a stable identity, a name, and BOTH a Light and a Dark
// version (the version record above, edited independently — neither is
// derived from the other). They are library content (ADR 0018, amended):
// they ride the settings record beside the highlight slots, which are the
// library content that record already carries, and travel with it through
// export/import (ADR 0012's "importing replaces the whole list"). Which
// custom theme a device SHOWS is a device setting (customThemeId below).

/** The built-in theme families (everything but "custom"), in picker order. */
export const BUILT_IN_THEMES = ["reading-room", "paper", "marxism", "high-contrast"] as const;
export type BuiltInTheme = (typeof BUILT_IN_THEMES)[number];

/** How many custom themes a library keeps at most — the picker stays a
 * calm list; Duplicate is unavailable at the cap (never a silent drop). */
export const MAX_CUSTOM_THEMES = 20;

/** A custom theme's stable identity. The "ct-" prefix keeps every id
 * disjoint from the built-in family names, so `duplicatedFrom` can name
 * either without a tag. */
export const CustomThemeIdSchema = z
  .string()
  .max(64)
  .regex(/^ct-[A-Za-z0-9_-]+$/);

/** Issue #171 — the identity the ONE custom theme migrated from the
 * pre-#171 Custom light / Custom dark records carries. Deterministic so the
 * store, the mirror and an import all mint the SAME id (the legacySlotId
 * discipline); themes the reader creates mint random ids (newCustomThemeId
 * in src/settings/customThemes.ts). */
export const LEGACY_CUSTOM_THEME_ID = "ct-custom";

export const CustomThemeSchema = z.object({
  id: CustomThemeIdSchema,
  // A visible name; the editor trims it and refuses an empty one.
  name: z.string().min(1).max(40),
  // The theme this one was duplicated from — a built-in family or another
  // custom theme's id. Deleting the active custom theme falls back to it
  // (when it still exists), else to Reading Room.
  duplicatedFrom: z.union([z.enum(BUILT_IN_THEMES), CustomThemeIdSchema]),
  light: CustomThemeRecordSchema,
  dark: CustomThemeRecordSchema,
});

// ── Reader settings (Phase 4 — STATE-04, the D-08 composite record) ──────────
// The color vocabulary is declared HERE (above the settings object) because
// the issue #195 highlight-slot presets compose it — the slots ride the
// settings record, so the shared closed set must precede both consumers.
// The Annotations section below keeps the HighlightRecord color field's
// notes; the single source of truth stays this declaration.

/** The named highlight-color vocabulary (issue #118): the Default fill plus
 * exactly four named colors. The closed set is the single source of truth —
 * the Zod enum below, the UI picker, the CSS tokens, and the custom-theme
 * derivation all key off these literal ids. */
export const HIGHLIGHT_COLOR_NAMES = ["default", "yellow", "green", "blue", "pink"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLOR_NAMES)[number];
export const HighlightColorSchema = z.enum(HIGHLIGHT_COLOR_NAMES);

// Issue #195 — the numbered highlight slots. Declared beside the color
// vocabulary they compose (see above) and before the settings object that
// stores them: each slot is a reusable PRESET — an editable short name, ONE
// existing color choice, and zero or more highlight tags. Creation copies
// the chosen slot's color + tags onto the new record; later slot edits never
// touch historical highlights (a slot is configuration, not a live relation).
/** Issue #41 (ADR 0012) — the slot list's bounds: an ordered list of one to
 * ten slots. The schema's `.min/.max` contract, the editor's Add/Remove
 * availability, and the digit vocabulary (1–9, then 0 for slot 10) all read
 * these ONE constants. */
export const MIN_HIGHLIGHT_SLOTS = 1;
export const MAX_HIGHLIGHT_SLOTS = 10;

/** Issue #41 — the identities the shipped five slots carry, and the
 * identities the pre-parse migration gives a legacy (id-less) row's slots,
 * by position. Deterministic so a migrated row is byte-stable across every
 * settings-entry seam (store, mirror, import); slots the reader ADDS mint
 * random identities (newSlotId in src/annotations/highlightSlots.ts) in a
 * different spelling, so the two can never collide. */
export function legacySlotId(index: number): string {
  return `slot-${index + 1}`;
}

/** One numbered highlight slot: an editable short name, ONE existing color
 * choice, and zero or more highlight tags. Stored on ReaderSettings — a
 * reusable preset, never a live relation to historical highlights.
 * Issue #196 — the color choice widens from the closed named set to an
 * ARBITRARY color: `customColor` (strict 6-digit sRGB hex — the same grammar
 * the custom-theme tokens enforce) carries the reader-chosen color beside
 * the named `color` fallback. Additive optional (Pitfall 9): records without
 * the field parse unchanged. Rendering derives the readable tint from
 * `customColor` + the ACTIVE theme; `color` stays the closed-set fallback
 * (older clients and the named picker still speak it).
 * Issue #222 (ADR 0008, amended) — the hex becomes a DORMANT memory:
 * `customColorActive` says which source the slot's color choice IS right
 * now — `true` + hex = Custom active; `false` + hex = a named fill active
 * with the hex RETAINED (dormant until Custom is chosen again, which
 * reactivates the remembered hex instead of re-seeding). `true` without a
 * hex is unrepresentable — the superRefine below polices it into the
 * honest corrupt routing. The field is REQUIRED (no hydration default) so
 * a written v8 row round-trips byte-stably through every parse (a hydrated
 * default would mint a key absent rows never wrote). A pre-#222 row (no
 * key) is mapped pre-parse at every settings-entry seam by
 * migrateReaderSettings (existing customColor ⇒ true, else false). */
export const HighlightSlotSchema = z
  .object({
    // Issue #41 — the slot's STABLE identity: the default slot refers to it
    // (never to a position), so a move never silently changes which slot
    // plain creation uses. Required (the dormancy-key discipline): a legacy
    // row gains identities pre-parse in migrateReaderSettings.
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    // Issue #41 — an EMPTY name is an unnamed slot (a freshly added one); it
    // reads by its number and color everywhere ("Slot 6 · Neutral" —
    // slotDisplayName).
    name: z.string().max(40),
    color: HighlightColorSchema,
    customColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    customColorActive: z.boolean(),
    tags: z.array(z.string().min(1)),
  })
  .superRefine((slot, ctx) => {
    if (slot.customColorActive && slot.customColor === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["customColor"],
        message: 'customColorActive "true" requires a customColor snapshot',
      });
    }
  });
export type HighlightSlot = z.infer<typeof HighlightSlotSchema>;

/**
 * The shipped slot set (issue #195): Default/Yellow/Green/Blue/Pink with
 * empty tags — the exact five choices the color picker has always offered,
 * numbered 1–5. Returns a FRESH deep copy per call: the schema's hydration
 * default and DEFAULT_SETTINGS both use it, so no parse output ever shares
 * an array or slot object with another settings record.
 */
export function defaultHighlightSlots(): HighlightSlot[] {
  const shipped: Array<Omit<HighlightSlot, "id">> = [
    { name: "Default", color: "default", customColorActive: false, tags: [] },
    { name: "Yellow", color: "yellow", customColorActive: false, tags: [] },
    { name: "Green", color: "green", customColorActive: false, tags: [] },
    { name: "Blue", color: "blue", customColorActive: false, tags: [] },
    { name: "Pink", color: "pink", customColorActive: false, tags: [] },
  ];
  return shipped.map((slot, i) => ({ id: legacySlotId(i), ...slot }));
}

/** Issue #168 — the progress ribbon's retired thickness steps, thinnest
 * first (issue #196 replaced them with progressRibbonThicknessPx; a stored
 * step still reads). */
export const PROGRESS_RIBBON_THICKNESSES = ["thin", "medium", "bold"] as const;
/** Issue #196 — the progress ribbon's edge of the reading view. */
export const PROGRESS_RIBBON_PLACEMENTS = ["top", "bottom"] as const;
/** Issue #206 — what the reader's page indicator shows (CONTEXT.md
 * "Progress measure"): the page in the chapter, the chapter in the book,
 * book progress, or the pages left in the chapter. */
export const PROGRESS_MEASURES = [
  "page-in-chapter",
  "chapter-in-book",
  "book-progress",
  "pages-left",
] as const;
/** Issue #207 — how the library shows books (CONTEXT.md "Shelf"): as
 * covers on the shelf, or as rows among the articles. */
export const BOOKS_SHOWN_AS = ["covers", "rows"] as const;
/** Issue #244 — the shelf's cover size steps (CONTEXT.md "Shelf"), smallest
 * to largest; the widths live in src/ingestion/library/shelfCoverSize.ts. */
export const SHELF_COVER_SIZES = [1, 2, 3, 4, 5] as const;
/** Issue #241 — the orders a library section offers (CONTEXT.md "Library
 * section"). "recently-opened" is the stored name of the order the reader
 * sees as "Recently read" (stored values keep their names, the ADR 0020
 * discipline). Books have no source, so only articles order by it. */
export const BOOK_SORTS = ["recently-opened", "recently-added", "title", "author"] as const;
export const ARTICLE_SORTS = [...BOOK_SORTS, "source"] as const;
/** Issue #241 — the library sections the reader can collapse. */
export const LIBRARY_SECTION_IDS = ["continue-reading", "books", "articles"] as const;
/** The reader bar's look (CONTEXT.md "Reader bar"): on the page, or on a band. */
export const READER_BAR_LOOKS = ["page", "band"] as const;
/** Where Block stepping puts the current block when a step scrolls the
 * reading (CONTEXT.md "Block stepping"): always in the middle of the
 * screen, or near the edge it came in from, a screenful at a time. */
export const BLOCK_STEP_SCROLLS = ["center", "screenful"] as const;
/** Issue #208 — when the Add dialog opens Contents review for a PDF or
 * EPUB before saving it: every time, when its headings are uncertain, or
 * never (it stays offered). */
export const REVIEW_CONTENTS_CHOICES = ["always", "when-uncertain", "never"] as const;
/** Issue #197 — how a read-aloud marker (Spoken word / Spoken sentence) is
 * drawn: a fill, an underline, or both. The spoken word ALWAYS keeps an
 * underline (WCAG 1.4.1) — its "fill" is a fill plus a thin underline. */
export const SPOKEN_MARKER_STYLES = ["fill", "underline", "fill-underline"] as const;

const ReaderSettingsObjectSchema = z.object({
  // STATE-04 migration hook: Phase 4 (Plan 04-02, D4-12) bumped the canonical
  // write version from 1 → 2 when readingMode was added. Issue #40 bumps the
  // canonical write version 2 → 3 when the read-aloud preferences (voice +
  // rate, below) were added. Issue #115 bumps the canonical write version
  // 3 → 4 when the library sort preference (librarySort — replaced in issue #241, see below) was added.
  // Issue #120 bumps the canonical write version 4 → 5 when the ONE custom
  // theme slot split into the TWO independent custom-light/custom-dark slots
  // (the legacy shape itself migrates pre-parse at every settings-entry seam
  // — src/settings/settingsMigration.ts, the D21-03 clampLegacyMeasure
  // discipline — so no row ever fails parse for carrying the old shape).
  // Issue #163 bumps the canonical write version 5 → 6 when the remembered
  // "Open after adding" add-dialog preference (openAfterAdd, below) was added.
  // Issue #195 bumps the canonical write version 6 → 7 when the FIVE numbered
  // highlight slots (highlightSlots, below) and the explicit default-slot
  // choice (defaultHighlightSlot, below) were added.
  // Issue #222 bumps the canonical write version 7 → 8 when the slots' custom
  // hex became a DORMANT memory (customColorActive on every slot — see
  // HighlightSlotSchema; the pre-#222 shape migrates pre-parse at every
  // settings-entry seam — src/settings/settingsMigration.ts).
  // Issue #41 bumps the canonical write version 8 → 9 when the slots became
  // an ordered 1..10 list with stable identities and the default became an
  // identity (defaultHighlightSlotId) instead of a position index (the
  // pre-#41 shape migrates pre-parse — src/settings/settingsMigration.ts).
  // Issue #169 bumps the canonical write version 9 → 10 when the flat theme
  // list split into a theme FAMILY plus a REQUIRED appearance — a
  // non-additive change (old theme values left the enum), so an older build
  // must refuse a v10 row rather than half-read it (the #120 precedent; the
  // legacy values migrate pre-parse — src/settings/settingsMigration.ts).
  // Issue #171 bumps the canonical write version 10 → 11 when the two
  // Custom light / Custom dark records became a list of NAMED custom themes
  // (customThemes + customThemeId) — non-additive (the two record keys left
  // the schema; they merge pre-parse into one theme named "Custom").
  // The union accepts ALL TEN literals so that an existing v1 row (no
  // readingMode field), a v2 row (no voice/rate fields), a v3 row (no
  // librarySort field), a v4 row (the pre-#120 custom-theme shape), a
  // v5 row (no openAfterAdd field), a v6 row (no highlightSlots /
  // defaultHighlightSlot fields), and a v7 row (slots without
  // customColorActive — migrated pre-parse), and a v8 row (id-less slots +
  // a default index — migrated pre-parse), and a v9 row (a flat pre-#169
  // theme — migrated pre-parse) hydrate on read — Pitfall 9 (NO
  // Dexie store change; the settings store is key-value, Dexie is opaque to
  // the value shape). v11 and above forward-reject (V5 boundary discipline
  // preserved).
  schemaVersion: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(7),
    z.literal(8),
    z.literal(9),
    z.literal(10),
    z.literal(11),
  ]),
  font: z.enum(["serif", "sans", "dyslexic"]),
  size: z.union([z.literal(16), z.literal(18), z.literal(20), z.literal(22), z.literal(24)]),
  // D21-01/D21-02 (POLISH-09) + issue #18 (D22-01): the union is the
  // uniform-6 ladder [40..88] mirroring MEASURE_STEPS in
  // src/settings/tokens.ts (default stays 64). The pre-#18 maximum 72 is
  // still NOT a literal: a stored legacy-72 value is mapped calmly to the
  // nearest lower step (70) PRE-parse by clampLegacyMeasure at every
  // settings-entry seam (D21-03 — settingsStore / settingsMirror / the
  // import preferences block); it never widens this union (T-21-02), and
  // every other out-of-range value still fails parse → STATE-04 corrupt
  // routing.
  measure: z.union([
    z.literal(40),
    z.literal(46),
    z.literal(52),
    z.literal(58),
    z.literal(64),
    z.literal(70),
    z.literal(76),
    z.literal(82),
    z.literal(88),
  ]),
  spacing: z.enum(["compact", "comfortable", "spacious"]),
  // Issue #169 (ADR 0022) — `theme` is a FAMILY that ships a Light and a
  // Dark version; `appearance` (below) picks which one shows. The flat
  // pre-#169 palette list ("sepia" / "light" / "dark" / "trans-light" /
  // "bi-dark" / "marxism-light" / "marxism-dark" / "custom-light" /
  // "custom-dark" — and the pre-#120 "custom") left the enum: rows carrying
  // them are mapped pre-parse by migrateReaderSettings at every
  // settings-entry seam (src/settings/settingsMigration.ts), so the honest
  // corrupt routing only ever sees canonical shapes. The family → palette
  // resolution lives in ONE place (src/settings/themeResolution.ts).
  // Reading Room is the old Daylight/Night pair, Paper the old Warm paper.
  // Trans / Bi pride (ADR 0006) are retired for now (see retiredThemeNotice).
  // Issue #170 adds High Contrast — an additive widening (no stored row
  // carried it before, so no migration seam changes).
  theme: z.enum(["reading-room", "paper", "marxism", "high-contrast", "custom"]),
  // Issue #169 — Light / Dark / Match system ("system" follows the
  // device's prefers-color-scheme live). REQUIRED, no hydration default: a
  // migrated pre-#169 row arrives with its old version PINNED (never
  // "system"); only DEFAULT_SETTINGS (a brand-new reader) starts on
  // "system". Kept beside theme so the two read as one choice.
  appearance: z.enum(["light", "dark", "system"]),
  // Issue #171 — the reader's named custom themes (library content — see
  // CustomThemeSchema) and the device's choice among them. The pre-#171
  // `customLightTheme` / `customDarkTheme` records (issue #120's two slots,
  // Custom's Light and Dark versions under #169) merge pre-parse into ONE
  // theme named "Custom" (src/settings/settingsMigration.ts). Both keys are
  // ADDITIVE OPTIONALS with no hydration default: a library without custom
  // themes stores neither, so its rows and export blocks stay byte-stable.
  // Each version record keeps the issue #86/#146 shape: the five seeds plus
  // any edited chrome token; everything else is DERIVED at apply time
  // (src/settings/customTheme.ts) and never stored.
  customThemes: z.array(CustomThemeSchema).max(MAX_CUSTOM_THEMES).optional(),
  // The custom theme this device shows while `theme` is "custom" (a device
  // setting, like `theme` itself). A reference the list no longer holds
  // (the theme was deleted underneath it — by an import or, later, sync) is
  // NOT corrupt: it settles to the documented fallback at every read seam
  // (settleCustomThemeChoice in src/settings/customThemes.ts).
  customThemeId: CustomThemeIdSchema.optional(),
  // Additive preference: older records omit this and retain instant turns.
  animatePageTurns: z.boolean().optional(),
  // D4-12 — readingMode preference. PROJECT.md: "Pagination is the distinctive
  // default experience, but it is not mandatory." .default("paginated") is the
  // value-shape migration mechanism: a v1 row lacking this field parses with
  // the default on read (Pitfall 9 — no data wipe, no migration script).
  readingMode: z.enum(["paginated", "scrolling"]).default("paginated"),
  // Issue #40 — read-aloud preferences (the v2 → v3 bump). Both are applied
  // to playback by the read-aloud engine; the Reading-settings controls
  // arrived with the completion ticket (issue #43).
  //   voice: the selected SpeechSynthesisVoice.voiceURI. Optional by
  //     contract — undefined means "the platform default voice" (never a
  //     lie: a stale URI for an uninstalled voice resolves to the default at
  //     play time, see src/readaloud/webSpeech.ts).
  //   rate: the SpeechSynthesisUtterance.rate multiplier. The Web Speech
  //     spec allows 0.1–10 but engines may constrain further; the acceptance
  //     protocol (O8) sets the control band at roughly 0.5–3, which the
  //     stored contract mirrors exactly ([0.5, 3], RATE_STEPS in
  //     src/settings/tokens.ts). Engines that stall at high rates surface
  //     through the session probe + the stall watchdog as calm, honest
  //     refusals — never a fake "playing" state (spike 0009 F4). .default(1)
  //     hydrates v1/v2 rows (Pitfall 9, the readingMode mechanism above).
  // Additive defaults hydrate older settings without changing their shape version.
  showReadAloud: z.boolean().default(true),
  speechNoticeDismissed: z.boolean().default(false),
  voice: z.string().min(1).optional(),
  rate: z.number().min(0.5).max(3).default(1),
  // Issue #115's single `librarySort` (the v3 → v4 bump) left the schema in
  // issue #241: each library section sorts on its own (bookSort /
  // articleSort, below). A stored or exported `librarySort` maps pre-parse
  // onto articleSort (src/settings/settingsMigration.ts).
  // Issue #163 — the remembered "Open after adding" add-dialog checkbox (the
  // v5 → v6 bump). Checked: a successful ingestion opens the saved item
  // immediately (a book at its first readable chapter). Unchecked: the add
  // form closes back onto the library with the confirmation announced
  // through the library's status region — the saved item stays Unread. The
  // AddDialog's checkbox reads and writes it through SettingsContext.update,
  // so the choice survives visits (Dexie + the localStorage mirror) and
  // travels in the export/import bundle's ALWAYS-present preferences block
  // (D9-12 — the voice/rate/librarySort mechanism). .default(true) hydrates
  // v1..v5 rows (Pitfall 9): checked IS the shipped behavior a first-run
  // reader expects (open what you just added), so the default changes
  // nothing for existing readers until they uncheck it. Closed boolean —
  // nothing to fall out of union (T-02-01).
  openAfterAdd: z.boolean().default(true),
  // Issue #195 — the FIVE numbered highlight slots (the v6 → v7 bump). Each
  // slot is a reusable PRESET: an editable short name, ONE existing color
  // choice, and zero or more highlight tags. Creation copies the chosen
  // slot's color + tags onto the new record; later slot edits never touch
  // historical highlights (a slot is configuration, not a live relation).
  // `.default(...)` (factory — a FRESH deep copy per parse)
  // hydrates v1..v6 rows (Pitfall 9) from Default/Yellow/Green/Blue/Pink
  // with empty tags, so upgrading requires no setup and existing libraries
  // and annotations stay byte-unchanged. Slot tags are plain strings here —
  // they run through the ONE tag normalization (normalizeTags) at every use
  // seam, exactly like record tags.
  // Issue #41 (ADR 0012) — the slots become an ORDERED list of one to ten
  // (the v8 → v9 bump): the reader adds, removes, and reorders them; a
  // slot's number is its position. Out-of-band counts are malformed data
  // and fail parse → the honest corrupt routing, never a silent reshape.
  highlightSlots: z
    .array(HighlightSlotSchema)
    .min(MIN_HIGHLIGHT_SLOTS)
    .max(MAX_HIGHLIGHT_SLOTS)
    .default(() => defaultHighlightSlots()),
  // Issue #195 — the EXPLICIT default-slot choice. Ordinary creation routes
  // (H/N shortcuts, the toolbar's Enter, the completed pointer gesture) read
  // it at creation time; applying another slot never rewrites it — a
  // one-off choice is never silently promoted to the default.
  // Issue #41 — the choice names a slot's IDENTITY (it replaces the v7/v8
  // position index `defaultHighlightSlot`, mapped pre-parse by
  // migrateReaderSettings): it follows its slot when the slot moves, and
  // the superRefine below requires it to name an existing slot.
  // `.default(...)` hydrates v1..v6 rows to slot 1 ("Default").
  defaultHighlightSlotId: z
    .string()
    .min(1)
    .default(() => legacySlotId(0)),
  // Issue #127 — "Show notes in the margin": highlight notes shown read-only
  // in the inline-end margin while reading (CONTEXT.md "Margin note"). An
  // additive default (the showReadAloud mechanism — no version bump): rows
  // and exports from before the setting existed hydrate it on. It rides the
  // always-present preferences block like every reading preference (#119).
  // Kept LAST so the export-era key order of older blocks is a prefix of
  // this one (the manifest legacy-shape tolerance in ExportImportService).
  showMarginNotes: z.boolean().default(true),
  // Issue #168 — the reader's progress ribbon (GLOSSARY "Progress ribbon"):
  // thickness, color source, and visibility. Device settings, unchanged by
  // theme changes. ADDITIVE OPTIONALS with NO hydration default and NO
  // schemaVersion bump: a row or export block from before the ribbon
  // settings parses byte-unchanged (no key is minted, so the manifest's
  // claimed preferences hash still matches), and absence READS as the
  // shipped default (Medium, Theme default, shown — resolveProgressRibbon in
  // src/settings/progressRibbon.ts is the one place absence is interpreted).
  // Kept after showMarginNotes so every older block's key order stays a
  // prefix of this one.
  progressRibbonThickness: z.enum(PROGRESS_RIBBON_THICKNESSES).optional(),
  // "theme" paints the theme's own --progress-fill; a highlight color name
  // paints that named color; "custom" paints progressRibbonCustomColor.
  // Every non-theme color is lightness-walked to 3:1 against the active
  // surface at apply time — the stored value is the reader's pick.
  progressRibbonColor: z.enum(["theme", ...HIGHLIGHT_COLOR_NAMES, "custom"] as const).optional(),
  // The custom hex is a DORMANT memory (the issue #222 slot discipline):
  // choosing another color keeps it, so Custom reactivates the same hex.
  progressRibbonCustomColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  progressRibbonVisible: z.boolean().optional(),
  // The reader-menu consolidation — "Show the correction button": whether
  // the header carries the Correction view toggle. A device setting in the
  // ribbon mould: an ADDITIVE OPTIONAL with no hydration default and no
  // schemaVersion bump, and absence READS as off (hidden), for new and
  // existing readers alike. The C shortcut opens the view either way, and
  // the toggle always shows while the view is up (the visible way out).
  showCorrectionButton: z.boolean().optional(),
  // Issue #169 — a reader whose stored theme was a retired one (Trans pride
  // "trans-light" / Bi pride "bi-dark", ADR 0006 superseded for now by ADR
  // 0022) is migrated to Reading Room Light / Dark and sees ONE calm notice
  // saying so. Set ONLY by migrateReaderSettings; dismissing the notice
  // deletes the key, and the next save persists that it has been seen.
  // Optional, no default: absent means "nothing to tell".
  retiredThemeNotice: z.enum(["trans-light", "bi-dark"]).optional(),
  // The remembered "Review details after adding" add-dialog checkbox: a
  // successful article save opens Reading details on the new article
  // before its landing (then "Open after adding" decides the landing). The
  // showCorrectionButton mould: an ADDITIVE OPTIONAL with no hydration
  // default and no schemaVersion bump, absence READS as off. Kept LAST so
  // every older block's key order stays a prefix of this one.
  reviewDetailsAfterAdd: z.boolean().optional(),
  // Issue #196 — the ribbon thickness slider (GLOSSARY "Progress ribbon"):
  // whole pixels in the 2–32px range (src/settings/tokens.ts
  // PROGRESS_RIBBON_THICKNESS_RANGE). The ribbon mould: an ADDITIVE
  // OPTIONAL with no hydration default and no schemaVersion bump. Absence
  // READS the legacy progressRibbonThickness step (Thin 2 / Medium 4 / Bold
  // 6), else 4 — resolveProgressRibbon is the one place it is interpreted —
  // so older rows and exports stay byte-unchanged. Kept after
  // reviewDetailsAfterAdd so every older block's key order stays a prefix.
  progressRibbonThicknessPx: z.number().int().min(2).max(32).optional(),
  // Issue #196 — which edge the ribbon sits on: "top" (under the header) or
  // "bottom" (the viewport's very edge, below the read-aloud transport).
  // Same mould; absence READS as "top".
  progressRibbonPlacement: z.enum(PROGRESS_RIBBON_PLACEMENTS).optional(),
  // Issue #197 — the read-aloud markers' looks (CONTEXT.md "Spoken word",
  // "Spoken sentence"): style and color for each, plus whether the Spoken
  // sentence shows for a word-level voice. Device settings in the ribbon
  // mould: ADDITIVE OPTIONALS with no hydration default and no
  // schemaVersion bump, so older rows and export blocks stay byte-unchanged.
  // Absence READS as the shipped look (spoken word: fill + underline in the
  // theme's colors; spoken sentence: hidden, a theme fill) —
  // resolveSpokenMarkers in src/settings/spokenMarkers.ts is the one place
  // absence is interpreted. Colors use the ribbon's vocabulary: "theme", a
  // highlight color name, or "custom" (the hex beside it, a dormant memory).
  // Kept LAST so every older block's key order stays a prefix of this one.
  spokenWordStyle: z.enum(SPOKEN_MARKER_STYLES).optional(),
  spokenWordColor: z.enum(["theme", ...HIGHLIGHT_COLOR_NAMES, "custom"] as const).optional(),
  spokenWordCustomColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  spokenSentenceVisible: z.boolean().optional(),
  spokenSentenceStyle: z.enum(SPOKEN_MARKER_STYLES).optional(),
  spokenSentenceColor: z.enum(["theme", ...HIGHLIGHT_COLOR_NAMES, "custom"] as const).optional(),
  spokenSentenceCustomColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  // Issue #206 — the progress measure the page indicator shows (CONTEXT.md
  // "Progress measure"), chosen by pressing the indicator or in Settings and
  // remembered across books. A device setting in the ribbon mould: an
  // ADDITIVE OPTIONAL with no hydration default and no schemaVersion bump,
  // so older rows and export blocks stay byte-unchanged. Absence READS as
  // "page-in-chapter" (the indicator's shipped "3 of 10") —
  // src/reader/progressMeasure.ts is the one place absence is interpreted.
  // Kept LAST so every older block's key order stays a prefix of this one.
  progressMeasure: z.enum(PROGRESS_MEASURES).optional(),
  // Issue #207 — how the library shows books (CONTEXT.md "Shelf"): covers
  // on the shelf or rows among the articles. A device setting in the
  // progressMeasure mould: an ADDITIVE OPTIONAL with no hydration default
  // and no schemaVersion bump. Absence READS as "covers"
  // (src/ingestion/library/booksShownAs.ts is the one place absence is
  // interpreted). Kept LAST so every older block's key order stays a prefix.
  booksShownAs: z.enum(BOOKS_SHOWN_AS).optional(),
  // Issue #208 — "Review contents before adding" (CONTEXT.md "Contents
  // review"): a device setting in the booksShownAs mould — an ADDITIVE
  // OPTIONAL with no hydration default and no schemaVersion bump. Absence
  // READS as "when-uncertain" (src/ingestion/contents/reviewContentsChoice.ts
  // is the one place absence is interpreted). Kept LAST.
  reviewContents: z.enum(REVIEW_CONTENTS_CHOICES).optional(),
  // Issue #211 — Block stepping (CONTEXT.md "Block stepping"): whether it
  // is on, toggled by B while reading or in Settings. A device setting in
  // the reviewContents mould — an ADDITIVE OPTIONAL with no hydration
  // default and no schemaVersion bump; absence READS as off. Kept LAST.
  blockStepping: z.boolean().optional(),
  // ADR 0025 — whether Highlights and notes sits open in the margin
  // (CONTEXT.md "Highlights and notes"). A device setting in the
  // blockStepping mould — an ADDITIVE OPTIONAL with no hydration default and
  // no schemaVersion bump; absence READS as closed. Kept LAST.
  highlightsAndNotesDocked: z.boolean().optional(),
  // Whether Highlights and notes shortens its entries (CONTEXT.md
  // "Highlights and notes"). A device setting in the blockStepping mould;
  // absence READS as full text.
  highlightsAndNotesCompact: z.boolean().optional(),
  // The reader bar's look (CONTEXT.md "Reader bar"): "page" sets the way
  // back, the title and the reading tools on the reading area's own ground;
  // "band" ("On a bar") keeps them on an enamel board under the header. A device setting
  // in the blockStepping mould — an ADDITIVE OPTIONAL with no hydration
  // default and no schemaVersion bump; absence READS as "page"
  // (src/reader/readerBarLook.ts is the one place absence is interpreted).
  // Kept LAST.
  readerBarLook: z.enum(READER_BAR_LOOKS).optional(),
  // Where Block stepping puts the current block when a step scrolls
  // (CONTEXT.md "Block stepping"). A device setting in the blockStepping
  // mould — an ADDITIVE OPTIONAL with no hydration default and no
  // schemaVersion bump; absence READS as "screenful"
  // (src/reader/blockStepScroll.ts is the one place absence is
  // interpreted). Kept LAST.
  blockStepScroll: z.enum(BLOCK_STEP_SCROLLS).optional(),
  // Issue #241 — each library section's order (CONTEXT.md "Library
  // section"), chosen in the section's header. They belong to the library,
  // so they travel in the preferences block like librarySort did. ADDITIVE
  // OPTIONALS with no hydration default and no schemaVersion bump; absence
  // READS as "recently-added" (src/ingestion/library/librarySections.ts is
  // the one place absence is interpreted). Closed enums (T-02-01): an
  // out-of-union value — a migrated librarySort included — fails parse, the
  // honest corrupt routing. Kept LAST.
  bookSort: z.enum(BOOK_SORTS).optional(),
  articleSort: z.enum(ARTICLE_SORTS).optional(),
  // Issue #241 — which library sections are collapsed: a device setting in
  // the booksShownAs mould (an ADDITIVE OPTIONAL, no hydration default, no
  // schemaVersion bump). Absence READS as none collapsed. Kept LAST.
  collapsedLibrarySections: z
    .array(z.enum(LIBRARY_SECTION_IDS))
    .max(LIBRARY_SECTION_IDS.length)
    .optional(),
  // Issue #244 — the shelf's cover size (CONTEXT.md "Shelf"), a step from
  // the Books section header's slider: a device setting in the booksShownAs
  // mould (an ADDITIVE OPTIONAL, no hydration default, no schemaVersion
  // bump). Absence READS as the middle step, the shelf's original size
  // (src/ingestion/library/shelfCoverSize.ts is the one place absence is
  // interpreted). Closed set (T-02-01): an out-of-range step fails parse.
  // Kept LAST.
  shelfCoverSize: z
    .union([
      z.literal(SHELF_COVER_SIZES[0]),
      z.literal(SHELF_COVER_SIZES[1]),
      z.literal(SHELF_COVER_SIZES[2]),
      z.literal(SHELF_COVER_SIZES[3]),
      z.literal(SHELF_COVER_SIZES[4]),
    ])
    .optional(),
});

/** Issue #168 — the progress ribbon's thickness steps (px values live in
 * src/settings/tokens.ts PROGRESS_RIBBON_THICKNESS_PX). */
export type ProgressRibbonThickness = (typeof PROGRESS_RIBBON_THICKNESSES)[number];
/** Issue #196 — the ribbon's edge ("top" or "bottom"). */
export type ProgressRibbonPlacement = (typeof PROGRESS_RIBBON_PLACEMENTS)[number];
/** Issue #206 — the page indicator's progress measure. */
export type ProgressMeasure = (typeof PROGRESS_MEASURES)[number];
/** Issue #207 — the library's book display ("covers" or "rows"). */
export type BooksShownAs = (typeof BOOKS_SHOWN_AS)[number];
/** Issue #244 — a shelf cover size step. */
export type ShelfCoverSize = (typeof SHELF_COVER_SIZES)[number];
/** Issue #241 — a Books section order. */
export type BookSort = (typeof BOOK_SORTS)[number];
/** Issue #241 — an Articles section order (the book orders plus Source). */
export type ArticleSort = (typeof ARTICLE_SORTS)[number];
/** Issue #241 — a collapsible library section. */
export type LibrarySectionId = (typeof LIBRARY_SECTION_IDS)[number];
/** The reader bar's look ("page" or "band"). */
export type ReaderBarLook = (typeof READER_BAR_LOOKS)[number];
/** Where a Block stepping step scrolls the current block to. */
export type BlockStepScroll = (typeof BLOCK_STEP_SCROLLS)[number];
/** Issue #208 — when Contents review opens before adding. */
export type ReviewContentsChoice = (typeof REVIEW_CONTENTS_CHOICES)[number];
/** Issue #168 — the ribbon's color source ("theme", a highlight color, or
 * "custom"). */
export type ProgressRibbonColor = NonNullable<ReaderSettings["progressRibbonColor"]>;
/** Issue #197 — a read-aloud marker's style (see SPOKEN_MARKER_STYLES). */
export type SpokenMarkerStyle = (typeof SPOKEN_MARKER_STYLES)[number];
/** Issue #197 — a read-aloud marker's color source ("theme", a highlight
 * color, or "custom") — the ribbon's vocabulary. */
export type SpokenMarkerColor = NonNullable<ReaderSettings["spokenWordColor"]>;

// Issue #86 (decision #73), extended by issues #120/#169/#171 — the
// cross-field rules: an active Custom theme REQUIRES a customThemeId (the
// record schema above already rejects invalid hex / base themes). A
// "custom" row without one is treated as corrupt at every read seam (settingsStore / settingsMirror /
// the bundle's preferences block) — the honest routing, never a silent
// preset fallback. The wrap is ZodEffects: every existing import site
// safeParses THIS name (the object schema stays module-private — unexported
// until a real shape consumer appears; speculative exports are not kept).
export const ReaderSettingsSchema = ReaderSettingsObjectSchema.superRefine((s, ctx) => {
  // Issue #41 — slot identities are unique, and the default names one of
  // them (a dangling default is corrupt data, never silently re-pointed).
  const ids = s.highlightSlots.map((slot) => slot.id);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({
      code: "custom",
      path: ["highlightSlots"],
      message: "highlight slot identities must be unique",
    });
  }
  if (!ids.includes(s.defaultHighlightSlotId)) {
    ctx.addIssue({
      code: "custom",
      path: ["defaultHighlightSlotId"],
      message: "defaultHighlightSlotId must name an existing highlight slot",
    });
  }
  // Issue #168 — a Custom ribbon color without its hex is corrupt data
  // (the customColorActive rule), never a silent fall back to the theme.
  if (s.progressRibbonColor === "custom" && s.progressRibbonCustomColor === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["progressRibbonCustomColor"],
      message: 'progressRibbonColor "custom" requires a progressRibbonCustomColor',
    });
  }
  // Issue #197 — the same rule for each read-aloud marker's Custom color.
  if (s.spokenWordColor === "custom" && s.spokenWordCustomColor === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["spokenWordCustomColor"],
      message: 'spokenWordColor "custom" requires a spokenWordCustomColor',
    });
  }
  if (s.spokenSentenceColor === "custom" && s.spokenSentenceCustomColor === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["spokenSentenceCustomColor"],
      message: 'spokenSentenceColor "custom" requires a spokenSentenceCustomColor',
    });
  }
  // Issue #171 — custom theme identities are unique (the slot rule), and
  // an active Custom theme names WHICH custom theme shows.
  const themeIds = (s.customThemes ?? []).map((t) => t.id);
  if (new Set(themeIds).size !== themeIds.length) {
    ctx.addIssue({
      code: "custom",
      path: ["customThemes"],
      message: "custom theme identities must be unique",
    });
  }
  if (s.theme === "custom" && s.customThemeId === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["customThemeId"],
      message: 'theme "custom" requires a customThemeId',
    });
  }
});
export type ReaderSettings = z.infer<typeof ReaderSettingsSchema>;
/** One version (Light or Dark) of a custom theme: the base palette it was
 * seeded from and the reader-editable tokens. */
export type CustomThemeVersion = z.infer<typeof CustomThemeRecordSchema>;
export type CustomThemeTokens = CustomThemeVersion["tokens"];
/** Issue #171 — a named custom theme with both versions (GLOSSARY "Custom
 * theme"). */
export type CustomTheme = z.infer<typeof CustomThemeSchema>;

// ── Reading location (Phase 2 — STATE-01, D-05 substrate, D-06 key) ──────────
// Persisted at the compound [articleId+revision] key. graphemeOffset is into
// normalizeText(article) (D-05). articleId + revision reuse the exact patterns
// from ArticleSchema above (D-06 stability contract — single source of truth).
export const LocationRecordSchema = z.object({
  schemaVersion: z.literal(1), // STATE-04 migration hook
  articleId: z.string().regex(/^[a-z0-9-]+$/), // matches ArticleSchema.id (D-06)
  revision: z.number().int().min(1), // D-06 monotonic
  graphemeOffset: z.number().int().min(0), // D-05 offset into normalizeText
  savedAt: z.string().datetime(), // ISO-8601 — used for last-write-wins tiebreak
  fingerprint: TextFingerprintSchema,
  textId: TextIdSchema,
});
export type LocationRecord = z.infer<typeof LocationRecordSchema>;

// ── Annotations (Phase 5 — ANNO-05/06/07, STATE-03/04) ──────────────────────
// W3C Web Annotation selectors over the D-05 grapheme substrate, persisted as
// part of a HighlightRecord. D5-03: persist BOTH position (O(1) primary anchor
// for the same-revision common case) AND quote (recovery substrate for the
// cross-revision re-anchoring path in D5-01). These schemas are the trust
// boundary between Dexie and runtime (STATE-04) — every row is validated on
// read. Note text is z.string() — NEVER HTML (Pitfall 8: React escapes text
// children by default; the react/no-danger ESLint rule forbids the raw-HTML
// injection prop; there is no URL field and no HTML parsing anywhere).

/** Grapheme offset range into normalizeText(article); start inclusive, end exclusive.
 * Mirrors the TextPositionSelector interface at normalizeText.ts L117-120. */
export const TextPositionSelectorSchema = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(0),
  })
  .refine((s) => s.end > s.start, { message: "end must be > start" });

/** A TextQuote selector over the normalized grapheme text (prefix/exact/suffix).
 * Mirrors the TextQuoteSelector interface at normalizeText.ts L123-127. */
export const TextQuoteSelectorSchema = z.object({
  prefix: z.string(),
  exact: z.string().min(1),
  suffix: z.string(),
});

/** HighlightRecord — one durable highlight (D5-03 dual-selector persistence).
 * schemaVersion for STATE-04 migration; id is crypto.randomUUID() at the call
 * site (05-RESEARCH.md Open Question #2 — no collision with fn-N footnote ids). */
export const HighlightRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  articleId: z.string().regex(/^[a-z0-9-]+$/), // reuse LocationRecord regex (D-06)
  // The revision the passage was chosen on — at creation, or at the last
  // Highlight adjusting (issue #258 restamps the text stamp with the new
  // selectors; createdAt is kept). Orphan detection.
  revision: z.number().int().min(1),
  fingerprint: TextFingerprintSchema,
  textId: TextIdSchema,
  position: TextPositionSelectorSchema, // D5-03: grapheme range (primary anchor)
  quote: TextQuoteSelectorSchema, // D5-03: prefix/exact/suffix (recovery substrate)
  createdAt: z.string().datetime(), // ISO-8601
  // Issue #116 — per-highlight annotation tags (issue #75's Q7A machinery,
  // D8-05's per-row namespace applied to highlights). Additive: rows written
  // before this field omit it and hydrate to `[]` via `.default([])` (Pitfall
  // 9 — the exact ArticleSchema.tags mechanism above). Consumers still read
  // `tags ?? []`: the field is type-optional, and in-memory records built
  // before the hydration point may omit the key.
  // The attached note has NO independent tag set — the note shares the
  // highlight's tags by construction (1:1 via highlightId), so tagging never
  // touches article or book rows.
  tags: z.array(z.string().min(1)).default([]).optional(),
  // Issue #118 — the named highlight color (Default + 4 named choices).
  // Additive with the SAME Pitfall-9 discipline as tags: rows written before
  // this field omit it and hydrate to "default" via .default("default").
  // Deliberately NOT `.optional()` (the tags field keeps its own shipped
  // contract): `.default()` alone makes the PARSE OUTPUT always a closed-set
  // id — the hydrated record's type guarantees `color: HighlightColor`, so
  // consumers read `record.color` directly and the compiler enforces the
  // hydration invariant instead of trusting every consumer to remember
  // `color ?? "default"`. Color is VISUAL ORGANIZATION ONLY — separate from
  // tags and from anchor status, so it never gates editability or anchoring
  // and never participates in selector math.
  color: HighlightColorSchema.default("default"),
  // Issue #196 — the custom-color SNAPSHOT copied from the creating slot (or
  // set by a later slot application). Additive optional with the SAME
  // Pitfall-9 discipline as tags/color above: rows written before this field
  // omit it and parse unchanged; presence is strict 6-digit hex (the slot
  // schema's grammar). Deliberately NOT defaulted — an absent key and an
  // undefined value must stay indistinguishable so the JSON export → import
  // raw-row equality holds (JSON.stringify drops undefined values). When
  // present it WINS over `color` at every render site (the readable tint is
  // derived from it + the active theme); a named-color pick deletes the key
  // (direct color editing changes only color). Never touches tags or
  // selector math — visual organization only, exactly like `color`.
  customColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  // Skipped sections (CONTEXT.md): stretches inside the passage that aren't
  // part of it, as grapheme offsets into `quote.exact`, in order and apart.
  // Absent when there are none.
  skips: z
    .array(TextPositionSelectorSchema)
    .min(1)
    .refine((skips) =>
      skips.every((s, i) => s.end > s.start && s.start > (i === 0 ? 0 : skips[i - 1]!.end)),
    )
    .optional(),
});
export type HighlightRecord = z.infer<typeof HighlightRecordSchema>;

/** Bookmark (CONTEXT.md) — a place the reader marked, with an optional note.
 * It marks a block, by that block's opening words: the same text anchor a
 * highlight has, so it is found again after corrections, reprocessing and an
 * import exactly as a highlight is, or listed as one that couldn't be placed. */
export const BookmarkRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  articleId: z.string().regex(/^[a-z0-9-]+$/),
  revision: z.number().int().min(1),
  fingerprint: TextFingerprintSchema,
  textId: TextIdSchema,
  position: TextPositionSelectorSchema,
  quote: TextQuoteSelectorSchema,
  /** Plain text, never HTML; empty when there is no note. */
  note: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BookmarkRecord = z.infer<typeof BookmarkRecordSchema>;

// ── Corrections (spec #68, ADR 0014 — a layer over the preserved original) ──
// One record per article, in its own table (never on the article row). The
// list is ORDERED: each correction applies to the result of the ones before
// it (src/content/corrections/engine.ts). Every correction finds its target
// by TEXT — a quote selector (the highlight shape) over the normalized text
// of the correction-view article it was made against — never by block index
// alone. Kinds are a discriminated union; later phase-1 kinds (#72–#76) add
// members here and a handler in the engine.

export const CORRECTIONS_SCHEMA_VERSION = 1;

export const CorrectableBlockKindSchema = z.enum([
  "heading",
  "paragraph",
  "blockquote",
  "bulleted-list",
  "numbered-list",
  "figure",
  "code-block",
  "footnote-reference",
  "unsupported",
  "embed-card",
]);

/** A whole block, found by its text: `quote.exact` is the block's entire
 * normalized text, `kind` and `depth` (0 = top level, 1 = inside one
 * quotation, …) tell apart blocks that share a range (a quotation and its
 * only paragraph).
 *
 * Story 53 — a block with no text of its own (an image with no alt text and
 * no caption) has an EMPTY `exact`: it is found by the text either side of
 * it (`prefix` / `suffix`, the highlight quote-selector shape) plus, for an
 * image, its source (`src`). An empty `exact` always carries context.
 *
 * Spec #81 — an embed card's target always carries `src` ("<provider id>
 * <url>"), and is found by it whatever the card's text is now (a card can
 * gain, change or lose text on Reprocessing); `quote` then only tells apart
 * the same card embedded twice. */
export const BlockTargetSchema = z
  .object({
    quote: TextQuoteSelectorSchema.extend({ exact: z.string() }),
    kind: CorrectableBlockKindSchema,
    depth: z.number().int().min(0),
    src: z.string().min(1).optional(),
  })
  .refine(
    (t) => t.quote.exact.length > 0 || t.quote.prefix.length > 0 || t.quote.suffix.length > 0,
    {
      message: "a block with no text is found by the text around it",
    },
  );
export type BlockTarget = z.infer<typeof BlockTargetSchema>;

const correctionBase = {
  /** crypto.randomUUID() — identity for undo and the corrections list. */
  id: z.string().min(1),
  createdAt: z.string().datetime(),
};

export const HideCorrectionSchema = z.object({
  kind: z.literal("hide"),
  ...correctionBase,
  target: BlockTargetSchema,
});

export const UnhideCorrectionSchema = z.object({
  kind: z.literal("unhide"),
  ...correctionBase,
  target: BlockTargetSchema,
});

/** Split a block in two at a block-internal separator (#75). `at` is the
 * grapheme offset, into the target block's normalized text, of the
 * whitespace (a space; a line break in a code block) that becomes the
 * boundary between the two blocks. The target is found by its whole text,
 * so the offset is relative to text that matched exactly. */
export const SplitCorrectionSchema = z.object({
  kind: z.literal("split"),
  ...correctionBase,
  target: BlockTargetSchema,
  at: z.number().int().min(1),
});

/** Merge a block with the one after it (#75). `next` is the block merged
 * in, found by text too: a merge applies only when the block that now
 * follows the target is still the one the reader merged. */
export const MergeCorrectionSchema = z.object({
  kind: z.literal("merge"),
  ...correctionBase,
  target: BlockTargetSchema,
  next: BlockTargetSchema,
});

/** Issue #74 — the block type a "set-type" correction gives its target.
 * "quotation" wraps the block in a quotation (on a quotation: no-op refusal;
 * "paragraph" on a quotation lifts its blocks out). "caption" makes a
 * paragraph the caption of the figure next to it; "paragraph" on a figure
 * takes its caption out as a paragraph after it. */
export const BlockTypeChoiceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("paragraph") }),
  z.object({
    type: z.literal("heading"),
    level: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
    ]),
  }),
  z.object({ type: z.literal("quotation") }),
  z.object({ type: z.literal("caption") }),
  z.object({ type: z.literal("code-block") }),
]);
export type BlockTypeChoice = z.infer<typeof BlockTypeChoiceSchema>;

export const SetTypeCorrectionSchema = z.object({
  kind: z.literal("set-type"),
  ...correctionBase,
  target: BlockTargetSchema,
  to: BlockTypeChoiceSchema,
});

/** Issue #73 — move words across ONE block boundary. `words` is the moved
 * words' quote over the view article it was made against; they sit at the
 * END of the target block ("next") or its START ("previous"). Only the block
 * separator moves; the words never change. */
export const MoveWordsCorrectionSchema = z.object({
  kind: z.literal("move-words"),
  ...correctionBase,
  target: BlockTargetSchema,
  words: TextQuoteSelectorSchema,
  direction: z.enum(["next", "previous"]),
});

/** Issue #208 (ADR 0023) — give a heading new words: the Contents review's
 * "Rename". The one correction that changes text, and only a heading's
 * text: the heading is found by its old words, and its marks give way to
 * the plain new words. A heading holding a footnote reference can't be
 * renamed (its note needs somewhere to return to). */
export const RenameHeadingCorrectionSchema = z.object({
  kind: z.literal("rename-heading"),
  ...correctionBase,
  target: BlockTargetSchema,
  text: z.string().trim().min(1).max(1000),
});

/** Issue #73 — make the selected words their own paragraph (the words
 * before and after keep the block's type). */
export const OwnParagraphCorrectionSchema = z.object({
  kind: z.literal("own-paragraph"),
  ...correctionBase,
  target: BlockTargetSchema,
  words: TextQuoteSelectorSchema,
});

export const CorrectionSchema = z.discriminatedUnion("kind", [
  HideCorrectionSchema,
  UnhideCorrectionSchema,
  SplitCorrectionSchema,
  MergeCorrectionSchema,
  SetTypeCorrectionSchema,
  MoveWordsCorrectionSchema,
  OwnParagraphCorrectionSchema,
  RenameHeadingCorrectionSchema,
]);
export type Correction = z.infer<typeof CorrectionSchema>;

export const CorrectionsRecordSchema = z.object({
  schemaVersion: z.literal(CORRECTIONS_SCHEMA_VERSION), // STATE-04 migration hook
  articleId: z.string().regex(/^[a-z0-9-]+$/),
  corrections: z.array(CorrectionSchema),
  updatedAt: z.string().datetime(),
});
export type CorrectionsRecord = z.infer<typeof CorrectionsRecordSchema>;

/** NoteRecord — one note attached to a highlight (1:1 via highlightId).
 * text is z.string() (NEVER HTML — Pitfall 8). Empty string = no note
 * (the caller deletes or never creates the NoteRecord per D5-10). */
export const NoteRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  highlightId: z.string(), // FK → HighlightRecord.id
  text: z.string(), // reader-authored; React-escaped; never HTML-parsed (Pitfall 8)
  updatedAt: z.string().datetime(),
});
export type NoteRecord = z.infer<typeof NoteRecordSchema>;

/** ArticleNote — issue #206: one independent reflection attached to an
 * ARTICLE (not to a highlighted passage). Multiple notes per article; each
 * editable and deletable. Deliberately NO highlightId, position, or quote
 * selector — an article note never synthesizes a passage attachment (the
 * parent spec's locked decision), so the schema has no such field and
 * z.object strips any bundle-supplied key. Lives HERE next to the other
 * record schemas (the STATE-04 trust boundary shared by the Dexie store
 * AND the export bundle — the SubscriptionRecordSchema precedent); the
 * store re-exports it so its call sites stay one-hop.
 *
 * Issue #209 — `tags` is the note's OWN zero-or-more annotation tags,
 * separate from article tags and from every other annotation's. Additive
 * with the exact highlight-record discipline (issue #116): rows written
 * before the field omit it and hydrate to [] via `.default([])`; the field
 * stays type-optional so in-memory values built before the hydration point
 * may omit the key (consumers read `?? []`). Plain non-indexed row fields —
 * no Dexie version bump (the tags precedent).
 *
 * Issue #211 — the record rides the v8 export bundle: identity (id),
 * created/updated timestamps, plain text, tags, and the articleId
 * association must all survive export → import verbatim. */
export const ArticleNoteSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  articleId: z.string().min(1),
  text: z.string(),
  tags: z.array(z.string().min(1)).default([]).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ArticleNote = z.infer<typeof ArticleNoteSchema>;

/** NoteDraftRecord — issue #178: the LOCAL-ONLY recovery draft for a note
 * edit whose save has not landed yet (the write-through mirror of the
 * annotation state hook's in-memory pending draft, so tab closure cannot
 * depend on a browser unload event). Keyed by highlightId — the recovery
 * scope is exactly the original highlight; a draft never attaches to
 * another one. text is z.string() (NEVER HTML — Pitfall 8). updatedAt is
 * the staleness key: a landed note write newer than the draft (e.g. an
 * edit from the cross-library review panel) retires the draft at restore
 * instead of resurrecting older writing over newer.
 *
 * Deliberately OUTSIDE the versioned export bundle: recovery is local-first
 * device state (like the settings mirror), so the bundle schema, the
 * manifest blocks, and the import merge are untouched. */
export const NoteDraftRecordSchema = z.object({
  schemaVersion: z.literal(1),
  highlightId: z.string(), // primary key — 1:1 with the highlight (the recovery scope)
  text: z.string(), // reader-authored; React-escaped; never HTML-parsed (Pitfall 8)
  updatedAt: z.string().datetime(),
});
export type NoteDraftRecord = z.infer<typeof NoteDraftRecordSchema>;

// ── Reading sessions (milestone "reading history & stats" — issue #34) ──────
// ONE append-only row per visit (decision #24). History accrues only while
// recorded, so recording ships ahead of any stats UI. startOffset/endOffset
// are canonical grapheme offsets into normalizeText(article) (the D-05
// substrate — never page numbers); activeSeconds is idle-capped active time
// (the ReadingSessionRecorder accumulator). The row is keyed by a per-visit
// uuid primary key: a visit's row is UPSERTED as its totals refine (flush
// discipline) but never duplicated and never deleted except by the article
// cascade (D5-12 extension — a session's lifecycle is exactly its article's,
// the D20-15 asset precedent).
export const ReadingSessionRecordSchema = z.object({
  schemaVersion: z.literal(1), // STATE-04 migration hook
  id: z.string(), // crypto.randomUUID() at session begin — the visit identity
  articleId: z.string().regex(/^[a-z0-9-]+$/), // reuse LocationRecord regex (D-06)
  startedAt: z.string().datetime(), // ISO-8601 — when the visit began
  endedAt: z.string().datetime(), // ISO-8601 — last flushed moment of the visit
  startOffset: z.number().int().min(0), // D-05 offset where the visit started
  endOffset: z.number().int().min(0), // D-05 offset where the visit last stood
  activeSeconds: z.number().int().min(0), // idle-capped active time (floored)
});
export type ReadingSessionRecord = z.infer<typeof ReadingSessionRecordSchema>;

// ── Feed subscriptions (issue #121 — the Discover destination) ──────────────
// ONE row per subscribed feed, keyed by a per-subscription uuid primary key;
// the MERGE key at import is the NORMALIZED feed URL, never the row id (the
// reading-sessions merge precedent — recorded data, no reader-authored
// conflict decision). The bounded recent-item previews are PART of the
// record: they are the subscription's local cache. The cache is captured at
// subscribe time and re-fetched ONLY by the Discover surface's explicit
// refresh moments (issue #123: on opening Discover and on the reader's
// Refresh/Retry request — never a background poll). IMPORT itself still
// never fetches — the honesty constraint "no network during import" is
// structural because nothing in the import path fetches.
//
// Bounds live HERE next to the schemas that enforce them (the schema is the
// STATE-04 trust boundary shared by the server pipeline, the Dexie store,
// and the bundle): a hostile feed cannot smuggle unbounded text or item
// counts into a persisted row. The server TRUNCATES to these bounds at
// parse time; the schema refuses anything over them at every read.

/** MAX_FEED_ITEMS — the bounded recent-preview count per subscription. The
 * Discover surface shows recent items, not an archive; 30 covers every real
 * feed's visible window with headroom while bounding the persisted row. */
export const MAX_FEED_ITEMS = 30;

/** MAX_FEED_TEXT_CHARS — the per-field text cap for feed titles,
 * descriptions, and excerpts (and each preview's title/excerpt). Feeds
 * routinely embed full article HTML in description/content; the excerpt is
 * a PREVIEW, bounded here and truncated server-side at parse time. */
export const MAX_FEED_TEXT_CHARS = 2048;

/** FeedItemPreview — ONE bounded recent-item preview. Every field is
 * optional-but-title except the URLs, which are httpUrl-refined (the SAME
 * refinement as provenance sourceUrl — a `javascript:` or `data:` link
 * never reaches a rendered anchor). The server supplies datePublished ONLY
 * when it parses as a real date (ISO-8601; "date when supplied" — honesty). */
export const FeedItemPreviewSchema = z.object({
  title: z.string().min(1).max(MAX_FEED_TEXT_CHARS),
  link: httpUrl.optional(),
  datePublished: z.string().datetime().optional(), // ISO-8601 when supplied
  excerpt: z.string().max(MAX_FEED_TEXT_CHARS).optional(),
  image: httpUrl.optional(),
});
export type FeedItemPreview = z.infer<typeof FeedItemPreviewSchema>;

/** SubscriptionRecord — one saved feed subscription + its local preview
 * cache. `feedUrl` is the NORMALIZED validated feed URL (lowercased
 * scheme/host, default port dropped, fragment dropped — the import merge
 * key); `subscribedAt` is the save-time stamp; `items` is the bounded cache
 * captured at subscribe time and replaced only by an explicit refresh
 * (issue #123). `lastFetchedAt` is the LAST SUCCESSFUL fetch stamp (set at
 * subscribe — subscribe itself fetches — and advanced only when a refresh
 * both returns and persists; a failed refresh never touches it, so the
 * stale state can show the honest last-known-good time). Additive-optional
 * (issue #123): pre-#123 rows and v1..v6 bundles parse unchanged (the
 * readerTitle mechanism — a non-indexed additive field needs no Dexie
 * version bump). */
export const SubscriptionRecordSchema = z.object({
  schemaVersion: z.literal(1), // STATE-04 migration hook
  id: z.string(), // crypto.randomUUID() at save — the row identity
  feedUrl: httpUrl, // normalized — the import merge key
  title: z.string().min(1).max(MAX_FEED_TEXT_CHARS), // the feed's own name
  description: z.string().max(MAX_FEED_TEXT_CHARS).optional(),
  items: z.array(FeedItemPreviewSchema).max(MAX_FEED_ITEMS),
  subscribedAt: z.string().datetime(), // ISO-8601
  lastFetchedAt: z.string().datetime().optional(), // ISO-8601 — issue #123
});
export type SubscriptionRecord = z.infer<typeof SubscriptionRecordSchema>;

/** Issue #243 (CONTEXT.md "Library name") — the name the reader gives their
 * library: the library page's masthead and its browser-tab title. */
export const DEFAULT_LIBRARY_NAME = "My library";
/** The longest Library name the reader can save — room for a real name on
 * one or two masthead lines, short enough to stay a name. */
export const LIBRARY_NAME_MAX_LENGTH = 60;

/** LibraryName — a stored or exported Library name: already trimmed, never
 * blank, within the cap. The default is never stored: an unnamed library
 * has no record at all (the default is the record's absence). */
export const LibraryNameSchema = z
  .string()
  .min(1)
  .max(LIBRARY_NAME_MAX_LENGTH)
  .refine((name) => name.trim() === name, { message: "Library name must be trimmed" });
export type LibraryName = z.infer<typeof LibraryNameSchema>;
