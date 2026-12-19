// server/pdfToBlocks.ts
// Plan 11-02 Task 1 — the unpdf → 9-kind Block tree adapter. This is the
// fourth intake format of the Phase 7 ingestion pipeline (sibling of
// `server/htmlToBlocks.ts` and `server/markdownToBlocks.ts`). The orchestrator
// (`server/ingest.ts`, wired in 11-03) treats `pdfToBlocks` identically to its
// siblings downstream — it returns the EXACT same `{ blocks, footnotes, lang,
// provenancePartial, isReaderable }` shape, and the same `ArticleSchema.parse`
// + `probeRoundTripAnchor` + `deriveConfidence` stages run on the path.
//
// ──────────────────────────────────────────────────────────────────────────
// SECURITY BOUNDARY (D8-16 precedent — the doc model IS the boundary):
// PDFs carry no HTML, so the DOMPurify path does not apply here (the same
// reasoning that let strict CommonMark escape raw HTML on the markdown path).
// Extracted text becomes plain Block JSON — inert data by the time it reaches
// the renderer. pdfjs does not execute scripts embedded in PDFs (unpdf
// README), and every refusal below is a typed IngestionError, never a crash.
//
// Resource invariants (T-11-01 DoS mitigation — Pattern 2):
//   - ONE getDocumentProxy per call, reused across getMeta +
//     extractTextItems + getOutline, destroyed in `finally`.
//   - `maxImageSize: MAX_IMAGE_PIXELS` (total PIXELS, w×h) caps image-bomb
//     decompression inside pdfjs.
//   - `assertPageCap(pdf.numPages)` runs BEFORE any extract call (Pitfall 9 —
//     extractTextItems processes ALL pages in one call).
//   - The whole extraction races `PDF_EXTRACTION_TIMEOUT_MS`; a timeout
//     rejects with IngestionError("server-error") carrying a descriptive
//     timeout message (the planner fold of the pdf-timeout reason).
//
// Reading-order invariants (Pitfalls 1/2, ADR 0016):
//   - PDF user-space y increases UP — lines sort y-DESCENDING.
//   - Content-stream order is NOT reading order. Each page's reading order is
//     rebuilt from where its text sits (`server/pdfReadingOrder.ts`): spreads
//     split at the fold, columns read down one at a time, full-width
//     elements in between. Pages the rebuild is unsure of are reported in
//     `readingOrderUncertainPages` — the article is admitted flagged, never
//     refused, and text is never woven across columns.
//
// ⚠️ Future maintainer: do NOT sort items by content-stream array order and
// call it reading order; do NOT treat `hasEOL` as authoritative paragraph
// structure (hint only — this adapter ignores it entirely); do NOT fork
// `normalizeText` for the joins below (they are adapter-internal assembly,
// exactly like htmlToBlocks' DOM walk — a shared-normalizer change requires a
// DOC-04 bump).
//
// Server-only (Pitfall 8-6 / 12): `unpdf` (and its bundled pdfjs) is a
// server-side dependency and is never imported by `/src/*` modules at runtime.
// Only the `Block` / `InlineRun` types cross from src (erased by tsc), so the
// client bundle does not grow.
import { extractTextItems, getDocumentProxy, getMeta, type StructuredTextItem } from "unpdf";
import type { Block, InlineRun, OutlineChapter } from "../src/content/schema";
import type { PdfOutlineEntry, PdfTitleChainSource } from "../src/ingestion/types";
import { IngestionError } from "./errors";
import { MAX_IMAGE_PIXELS, PDF_EXTRACTION_TIMEOUT_MS, PDF_MAX_PAGES } from "./limits";
import { orderPage, type PageGeometry } from "./pdfReadingOrder";

/** The pdfjs document proxy type without importing pdfjs internals — derived
 * from unpdf's own public surface (the classes are NOT re-exported from the
 * unpdf index; `Awaited<ReturnType<…>>` keeps us on the public API). */
type PDFDocumentProxy = Awaited<ReturnType<typeof getDocumentProxy>>;

/** ProvenancePartial — same shape as `server/markdownToBlocks.ts` L48-53. The
 * orchestrator merges this into a full Provenance + computes the hash of the
 * raw PDF bytes. The adapter is filename-agnostic (D8-17 mirror; ADR 0026):
 * `filename` never enters this module; the orchestrator owns the title
 * fallback chain. */
type ProvenancePartial = {
  sourceUrl?: string;
  title?: string;
  author?: string;
  publishedAt?: string;
};

// ── PDF_THRESHOLDS — the D11-02 starting values (the 11-06 calibration face) ─
// Every detection/assembly number lives HERE so the calibration harness
// (11-06) can import the exact values that produced a recorded verdict and
// re-tune them in one place. Values are corpus-calibrated starting points per
// 11-RESEARCH.md Patterns 3/4 + the assumptions log (A2).
export const PDF_THRESHOLDS = {
  /** y-tolerance for binning items into line bands, × modal line height. */
  bandYToleranceRatio: 0.3,
  // Pattern 4 — scanned detection (per-page text floors)
  /** text-bearing needs ≥ this many non-whitespace items. */
  scannedItemFloor: 8,
  /** text-bearing needs ≥ this many non-whitespace chars. */
  scannedCharFloor: 40,
  /** fewer non-whitespace items than this ⇒ near-empty page. */
  nearEmptyItemFloor: 3,
  /** fewer non-whitespace chars than this ⇒ near-empty page. */
  nearEmptyCharFloor: 15,
  /** page-weighted majority: near-empty pages > this × ALL pages ⇒ document
   * refuses pdf-scanned (D11-03). */
  scannedMajorityRatio: 0.5,
  // Pattern 6 — paragraph assembly
  /** new paragraph when the baseline delta exceeds this × modal line delta. */
  paragraphGapRatio: 1.35,
  /** insert a space between same-line items when the x-gap exceeds this × fontSize. */
  itemGapRatio: 0.2,
  /** an intra-page vertical gap beyond this × modal line height is a
   * non-text region (figure/chart stand-in) — emit ONE unsupported block. */
  figureGapLines: 5,
  // Pattern 5 — heading detection (outline-first; this is the fallback)
  /** heading when dominant fontSize ≥ body × this (char-weighted modal body).
   * 1.15 → 1.1 at 11-06 calibration: TRACE's section headings are 12pt over
   * a 10.9pt body (ratio 1.101) — 1.1 lands exactly AT the boundary (10.9091 × 1.1 =
   * 12.00001 > the 12pt headings), so 1.095; nothing in the corpus sits between body
   * and 11.49pt display operators, so 1.1 admits true headings safely. */
  headingFontRatio: 1.095,
  /** Word ceiling for standalone/numbered-section heuristics, never a
   * veto on independently display-sized headings. */
  headingMaxWords: 10,
  /** outline dest y matches a block top within this × the page's line delta. */
  outlineYToleranceLines: 1.5,
  // ── 11-06 corpus calibration additions (D11-02/D11-06 tuned values) ──────
  // Pattern 6a — page-furniture suppression (repeated running heads / feet +
  // bare page numbers). Calibrated against: wage-labour (35 bare page-number
  // blocks + section-end gaps manufacturing unsupported regions), TRACE (13
  // running-head blocks interleaving the body), YouAreTheOne (per-page
  // running heads whose repetition broke quote resolution at the anchor gate).
  /** digit-normalized first/last-band text repeating on ≥ this many pages is
   * furniture (running head/foot). */
  furnitureRepeatPages: 3,
  /** a page-edge band sharing a run of this many words with page-edge bands
   * on furnitureRepeatPages pages is furniture (section-labelled running
   * heads — ADR 0016 column calibration, SR2). */
  furniturePhraseWords: 4,
  /** a furniture candidate band must be at most this many characters.
   * 60 → 100 at the ADR 0016 column calibration: the RCI pamphlet's running
   * head ("4 How to build the organisation: Selected organisational
   * documents of the RCI") is 79 characters and was read as body text on
   * every page. */
  furnitureMaxChars: 100,
  // Pattern 6b — super/subscript band merge. Calibrated against TRACE's
  // display equations: math script bands (8pt) sit 4.5–9.6pt from their base
  // band (10.9pt) and were splitting equations into 2–4 blocks. Merging a
  // smaller-dominant-size band into its larger-size neighbor within this ×
  // the page's line delta reconstructs one equation block (the labeled
  // structure) without touching uniform-size documents.
  /** a band whose dominant font is smaller than an adjacent band's merges
   * into it when the y-distance is under this × the page's line delta. */
  scriptBandRatio: 0.75,
  /** a band that is BOTH a tiny fragment (≤ scriptFragmentChars) AND
   * smaller-dominant-size than an adjacent band — a pure script decoration
   * such as a stacked ∑/∏ under-limit — merges within this × line delta.
   * TRACE's under-limits "𝑘=0" (7.97pt over a 10.91pt body) sit 11.88pt
   * below their equation band, outside the 0.75 window (10.16pt), and
   * orphaned as standalone paragraph blocks. The AND-qualification is the
   * safety: a body-SIZED short line (a paragraph's last line, "given by:")
   * is never size-qualified, and a math-heavy body LINE exceeds the char
   * cap, so both keep the 0.75 window and near-line-delta paragraph
   * spacing never fuses (11-06 continuation calibration). */
  scriptFragmentGapRatio: 1,
  // Pattern 5b — standalone-line + bold-section heuristics. A SHORT line
  // (≤ headingMaxWords) whose gap ABOVE exceeds paragraph spacing is its own
  // group (resume section titles at Δ14–16 vs body Δ12; display equations
  // with display skips both sides — both labeled as their own blocks). The
  // bold-section fallback arm then promotes standalone ASCII titles of ≤ this
  // many words (no sentence punctuation) to headings: unpdf exposes only
  // generic fontFamily ("serif"), so boldness is invisible — the corpus
  // showed same-size bold sections ("Summary", "Core Strengths",
  // "Experience") need this arm, while 4+ word standalone lines ("Orphic
  // Hymn to Artemis") and sentence-shaped lines stay paragraphs.
  /** a standalone short line must stop short of this share of its region's
   * measure (ADR 0016: a narrow column's full first line is not a title). */
  standaloneMeasureRatio: 0.85,
  /** bold-section fallback: standalone ASCII title at body size becomes a
   * heading when at most this many words. */
  sectionTitleMaxWords: 3,
  /** a band this many non-whitespace characters or fewer, sitting within
   * scriptBandRatio × line delta of a neighbor, is an equation fragment
   * (superscript sums/indices like "Õ∞", "𝑘𝑘", "𝑘=0") — merged into the
   * neighbor regardless of relative font size (some producers set display
   * operators LARGER than the base). 8 → 12 at calibration: merged fragment
   * chains ("\"#\"#∞∞ÕÕ𝑘𝑘" = 10 chars) must keep cascading into the base
   * band — an 8-char cap stalled the chain one band short. */
  scriptFragmentChars: 12,
} as const;

// ── Small numeric helpers ────────────────────────────────────────────────────
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function nonWsChars(s: string): number {
  return s.replace(/\s+/g, "").length;
}

/** Items with non-whitespace content (pdfjs emits zero-width empty-string
 * items at BT/ET block boundaries — the synthetic fixtures produce one per
 * page; they must never vote, band, or assemble). */
function realItems(items: StructuredTextItem[]): StructuredTextItem[] {
  return items.filter((i) => i.str.trim().length > 0);
}

/** Modal (most frequent) baseline delta between distinct y levels — the
 * page's line height. Falls back to the modal fontSize for single-line pages. */
function modalLineDelta(items: StructuredTextItem[]): number {
  const ys = [...new Set(items.map((i) => round2(i.y)))].sort((a, b) => b - a);
  // Steps under half an em are one line's items set a hair apart (763.8 vs
  // 763.7 in a magazine running head), never a line height — counted, they
  // can out-vote the real one on a column page (ADR 0016 calibration).
  const floor = 0.5 * modalFontSize(items);
  const counts = new Map<number, number>();
  for (let i = 1; i < ys.length; i++) {
    const prev = ys[i - 1];
    const curr = ys[i];
    if (prev === undefined || curr === undefined) continue;
    const delta = round2(prev - curr);
    if (delta <= 0 || delta < floor) continue;
    counts.set(delta, (counts.get(delta) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [delta, count] of counts) {
    if (count > bestCount || (count === bestCount && delta > best)) {
      best = delta;
      bestCount = count;
    }
  }
  return best > 0 ? best : modalFontSize(items);
}

/** Modal fontSize; char-weighted when `charWeighted` (the body-size estimate
 * the heading rule compares against — Pattern 5 fallback). */
function modalFontSize(items: StructuredTextItem[], charWeighted = false): number {
  const counts = new Map<number, number>();
  for (const it of items) {
    const weight = charWeighted ? Math.max(1, nonWsChars(it.str)) : 1;
    const key = round2(it.fontSize);
    counts.set(key, (counts.get(key) ?? 0) + weight);
  }
  let best = 0;
  let bestWeight = -1;
  for (const [size, weight] of counts) {
    if (weight > bestWeight) {
      best = size;
      bestWeight = weight;
    }
  }
  return best > 0 ? best : 12;
}

// ── Line banding (shared by furniture suppression and assembly) ──────────────
/** One y-band ≈ one visual row. `y` is the band's topmost baseline; items are
 * kept in content order for downstream x-sorting. */
interface LineBand {
  y: number;
  items: StructuredTextItem[];
}

/** Bin items into y-bands (rows). PDF y increases UP, so a band's reference y
 * is its FIRST (topmost) item after sorting y-descending; an item joins the
 * current band when the drop from the reference stays within `tolerance`
 * (bandYToleranceRatio × modal line height). */
function binIntoBands(items: StructuredTextItem[], tolerance: number): LineBand[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const bands: LineBand[] = [];
  for (const it of sorted) {
    const band = bands[bands.length - 1];
    if (band && band.y - it.y <= tolerance) {
      band.items.push(it);
    } else if (band) {
      bands.push({ y: it.y, items: [it] });
    } else {
      bands.push({ y: it.y, items: [it] });
    }
  }
  return bands;
}

// ── Page-furniture suppression (11-06 calibration — Pattern 6a) ──────────────
/** Normalize a band text into a furniture-comparison key: lowercase,
 * whitespace-collapsed, digit-runs → "#" (running heads carry varying page
 * numbers; "A Science of Reality: … 3" and "… 4" must compare equal). */
function furnitureKey(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[0-9]+/g, "#")
    .toLowerCase();
}

/** A bare page number band ("1".."2026", optionally decorated) — the classic
 * page folio. Only ever considered at a page's first/last band. */
function isBarePageNumber(text: string): boolean {
  return /^[#|\-–—\s]*[0-9]{1,4}[#|\-–—\s]*$/.test(text.replace(/\s+/g, " ").trim());
}

/**
 * stripPageFurniture — remove repeated running heads/feet and bare page
 * numbers from each page's items, BEFORE classification and assembly
 * (11-06 corpus calibration). Furniture is a FIRST-or-LAST band phenomenon:
 * a candidate must sit at a page edge, be short (≤ furnitureMaxChars), and
 * either be a bare page number or repeat (digit-normalized) on ≥
 * furnitureRepeatPages pages. Everything stripped here was breaking the
 * corpus three ways: furniture blocks polluted block agreement, section-end
 * gaps down to a lone page number manufactured unsupported "figure" regions,
 * and repeated head text made the SC#4a quote-resolution gate ambiguous.
 * Pages whose only content was furniture become empty — honestly blank
 * (not a "non-text region"), and still counted as near-empty for the
 * scanned verdict, which runs on the stripped pages.
 */
export function stripPageFurniture(pages: StructuredTextItem[][]): StructuredTextItem[][] {
  // Pass 1 — band each page once, collect first/last band candidate keys.
  interface PageBands {
    bands: LineBand[];
    firstKey: string | null;
    lastKey: string | null;
    /** the same edge bands read left to right, word-spaced — the shared-
     * phrase comparison needs real word boundaries (content order can
     * glue a section label to the publication name). */
    firstPhraseKey: string | null;
    lastPhraseKey: string | null;
  }
  const banded: PageBands[] = pages.map((page) => {
    const real = realItems(page);
    if (real.length === 0) {
      return {
        bands: [],
        firstKey: null,
        lastKey: null,
        firstPhraseKey: null,
        lastPhraseKey: null,
      };
    }
    const lineDelta = modalLineDelta(real);
    const bands = binIntoBands(real, PDF_THRESHOLDS.bandYToleranceRatio * lineDelta);
    if (bands.length < 2) {
      // Single-band pages have no interior to protect furniture FROM —
      // never strip (a lone heading or lone paragraph is not furniture).
      return { bands, firstKey: null, lastKey: null, firstPhraseKey: null, lastPhraseKey: null };
    }
    const textOf = (band: LineBand): string =>
      band.items
        .map((i) => i.str)
        .join("")
        .replace(/\s+/g, " ")
        .trim();
    const spacedTextOf = (band: LineBand): string =>
      [...band.items]
        .sort((a, b) => a.x - b.x)
        .map((i) => i.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    const short = (t: string) => t.length > 0 && t.length <= PDF_THRESHOLDS.furnitureMaxChars;
    // ISOLATION (calibration lesson): furniture floats apart from the body.
    // A first/last band must be separated from the page's remaining content
    // by more than paragraph spacing — TRACE's bibliography opens pages with
    // reference entries that BEGIN with the running-head text ("A Science
    // Reality: … 3" as a citation title); those sit at normal line spacing
    // and are CONTENT, never furniture. Distance is absolute (y descends:
    // the first band is ABOVE its inner neighbor, the last band BELOW).
    const isolatedFromBody = (edge: LineBand, inner: LineBand): boolean =>
      Math.abs(edge.y - inner.y) > PDF_THRESHOLDS.paragraphGapRatio * lineDelta;
    const first = textOf(bands[0]!);
    const last = textOf(bands[bands.length - 1]!);
    const firstEdge = short(first) && isolatedFromBody(bands[0]!, bands[1]!);
    const lastEdge =
      short(last) && isolatedFromBody(bands[bands.length - 1]!, bands[bands.length - 2]!);
    return {
      bands,
      firstKey: firstEdge ? furnitureKey(first) : null,
      lastKey: lastEdge ? furnitureKey(last) : null,
      firstPhraseKey: firstEdge ? furnitureKey(spacedTextOf(bands[0]!)) : null,
      lastPhraseKey: lastEdge ? furnitureKey(spacedTextOf(bands[bands.length - 1]!)) : null,
    };
  });

  const repeatCounts = new Map<string, number>();
  // Running heads that carry a section label beside the publication's name
  // ("2 Socialist Revolution # 2 September | October 2017 Editorial") differ
  // page to page; the phrase they share does not. A head shares a run of
  // furniturePhraseWords words with heads on furnitureRepeatPages pages
  // (ADR 0016 column calibration — SR2).
  const phrases = (key: string): string[] => {
    const words = key.split(" ").filter(Boolean);
    const n = PDF_THRESHOLDS.furniturePhraseWords;
    const out: string[] = [];
    for (let i = 0; i + n <= words.length; i++) out.push(words.slice(i, i + n).join(" "));
    return out;
  };
  const phrasePages = new Map<string, Set<number>>();
  banded.forEach(({ firstKey, lastKey, firstPhraseKey, lastPhraseKey }, pageIndex) => {
    for (const key of [firstKey, lastKey]) {
      if (key) repeatCounts.set(key, (repeatCounts.get(key) ?? 0) + 1);
    }
    for (const key of [firstPhraseKey, lastPhraseKey]) {
      if (!key) continue;
      for (const phrase of phrases(key)) {
        const seen = phrasePages.get(phrase) ?? new Set<number>();
        seen.add(pageIndex);
        phrasePages.set(phrase, seen);
      }
    }
  });
  const isFurniture = (key: string | null, phraseKey: string | null): boolean => {
    if (key === null) return false;
    return (
      isBarePageNumber(key) ||
      (repeatCounts.get(key) ?? 0) >= PDF_THRESHOLDS.furnitureRepeatPages ||
      phrases(phraseKey ?? "").some(
        (phrase) => (phrasePages.get(phrase)?.size ?? 0) >= PDF_THRESHOLDS.furnitureRepeatPages,
      )
    );
  };

  // Pass 2 — drop furniture band items.
  return pages.map((page, pageIndex) => {
    const { bands, firstKey, lastKey, firstPhraseKey, lastPhraseKey } = banded[pageIndex]!;
    if (firstKey === null && lastKey === null) return page;
    const real = realItems(page);
    const drop = new Set<StructuredTextItem>();
    if (isFurniture(firstKey, firstPhraseKey)) for (const it of bands[0]!.items) drop.add(it);
    const lastBand = bands[bands.length - 1];
    if (lastBand && bands.length > 1 && isFurniture(lastKey, lastPhraseKey)) {
      for (const it of lastBand.items) drop.add(it);
    }
    if (drop.size === 0) return page;
    // Empty-string pdfjs artifacts were already excluded by realItems; strip
    // only REAL items so the page's remaining content is untouched.
    return real.filter((it) => !drop.has(it));
  });
}

// ── classifyDocument — page-weighted document verdicts (Pattern 4 + D11-03) ──
/** The document-level detection verdict: `scanned` weighs near-empty pages
 * against ALL pages. Columns are no longer a document verdict (ADR 0016) —
 * every page's reading order is rebuilt on its own. */
export interface DocumentVerdict {
  totalPages: number;
  textBearingPages: number;
  nearEmptyPages: number;
  scanned: boolean;
}

/** Classify per-page text-item arrays into page-weighted verdicts. Pure —
 * hand-buildable in tests; `pdfToBlocks` feeds it the real extraction. */
export function classifyDocument(pages: StructuredTextItem[][]): DocumentVerdict {
  let textBearingPages = 0;
  let nearEmptyPages = 0;
  for (const page of pages) {
    const real = realItems(page);
    const chars = real.reduce((n, it) => n + nonWsChars(it.str), 0);
    const isTextBearing =
      real.length >= PDF_THRESHOLDS.scannedItemFloor && chars >= PDF_THRESHOLDS.scannedCharFloor;
    const isNearEmpty =
      real.length < PDF_THRESHOLDS.nearEmptyItemFloor || chars < PDF_THRESHOLDS.nearEmptyCharFloor;
    if (isTextBearing) textBearingPages += 1;
    if (isNearEmpty) nearEmptyPages += 1;
  }
  const totalPages = pages.length;
  return {
    totalPages,
    textBearingPages,
    nearEmptyPages,
    scanned: totalPages > 0 && nearEmptyPages > PDF_THRESHOLDS.scannedMajorityRatio * totalPages,
  };
}

// ── Error mapping + page cap (Pattern 7 / Pitfalls 6 + 9) ────────────────────
/** Map a pdfjs failure to a typed refusal by error NAME — the stable pattern:
 * the PasswordException / InvalidPDFException classes exist in unpdf's
// bundled types but are NOT re-exported from the index, so name-string
 * matching is the contract (verified against unpdf 1.8.1; A6). Returns null
 * for unknown errors — the caller rethrows and the orchestrator's catch maps
 * non-IngestionError throws to `server-error`. */
export function mapPdfjsError(err: unknown): IngestionError | null {
  if (typeof err === "object" && err !== null) {
    const name = (err as { name?: unknown }).name;
    if (name === "PasswordException") {
      // Never decrypt (T-11-06) — refuse with the typed reason.
      return new IngestionError(
        "pdf-encrypted",
        "This PDF is password-protected, so its text cannot be read.",
      );
    }
    if (name === "InvalidPDFException") {
      return new IngestionError(
        "pdf-unreadable",
        "This PDF could not be opened — it may be corrupt or not a PDF.",
      );
    }
  }
  return null;
}

/** Refuse documents over the page cap BEFORE any extract call (Pitfall 9 —
 * `extractTextItems` processes ALL pages in one call; the cap must bound that
 * work). Exported so the orchestrator can pre-check the same invariant. */
export function assertPageCap(numPages: number): void {
  if (numPages > PDF_MAX_PAGES) {
    throw new IngestionError(
      "pdf-too-large",
      `This PDF has ${numPages} pages; the limit is ${PDF_MAX_PAGES}.`,
    );
  }
}

// ── withPdfDocument — one proxy, caps first, race the timeout (Pattern 2) ────
/** Run `op` against ONE document proxy: `maxImageSize` caps image-bomb
 * decompression inside pdfjs, the page cap bounds extraction work, the whole
 * operation races the extraction timeout, and the proxy is ALWAYS destroyed
 * (`loadingTask.destroy()` — the caller owns the lifecycle; unpdf's own
 * `withDocument` helper is not used because it destroys ITS proxies only). */
export async function withPdfDocument<T>(
  bytes: Uint8Array,
  op: (pdf: PDFDocumentProxy) => Promise<T>,
): Promise<T> {
  let pdf: PDFDocumentProxy;
  try {
    pdf = await getDocumentProxy(bytes, { maxImageSize: MAX_IMAGE_PIXELS });
  } catch (err) {
    const mapped = mapPdfjsError(err);
    throw mapped ?? err;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    assertPageCap(pdf.numPages);
    try {
      return await Promise.race([
        op(pdf),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new IngestionError(
                  "server-error",
                  "PDF extraction timed out — the document was too complex to read safely.",
                ),
              ),
            PDF_EXTRACTION_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Each page's size in PDF user space (its MediaBox — the same space the
 * text items' x/y live in), for finding a spread's fold (ADR 0016). */
async function pageSizes(pdf: PDFDocumentProxy): Promise<PageGeometry[]> {
  const sizes: PageGeometry[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = (await pdf.getPage(n)).view;
    sizes.push({ width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) });
  }
  return sizes;
}

// ── Outline machinery — author-declared structure (Pattern 5, Pitfall 10) ────
/** Minimal outline-entry shape the flattener reads (pdfjs's OutlineNode minus
 * display-only fields — keeps the stub-injectable surface small for tests). */
export interface OutlineEntryLike {
  title: string;
  dest: string | Array<any> | null;
  url: string | null;
  items: OutlineEntryLike[];
}

/** The pdfjs surface outline resolution needs (the real proxy satisfies this
 * structurally; the unit suite injects a stub — Pitfall 10's two dest shapes
 * are provable without an extra fixture). */
export interface OutlineCapablePdf {
  getOutline(): Promise<OutlineEntryLike[] | null>;
  getDestination(id: string): Promise<Array<any> | null>;
  getPageIndex(ref: unknown): Promise<number>;
}

/** One resolved outline heading target. `level` is clamp(depth + 2, 2, 6) —
 * top-level bookmarks coerce to h2 because article bodies start at h2 (the
 * one-h1 rule; ArticleView renders the title from provenance). */
export interface OutlineTarget {
  title: string;
  pageIndex: number;
  /** XYZ top y in PDF user space (y-UP), or null for Fit/no-y dests —
   * treated as "top of page". */
  destY: number | null;
  level: 2 | 3 | 4 | 5 | 6;
  /** Issue #208 — the entry's depth in the outline tree (top level = 0),
   * unclamped: the Contents review's "Chapters from: level 1 / 2 / 3". */
  depth: number;
  /** Issue #121 — a chapter entry: top level, or a child of the one
   * top-level entry when that single entry wraps the whole document (the
   * EPUB table-of-contents rule). Deeper entries are sections, never
   * chapters. */
  chapter: boolean;
}

/** Flatten the outline tree, carrying depth (top level = 0). */
function flattenOutline(
  entries: OutlineEntryLike[],
): Array<{ entry: OutlineEntryLike; depth: number }> {
  const out: Array<{ entry: OutlineEntryLike; depth: number }> = [];
  const walk = (list: OutlineEntryLike[], depth: number): void => {
    for (const entry of list) {
      out.push({ entry, depth });
      if (entry.items && entry.items.length > 0) walk(entry.items, depth + 1);
    }
  };
  walk(entries, 0);
  return out;
}

/** Extract the XYZ top y from a resolved destination array. VERIFIED against
 * the real pdfjs shape (synthetic-outline.pdf): explicit dests come back as
 * `[RefProxy, {name:"XYZ"}, left, top, zoom]` — the coordinates are FLAT
 * array elements, NOT `.args` (the RESEARCH sketch's `.args` form is kept as
 * a defensive fallback only). Non-XYZ modes (Fit etc.) return null ⇒ the
 * coercion treats the dest as "top of page". */
function destTopY(dest: Array<any>): number | null {
  const mode = dest[1];
  if (mode && typeof mode === "object" && "name" in mode) {
    const name = (mode as { name?: unknown }).name;
    if (name !== "XYZ") return null;
    const flatTop = dest[3];
    if (typeof flatTop === "number") return flatTop;
    const args = (mode as { args?: unknown }).args;
    if (Array.isArray(args) && typeof args[1] === "number") {
      return args[1] as number;
    }
  }
  return null;
}

/** The title of an outline whose one top-level entry wraps everything:
 * that entry names the document (its children are the chapters). Undefined
 * for any other outline shape. */
export function singleRootTitle(outline: readonly OutlineEntryLike[] | null): string | undefined {
  if (outline?.length !== 1) return undefined;
  const root = outline[0]!;
  return (root.items?.length ?? 0) > 0 ? root.title : undefined;
}

/** Resolve the outline into flat heading targets. url-bearing entries are
 * external links, not headings; null dests have no target; string dests
 * resolve through getDestination (named destinations — many LaTeX/Word
 * exporters use them); explicit arrays pass through as-is (Pitfall 10). */
export async function outlineHeadingTargets(pdf: OutlineCapablePdf): Promise<OutlineTarget[]> {
  const outline = await pdf.getOutline();
  if (!outline || outline.length === 0) return [];
  const targets: OutlineTarget[] = [];
  // One top-level entry wrapping everything names the document, not a
  // chapter: its children are the chapters.
  const chapterDepth = singleRootTitle(outline) !== undefined ? 1 : 0;
  for (const { entry, depth } of flattenOutline(outline)) {
    if (entry.url || !entry.dest) continue;
    const dest = typeof entry.dest === "string" ? await pdf.getDestination(entry.dest) : entry.dest;
    if (!dest || dest.length === 0) continue;
    try {
      const pageIndex = await pdf.getPageIndex(dest[0]);
      const level = Math.max(2, Math.min(6, depth + 2)) as 2 | 3 | 4 | 5 | 6;
      targets.push({
        title: entry.title,
        pageIndex,
        destY: destTopY(dest),
        level,
        depth,
        chapter: depth === chapterDepth,
      });
    } catch {
      // Unresolvable page ref — skip this entry honestly rather than fail
      // the whole document over one broken bookmark.
    }
  }
  return targets;
}

// ── Assembly (Pattern 6) ──────────────────────────────────────────────────────
/** One block under construction. Paragraph drafts carry the geometry the
 * outline coercion needs (page index, approximate line-box top, dominant
 * fontSize, the page's modal line delta). */
interface DraftBlock {
  kind: "paragraph" | "heading" | "unsupported";
  level?: 2 | 3 | 4 | 5 | 6;
  /** paragraph/heading body text (inline runs are built at emit time). */
  text?: string;
  /** unsupported diagnostics. */
  originalKind?: string;
  plainDescription?: string;
  /** true when this paragraph group is a standalone short line (Pattern 5b —
   * gap-above beyond paragraph spacing, ≤ headingMaxWords) OR the first
   * group on its page (a section opener at a page top has no in-page
   * gap-above to measure). The bold-section + numbered-section fallback
   * arms key off these flags. */
  standalone?: boolean;
  pageTop?: boolean;
  pageIndex: number;
  /** first-line baseline + dominant fontSize ≈ the line-box top. */
  topY: number;
  fontSize: number;
  /** the page's modal line delta (outline y-tolerance scale). */
  lineDelta: number;
}

const NON_TEXT_REGION_DESCRIPTION =
  "A page or region with no extractable text — likely a figure, chart, or table.";

/** Bold-section title shape (11-06 calibration — Pattern 5b): letter-first,
 * ASCII letters/digits/spaces plus the light connective punctuation real
 * section titles use. Excludes sentence terminators, quotes, brackets, and
 * every math glyph class (display equations must never match). */
const SECTION_TITLE_TEXT = /^[A-Za-z][A-Za-z0-9\s&'/,-]*$/;

/** Numbered-section shape (11-06 calibration — Pattern 5b): a dotted
 * section number followed by the title ("5.3 Metaphysics: …"). The dot
 * separates real section headings from table rows and footnote markers. */
const NUMBERED_SECTION_TEXT = /^\d+(\.\d+)+\s+\S/;

// ── Letter furniture and front matter (issue #183) ───────────────────────────
// A book of collected letters sets each letter's date, salutation, closing
// and signature on short lines of their own, so the standalone-line and
// display-size heading rules promoted them into the contents. These shapes
// are general letter conventions, not one book's: a section title never
// opens "Dear …", is never a bare date, and a short body-size title never
// ends in a comma.
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const ORDINAL_DAY = "\\d{1,2}(?:st|nd|rd|th)?";
/** A line that is only a date: "January 9, 1940", "9 January 1940",
 * "Jan. 3, 1940", "1940-01-09" (an optional trailing full stop). */
const DATE_LINE = new RegExp(
  `^(?:${MONTH}\\s+${ORDINAL_DAY},?\\s+\\d{4}|${ORDINAL_DAY}\\s+${MONTH},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})\\.?$`,
  "i",
);
/** A salutation opens with "Dear" (or "My dear"), comma or not. */
const SALUTATION = /^(?:my\s+)?dear\b/i;

/** A letter's date, salutation or closing ("Yours fraternally,") — judged
 * on short body-size lines. At display size only the date and salutation
 * shapes count (settleHeadings). */
function isLetterFurniture(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.endsWith(",") || SALUTATION.test(trimmed) || DATE_LINE.test(trimmed);
}

/** A bare section numeral: roman I–XXXIX (either case) or a short arabic
 * number, with an optional full stop. Never a heading on its own. */
const BARE_NUMERAL =
  /^(?:(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})|(?=[IVX])X{0,3}(?:IX|IV|V?I{0,3})|\d{1,3})\.?$/;

/** A line that stops on a word a title cannot end with — the lead-in to a
 * quotation ("You say that"). Applied to body-size lines only. */
const DANGLING_END =
  /\b(?:a|an|the|and|or|but|nor|of|to|in|on|at|by|for|with|from|that|which|who|as|than|if|because|is|are|was|were)$/i;

/** Bookmark titles and block text compared ignoring case, punctuation and
 * quote styles. */
function normalizeTitle(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Where an outline entry landed, as a draft index: null when its
 * destination landed on no block, -1 when its block was dropped since. */
type Landing = number | null;

const isLiveLanding = (landing: Landing): landing is number => landing !== null && landing >= 0;

/**
 * Issue #187 — correct early outline landings forward to the printed heading.
 * LaTeX/hyperref `\chapter*` + `\addcontentsline` PDFs commonly point each
 * bookmark at the PREVIOUS anchor (a footnote, the last section, the
 * contents page, the previous chapter's opening), so a chapter would start
 * before its heading — often pages before it. When an entry's landing block
 * does not read as its title, the first heading or paragraph after the
 * landing that does is taken instead. The search stops before the block
 * where the next entry landed (the end of the document for the last one), so
 * a correction only ever moves a start later, within the span the
 * destination alone gave it, and entries keep their outline order. An entry
 * that landed on no block searches from the start of its destination page.
 * Without an exact title match the positional landing stands (ADR 0016).
 */
function correctedLandings(
  targets: readonly OutlineTarget[],
  positional: readonly Landing[],
  drafts: readonly DraftBlock[],
): Landing[] {
  const titleOf = (i: number) => normalizeTitle(drafts[i]?.text ?? "");
  return targets.map((target, t) => {
    const landing = positional[t] ?? null;
    const title = normalizeTitle(target.title);
    // A title with no letters ("1", "IV") is no evidence: bare numerals are
    // too common in running text to identify a heading.
    if (!/\p{L}/u.test(title)) return landing;
    if (landing !== null && (!isLiveLanding(landing) || titleOf(landing) === title)) return landing;
    const start =
      landing === null ? drafts.findIndex((d) => d.pageIndex >= target.pageIndex) : landing + 1;
    if (start < 0) return landing;
    const end = positional.slice(t + 1).find(isLiveLanding) ?? drafts.length;
    for (let i = start; i < end; i += 1) {
      const kind = drafts[i]!.kind;
      if ((kind === "paragraph" || kind === "heading") && titleOf(i) === title) return i;
    }
    return landing;
  });
}

/** Assemble ONE page into ordered draft blocks, region by region in reading
 * order (ADR 0016 — `orderPage`). A page with one region is read top to
 * bottom exactly as before the rebuild — from its own items, not the
 * region's drop-cap-joined copy, so a single-column document's blocks stay
 * byte-identical to what it produced before. With several regions (columns, the
 * halves of a spread), each region is assembled on its own — its own line
 * height, its own paragraph gaps — and the regions follow one another. A
 * paragraph that runs from the foot of one column to the head of the next
 * is joined back into one block (`continuesAcrossRegions`). */
function assemblePage(
  pageIndex: number,
  items: StructuredTextItem[],
  regions: StructuredTextItem[][] = [items],
): DraftBlock[] {
  if (regions.length <= 1) return assembleRegion(pageIndex, items, false).drafts;
  const drafts: DraftBlock[] = [];
  for (const region of regions) {
    const assembled = assembleRegion(pageIndex, region, true);
    const [first, ...rest] = assembled.drafts;
    const last = drafts[drafts.length - 1];
    if (first && last && continuesAcrossRegions(last, first, assembled)) {
      last.text = joinLines(last.text ?? "", first.text ?? "");
      drafts.push(...rest);
    } else {
      drafts.push(...assembled.drafts);
    }
  }
  return drafts;
}

/** Join two line texts: a trailing hyphen before a lowercase start
 * dehyphenates (drop the hyphen, no space); anything else joins with one
 * space. */
function joinLines(text: string, line: string): string {
  if (text.endsWith("-") && /^[a-z]/.test(line)) return text.slice(0, -1) + line;
  return text + " " + line;
}

/** Does the paragraph at the foot of one region carry on at the head of the
 * next? A column break mid-sentence is the common case. Evidence in order:
 * a trailing hyphen or a lowercase start always continues; an indented
 * first line always starts a new paragraph; otherwise an unfinished
 * sentence continues, and a finished one continues only in a layout that
 * marks new paragraphs by indenting them. */
function continuesAcrossRegions(
  last: DraftBlock,
  first: DraftBlock,
  region: { firstIndented: boolean; usesIndents: boolean },
): boolean {
  if (last.kind !== "paragraph" || first.kind !== "paragraph") return false;
  if (last.fontSize !== first.fontSize || last.standalone || first.standalone) return false;
  const previous = (last.text ?? "").trimEnd();
  const next = (first.text ?? "").trimStart();
  if (previous.endsWith("-") || /^\p{Ll}/u.test(next)) return true;
  if (region.firstIndented) return false;
  if (!ENDS_SENTENCE.test(previous)) return true;
  return region.usesIndents;
}

/** A finished sentence: terminal punctuation, then any closing quotes or
 * brackets. */
const ENDS_SENTENCE = /[.!?:;…]["”’)\]]*$/u;

/** Rejoin paragraphs a column layout broke apart (ADR 0016): a paragraph
 * that stops mid-sentence above an in-column photo and carries on below it,
 * or at the foot of a page and on at the head of the next. Only on pages
 * whose reading order was rebuilt from columns, and only on strong evidence
 * — the next part starts in lowercase after an unfinished sentence, or
 * finishes a hyphenated word. Figure stand-ins between the parts move after
 * the rejoined paragraph. */
function joinColumnContinuations(drafts: DraftBlock[], columnPages: Set<number>): DraftBlock[] {
  const out: DraftBlock[] = [];
  for (const draft of drafts) {
    // The most recent paragraph, looking past figure stand-ins only.
    let k = out.length - 1;
    while (k >= 0 && out[k]!.kind === "unsupported") k--;
    const prev = k >= 0 ? out[k]! : null;
    const continues =
      prev !== null &&
      prev.kind === "paragraph" &&
      draft.kind === "paragraph" &&
      columnPages.has(prev.pageIndex) &&
      columnPages.has(draft.pageIndex) &&
      draft.pageIndex - prev.pageIndex <= 1 &&
      prev.fontSize === draft.fontSize &&
      /^\p{Ll}/u.test((draft.text ?? "").trimStart()) &&
      !ENDS_SENTENCE.test((prev.text ?? "").trimEnd());
    if (continues) {
      prev.text = joinLines((prev.text ?? "").trimEnd(), (draft.text ?? "").trimStart());
    } else {
      out.push(draft);
    }
  }
  return out;
}

/** Assemble ONE region's real items into ordered draft blocks: y-descending
 * line bands → intra-line x-gap joins → paragraph grouping on vertical-gap /
 * font-regime change → hyphenation joins. A vertical gap beyond
 * figureGapLines line-heights emits ONE honest unsupported block between the
 * surrounding paragraphs (DOC-06 disclosure — figure-heavy PDFs may then
 * honestly derive low confidence downstream; ING-06 working, not a bug).
 * Also reports how the region's first line and paragraphs are set, for the
 * cross-region paragraph join. `inColumn` marks one region of a page with
 * several (ADR 0016). */
function assembleRegion(
  pageIndex: number,
  items: StructuredTextItem[],
  inColumn: boolean,
): { drafts: DraftBlock[]; firstIndented: boolean; usesIndents: boolean } {
  const empty = { drafts: [], firstIndented: false, usesIndents: false };
  if (items.length === 0) return empty;
  const lineDelta = modalLineDelta(items);
  let bands = binIntoBands(items, PDF_THRESHOLDS.bandYToleranceRatio * lineDelta);

  // Script-band merge (11-06 calibration — Pattern 6b): a band whose dominant
  // font is smaller than an adjacent band's, or whose entire text is a tiny
  // fragment (≤ scriptFragmentChars — super/subscript sums and indices like
  // "Õ∞", "𝑘𝑘", "𝑘=0"), is equation script sitting close to its base line
  // (TRACE's display equations: script bands 4.5–9.6pt from their base, some
  // set LARGER than the body by the producer). Converge-loop each such band
  // into the CLOSER adjacent band within scriptBandRatio × line delta so one
  // equation is one block — the labeled structure (a superscript band sits
  // closest to its own base line; chains of fragments coalesce stepwise
  // toward it). Uniform-size, full-line documents never have bands inside
  // the tolerance (body spacing is a full line delta) and are untouched.
  {
    const dominant = (band: LineBand): number => {
      const weights = new Map<number, number>();
      for (const it of band.items) {
        const size = round2(it.fontSize);
        weights.set(size, (weights.get(size) ?? 0) + Math.max(1, nonWsChars(it.str)));
      }
      let size = 0;
      let best = -1;
      for (const [s, w] of weights) {
        if (w > best) {
          size = s;
          best = w;
        }
      }
      return size;
    };
    const chars = (band: LineBand): number =>
      band.items.reduce((n, it) => n + nonWsChars(it.str), 0);
    /** A band's bottom edge (min item y) — merged fragment chains grow
     * downward, so proximity to the NEXT band must be measured from the
     * bottom, not from the stale top reference y. */
    const bottom = (band: LineBand): number => Math.min(...band.items.map((it) => it.y));
    const tol = PDF_THRESHOLDS.scriptBandRatio * lineDelta;
    const orphanTol = PDF_THRESHOLDS.scriptFragmentGapRatio * lineDelta;
    const sizes = bands.map(dominant);
    const charCounts = bands.map(chars);
    const sizeQualified = (i: number): boolean =>
      sizes[i]! < (sizes[i - 1] ?? -Infinity) || sizes[i]! < (sizes[i + 1] ?? -Infinity);
    // A whole word ("BRANCH", the last line of a display title) is never a
    // script fragment, however short: scripts are indices and operators.
    const isWord = (band: LineBand): boolean =>
      /^\p{L}{3,}[\p{P}]?$/u.test(
        band.items
          .map((it) => it.str)
          .join("")
          .trim(),
      );
    const charQualified = (i: number): boolean =>
      charCounts[i]! <= PDF_THRESHOLDS.scriptFragmentChars && !isWord(bands[i]!);
    const isScriptBand = (i: number): boolean => charQualified(i) || sizeQualified(i);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < bands.length; i++) {
        if (!isScriptBand(i)) continue;
        const curr = bands[i]!;
        const prev = i > 0 ? bands[i - 1]! : null;
        const next = i + 1 < bands.length ? bands[i + 1]! : null;
        // A pure decoration fragment (tiny AND script-sized — a stacked
        // operator limit) may reach a full line delta: it sits further from
        // its base line than inline script. Everything else — body-sized
        // short lines, math-heavy body lines — keeps the tighter window so
        // paragraph line spacing never fuses.
        const window = charQualified(i) && sizeQualified(i) ? orphanTol : tol;
        // A line of WORDS stacked over or under its neighbour — the second
        // line of a display title set smaller than the first — is never
        // script: script sits beside its base glyphs. (Equation lines, whose
        // math-alphabet glyphs never spell plain words, keep merging.)
        const stacked = (other: LineBand): boolean => {
          const text = curr.items.map((it) => it.str).join(" ");
          if ((text.match(/[A-Za-z]{3,}/g) ?? []).length < 2) return false;
          const span = (band: LineBand) => ({
            x0: Math.min(...band.items.map((it) => it.x)),
            x1: Math.max(...band.items.map((it) => it.x + it.width)),
          });
          const a = span(curr);
          const o = span(other);
          return Math.min(a.x1, o.x1) - Math.max(a.x0, o.x0) > 0.5 * (a.x1 - a.x0);
        };
        const prevOk = prev !== null && bottom(prev) - curr.y <= window && !stacked(prev);
        const nextOk = next !== null && bottom(curr) - next.y <= window && !stacked(next);
        let target: number | null = null;
        if (prevOk && nextOk) {
          target = bottom(prev) - curr.y <= bottom(curr) - next.y ? i - 1 : i + 1;
        } else if (prevOk) {
          target = i - 1;
        } else if (nextOk) {
          target = i + 1;
        }
        if (target === null) continue;
        const into = bands[target]!;
        into.items.push(...curr.items);
        into.y = Math.max(into.y, curr.y);
        bands.splice(i, 1);
        sizes.splice(i, 1);
        charCounts.splice(i, 1);
        // splice shifted indices ABOVE i down by one — retarget before update.
        if (target > i) target -= 1;
        sizes[target] = dominant(into);
        charCounts[target] = chars(into);
        changed = true;
        break;
      }
    }
  }

  // Lines: dominant font by char weight; text joined with the x-gap rule.
  interface Line {
    y: number;
    /** left / right edges — first-line indentation (cross-region joins)
     * and the region's measure (standalone lines). */
    x: number;
    right: number;
    text: string;
    fontSize: number;
    fontFamily: string;
  }
  const lines: Line[] = [];
  for (const band of bands) {
    const sorted = [...band.items].sort((a, b) => a.x - b.x);
    let text = "";
    let prev: StructuredTextItem | null = null;
    const sizeWeights = new Map<number, number>();
    const familyWeights = new Map<string, number>();
    for (const it of sorted) {
      if (prev) {
        const gap = it.x - (prev.x + prev.width);
        const endsWithSpace = /\s$/.test(prev.str);
        const startsWithSpace = /^\s/.test(it.str);
        if (gap > PDF_THRESHOLDS.itemGapRatio * it.fontSize && !endsWithSpace && !startsWithSpace) {
          text += " ";
        }
      }
      text += it.str;
      const weight = Math.max(1, nonWsChars(it.str));
      const size = round2(it.fontSize);
      sizeWeights.set(size, (sizeWeights.get(size) ?? 0) + weight);
      familyWeights.set(it.fontFamily, (familyWeights.get(it.fontFamily) ?? 0) + weight);
      prev = it;
    }
    text = text.replace(/\s+/g, " ").trim();
    if (text.length === 0) continue;
    let fontSize = 0;
    let bestSize = -1;
    for (const [size, weight] of sizeWeights) {
      if (weight > bestSize) {
        fontSize = size;
        bestSize = weight;
      }
    }
    let fontFamily = "";
    let bestFamily = -1;
    for (const [family, weight] of familyWeights) {
      if (weight > bestFamily) {
        fontFamily = family;
        bestFamily = weight;
      }
    }
    const right = Math.max(...sorted.map((it) => it.x + it.width));
    lines.push({ y: band.y, x: sorted[0]?.x ?? 0, right, text, fontSize, fontFamily });
  }
  if (lines.length === 0) return empty;

  // Paragraph indentation, for joining paragraphs across column breaks: the
  // region's left edge is its most common line start; an indented line
  // starts half an em to four ems in from it.
  const edgeCounts = new Map<number, number>();
  for (const line of lines) {
    const edge = Math.round(line.x);
    edgeCounts.set(edge, (edgeCounts.get(edge) ?? 0) + 1);
  }
  let leftEdge = lines[0]!.x;
  let edgeBest = 0;
  for (const [edge, count] of edgeCounts) {
    if (count > edgeBest) {
      leftEdge = edge;
      edgeBest = count;
    }
  }
  // The measure: the region's usual line width, from its most common left
  // and right edges (a full-width title above a column must not set it).
  const rightCounts = new Map<number, number>();
  for (const line of lines) {
    const edge = Math.round(line.right);
    rightCounts.set(edge, (rightCounts.get(edge) ?? 0) + 1);
  }
  let rightEdge = lines[0]!.right;
  let rightBest = 0;
  for (const [edge, count] of rightCounts) {
    if (count > rightBest) {
      rightEdge = edge;
      rightBest = count;
    }
  }
  const measure = rightEdge - leftEdge;
  const isIndented = (line: Line): boolean =>
    line.x > leftEdge + 0.5 * line.fontSize && line.x < leftEdge + 4 * line.fontSize;
  const firstIndented = isIndented(lines[0]!);
  const usesIndents = lines.some(
    (line, i) =>
      i > 0 &&
      isIndented(line) &&
      !isIndented(lines[i - 1]!) &&
      lines[i - 1]!.y - line.y <= PDF_THRESHOLDS.paragraphGapRatio * lineDelta,
  );

  const drafts: DraftBlock[] = [];
  let current: { texts: string[]; y: number; fontSize: number; standalone: boolean } | null = null;
  // The next flushed paragraph opens this page — or, in a later region, the
  // head of a column, which likewise has no gap above it to measure.
  let pageTopPending = true;
  const flush = (): void => {
    if (!current) return;
    // Hyphenation join (joinLines): a trailing hyphen before a lowercase-
    // starting line dehyphenates; anything else joins with a single space.
    let text = "";
    for (const [i, line] of current.texts.entries()) {
      text = i === 0 ? line : joinLines(text, line);
    }
    text = text.trim();
    if (text.length > 0) {
      drafts.push({
        kind: "paragraph",
        text,
        pageIndex,
        topY: current.y + current.fontSize,
        fontSize: current.fontSize,
        lineDelta,
        standalone: current.standalone,
        pageTop: pageTopPending,
      });
      pageTopPending = false;
    }
    current = null;
  };

  let prevLine: Line | null = null;
  for (const line of lines) {
    // Standalone short line (11-06 calibration — Pattern 5b): a line under
    // headingMaxWords whose gap ABOVE exceeds paragraph spacing is its OWN
    // group and never merges downward. Corpus-proven on both sides: the
    // resume's same-size section titles (Δ14–16 above body Δ12) and TRACE's
    // display equations (display skips both sides) — both labeled as their
    // own blocks — while mid-paragraph short wraps ("Markov process") have
    // normal gap-above and keep merging.
    const words = line.text.trim().split(/\s+/).filter(Boolean).length;
    const standalone =
      prevLine !== null &&
      words > 0 &&
      words <= PDF_THRESHOLDS.headingMaxWords &&
      // A trailing hyphen means the line continues into the next one — it
      // is never a complete group (the hyphenation join must run).
      !line.text.trim().endsWith("-") &&
      // In a column, a line running the full measure continues into the
      // next one: a narrow column's paragraph first lines are short in
      // WORDS (ADR 0016), but a title stops well short of the column's
      // edge. (Single-region pages keep the calibrated 11-06 rule as is.)
      !(inColumn && line.right - line.x >= PDF_THRESHOLDS.standaloneMeasureRatio * measure) &&
      prevLine.y - line.y > PDF_THRESHOLDS.paragraphGapRatio * lineDelta;
    if (prevLine) {
      const delta = prevLine.y - line.y;
      if (delta > PDF_THRESHOLDS.figureGapLines * lineDelta) {
        // figure-sized gap → honest unsupported block between the groups
        flush();
        drafts.push({
          kind: "unsupported",
          originalKind: "non-text-region",
          plainDescription: NON_TEXT_REGION_DESCRIPTION,
          pageIndex,
          topY: (prevLine.y + line.y) / 2,
          fontSize: prevLine.fontSize,
          lineDelta,
        });
      } else if (standalone) {
        // Own complete group — flush what came before, emit this line alone.
        flush();
        current = { texts: [line.text], y: line.y, fontSize: line.fontSize, standalone: true };
        flush();
        prevLine = line;
        continue;
      } else if (
        delta > PDF_THRESHOLDS.paragraphGapRatio * lineDelta ||
        line.fontSize !== prevLine.fontSize ||
        line.fontFamily !== prevLine.fontFamily
      ) {
        flush();
      }
    }
    if (!current) {
      current = {
        texts: [],
        y: line.y,
        fontSize: line.fontSize,
        standalone: false,
      };
    }
    current.texts.push(line.text);
    prevLine = line;
  }
  flush();
  return { drafts, firstIndented, usesIndents };
}

// ── Heading settling (issue #183) ─────────────────────────────────────────────
interface SettleContext {
  bodyFontSize: number;
  /** Headings the outline vouched for — never demoted or joined away. */
  outlineCoerced: ReadonlySet<DraftBlock>;
  /** The bookmarks' titles, in outline order ([] when there is no outline). */
  outlineTitles: readonly string[];
  /** Records each draft joined into a neighbour (removed → kept). */
  mergedInto: Map<DraftBlock, DraftBlock>;
}

/** A paragraph of at least this many words, at body size, is running prose:
 * its page is part of the work, not a title page or contents list. */
const FRONT_MATTER_PROSE_WORDS = 30;
/** Dot leaders between a contents entry and its page number. */
const DOT_LEADER = /(?:\.\s?){4,}/;

/** Lines of one display title sit at most this × their font size apart,
 * baseline to baseline (title leading runs 1.1–1.4; a second title at the
 * same size sits further off). */
const TITLE_LINE_STEP_RATIO = 1.5;

/** Where a draft ended up after the settling pass joined it away. */
function followMerges(draft: DraftBlock, mergedInto: ReadonlyMap<DraftBlock, DraftBlock>) {
  let current = draft;
  for (let next = mergedInto.get(current); next; next = mergedInto.get(current)) current = next;
  return current;
}

/** Settle the heading rules' output with what only the neighbours show
 * (issue #183). In order:
 * 1. A display title broken over lines is one heading: the standalone-
 *    line rule cuts a title's first line off as its own group, and the
 *    size rule then makes each part a heading. A date or salutation set
 *    large is then demoted.
 * 2. A bare numeral is never a heading on its own: set just above a title
 *    it joins the title ("IV The Theory of Blocs"); otherwise it is body
 *    text, kept where it stands.
 * 3. A short body-size line that closes a letter is a signature, not a
 *    section title: it follows the closing ("Yours fraternally,"), or
 *    introduces nothing — the next block is a larger heading, or nothing.
 * 4. Front matter: when the PDF has an outline and its first bookmark's
 *    title is set as a heading, the title page and contents before it are
 *    not part of the work's structure. The title, not the bookmark's page,
 *    says where the work starts — some producers' bookmarks point a page or
 *    two off.
 * Every demoted line stays in the body as a paragraph: nothing is dropped. */
function settleHeadings(drafts: DraftBlock[], ctx: SettleContext): DraftBlock[] {
  const isDisplay = (d: DraftBlock): boolean =>
    d.fontSize >= ctx.bodyFontSize * PDF_THRESHOLDS.headingFontRatio;
  const free = (d: DraftBlock): boolean => d.kind === "heading" && !ctx.outlineCoerced.has(d);
  const isRunningProse = (d: DraftBlock): boolean => {
    const text = d.text ?? "";
    const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length;
    return (
      words >= FRONT_MATTER_PROSE_WORDS &&
      !DOT_LEADER.test(text) &&
      d.fontSize >= ctx.bodyFontSize * 0.95 &&
      !isDisplay(d)
    );
  };
  const demote = (d: DraftBlock): void => {
    d.kind = "paragraph";
    delete d.level;
  };

  // 1 — rejoin a broken display title: consecutive display-size headings
  // on one page, at one size, whose baselines sit within one title line
  // step of each other. A change of size is a new heading (a part title
  // over a chapter title, a title over its byline). The joined heading
  // keeps the first line's place; the step is measured from the last line
  // joined so far.
  let out: DraftBlock[] = [];
  let tail: { baseline: number } | null = null;
  for (const draft of drafts) {
    const prev = out[out.length - 1];
    const baseline = draft.topY - draft.fontSize;
    const step = tail === null ? 0 : tail.baseline - baseline;
    const joins =
      prev !== undefined &&
      tail !== null &&
      prev.kind === "heading" &&
      draft.kind === "heading" &&
      !ctx.outlineCoerced.has(draft) &&
      isDisplay(prev) &&
      prev.fontSize === draft.fontSize &&
      prev.pageIndex === draft.pageIndex &&
      !draft.pageTop &&
      step > 0 &&
      step <= TITLE_LINE_STEP_RATIO * draft.fontSize;
    if (joins) {
      prev.text = joinLines(prev.text ?? "", draft.text ?? "");
      ctx.mergedInto.set(draft, prev);
    } else {
      out.push(draft);
    }
    tail = { baseline };
  }

  // A date or salutation set at display size is still letter furniture —
  // judged on the rejoined title. A trailing comma is not judged here: at
  // display size it is far more often a broken title's line ("SCHOOL,")
  // than a closing, which letters set at body size.
  for (const draft of out) {
    const text = (draft.text ?? "").trim();
    if (free(draft) && (DATE_LINE.test(text) || SALUTATION.test(text))) demote(draft);
  }

  // 2 — bare numerals. The joined heading is the title's draft, so a
  // bookmark landing on the title stays on it.
  drafts = out;
  out = [];
  for (const [i, draft] of drafts.entries()) {
    const text = (draft.text ?? "").trim();
    const numeral =
      draft.kind !== "unsupported" &&
      !ctx.outlineCoerced.has(draft) &&
      (draft.kind === "heading" || draft.standalone === true || draft.pageTop === true) &&
      BARE_NUMERAL.test(text);
    if (!numeral) {
      out.push(draft);
      continue;
    }
    const next = drafts[i + 1];
    if (next && next.kind === "heading" && next.pageIndex === draft.pageIndex) {
      next.text = `${text} ${(next.text ?? "").trim()}`;
      ctx.mergedInto.set(draft, next);
      continue;
    }
    if (draft.kind === "heading") demote(draft);
    out.push(draft);
  }

  // 3 — signatures.
  for (const [i, draft] of out.entries()) {
    if (!free(draft) || isDisplay(draft)) continue;
    const prev = out[i - 1];
    const next = out[i + 1];
    const afterClosing =
      prev !== undefined &&
      prev.kind === "paragraph" &&
      prev.standalone === true &&
      (prev.text ?? "").trim().endsWith(",");
    const introducesNothing =
      next === undefined || (next.kind === "heading" && next.fontSize > draft.fontSize);
    if (afterClosing || introducesNothing) demote(draft);
  }

  // 4 — front matter: the opening run of pages without running prose (a
  // title page, a colophon, a contents list), ending at the first bookmarked
  // title. The first page of running prose ends the front matter, so a
  // preface or introduction keeps its headings. A heading in the front
  // matter that a bookmark names stays too; one the outline coerced for its
  // size alone, at a bookmark that points a page off, does not.
  const titles = new Set(ctx.outlineTitles.map(normalizeTitle));
  const firstTitle = ctx.outlineTitles[0] === undefined ? "" : normalizeTitle(ctx.outlineTitles[0]);
  if (/\p{L}/u.test(firstTitle)) {
    const start = out.findIndex(
      (d) => d.kind === "heading" && normalizeTitle(d.text ?? "") === firstTitle,
    );
    const prose = out.findIndex((d) => d.kind === "paragraph" && isRunningProse(d));
    const firstProsePage = prose === -1 ? Infinity : out[prose]!.pageIndex;
    for (const draft of out.slice(0, Math.max(start, 0))) {
      if (draft.pageIndex >= firstProsePage) break;
      if (draft.kind === "heading" && !titles.has(normalizeTitle(draft.text ?? ""))) {
        demote(draft);
      }
    }
  }
  return out;
}

// ── Title sanity (every tier of the ADR 0026 title chain) ───────────────────
/** Producer-garbage Info-title patterns (RESEARCH Example 2; A1 — corpus-
 * verified during calibration). Matches run against the TRIMMED title. */
export const PDF_TITLE_GARBAGE: readonly RegExp[] = [
  /^\s*$/,
  /^(untitled|unknown|title|document|new document|presentation|slide 1|layout)\s*$/i,
  // Issue #188 — Word's generated outline root, which wraps its bookmarks
  // (docs/specs/pdf-structure-repair.md): it names no document.
  /^word bookmarks$/i,
  /^microsoft (word|powerpoint|excel|office)\b/i,
  /^adobe (acrobat|illustrator)\b/i,
  /\.(docx?|pptx?|pdf|indd|qxd|pub|pages)$/i,
  /^[0-9a-f]{16,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
];

/** A sane Info title: trimmed length 2–200 and no garbage pattern. The
 * adapter copies the Info title into `provenancePartial.title` ONLY when
 * sane; the filename → neutral fallbacks live in the orchestrator (11-03). */
export function isSanePdfTitle(t: string): boolean {
  const trimmed = t.trim();
  if (trimmed.length < 2 || trimmed.length > 200) return false;
  return !PDF_TITLE_GARBAGE.some((pattern) => pattern.test(trimmed));
}

/** Extract the sanity-checked Info title (PascalCase "Title" key — verified
 * against unpdf's getMeta info dict). Exported for unit testing the sane /
 * insane wiring without an Info-bearing fixture. */
export function saneInfoTitle(info: Record<string, unknown>): string | undefined {
  return saneTitle(info.Title);
}

/** A sane title, trimmed and with its whitespace collapsed; undefined for
 * anything else. */
function saneTitle(t: unknown): string | undefined {
  return typeof t === "string" && isSanePdfTitle(t) ? t.trim().replace(/\s+/g, " ") : undefined;
}

// ── The document title chain (issue #188) ─────────────────────────────────────
/** Which of the adapter's tiers named the document. The orchestrator's
 * filename and "PDF document" tiers come after these. */
export type PdfTitleSource = Exclude<PdfTitleChainSource, "filename" | "neutral">;

/** A title-page title is a title, not a sentence: at most this many words.
 * Not a detection threshold (it is not part of the calibrated
 * PDF_THRESHOLDS snapshot); the title replay vouches for it. */
export const TITLE_PAGE_MAX_WORDS = 15;
/** Two lines within this fraction of each other's size are the same size. */
const TITLE_PAGE_SIZE_TIE_RATIO = 0.005;
/** Contact details (an email address or a phone number): a line of them
 * under the largest line marks a letterhead (a résumé or a letter), whose
 * largest line is the writer's name. */
const CONTACT_DETAILS = /[^\s@]+@[^\s@]+\.[a-z]{2,}|\(?\b\d{3}\)?[\s.-]\d{3}[-.\s]\d{4}\b/i;
/** An issue number ("Issue #2", "Issue No. 14"): a page that names one is a
 * periodical's cover, whose largest line is a headline, not its title. No
 * leading word boundary: extraction can glue the masthead onto the issue line
 * ("SOCIALISTREVOLUTIONIssue #2"). */
const PERIODICAL_ISSUE = /issue\s*(?:#|no\.\s*)\d+/i;

/**
 * The title printed on the title page: on the first page with text, the
 * single largest line, set at least headingFontRatio × the body size, of at
 * most TITLE_PAGE_MAX_WORDS words, and sane. A tie for the largest line names
 * nothing. Only the first page is read: a larger line later in the document
 * ("Contents") is never the title. The calibration replay showed three shapes
 * where the largest line is not the title, and the tier names nothing for
 * them: a line ending in a colon (cut off before its subtitle), a line over
 * contact details (a letterhead's name), and a page naming an issue number (a
 * periodical cover's headline).
 */
function titlePageTitle(drafts: readonly DraftBlock[], bodyFontSize: number): string | undefined {
  const lines = drafts.filter((d) => d.kind !== "unsupported" && (d.text ?? "").trim() !== "");
  const firstPage = lines[0]?.pageIndex;
  if (firstPage === undefined) return undefined;
  const onPage = lines.filter((d) => d.pageIndex === firstPage);
  const largestSize = Math.max(...onPage.map((d) => d.fontSize));
  const largest = onPage.filter((d) => d.fontSize >= largestSize * (1 - TITLE_PAGE_SIZE_TIE_RATIO));
  if (largest.length !== 1) return undefined;
  if (largestSize < bodyFontSize * PDF_THRESHOLDS.headingFontRatio) return undefined;
  const title = saneTitle(largest[0]!.text);
  if (title === undefined || title.split(" ").length > TITLE_PAGE_MAX_WORDS) return undefined;
  if (title.endsWith(":")) return undefined;
  const next = onPage[onPage.indexOf(largest[0]!) + 1];
  if (next !== undefined && CONTACT_DETAILS.test(next.text ?? "")) return undefined;
  if (onPage.some((d) => d !== largest[0] && PERIODICAL_ISSUE.test(d.text ?? ""))) return undefined;
  return title;
}

/** Info /Title → XMP dc:title → single-root outline title → title-page
 * title: the first tier with a sane title wins. */
function documentTitle(tiers: {
  info: Record<string, unknown>;
  xmpTitle: unknown;
  outline: readonly OutlineEntryLike[] | null;
  drafts: readonly DraftBlock[];
  bodyFontSize: number;
}): { title: string; source: PdfTitleSource } | undefined {
  const candidates: Array<[PdfTitleSource, () => string | undefined]> = [
    ["info", () => saneInfoTitle(tiers.info)],
    ["xmp", () => saneTitle(tiers.xmpTitle)],
    ["outline", () => saneTitle(singleRootTitle(tiers.outline))],
    ["title-page", () => titlePageTitle(tiers.drafts, tiers.bodyFontSize)],
  ];
  for (const [source, read] of candidates) {
    const title = read();
    if (title !== undefined) return { title, source };
  }
  return undefined;
}

// ── Public adapter shape (identical to MarkdownToBlocksResult — locked) ───────
/** PdfToBlocksResult — `MarkdownToBlocksResult`'s shape (markdownToBlocks.ts)
 * plus the PDF-only `readingOrderUncertainPages` (ADR 0016). The orchestrator
 * destructures every Stage-1 branch with the same code for the shared
 * fields; a drift there breaks the fourth branch. */
export interface PdfToBlocksResult {
  blocks: Block[];
  footnotes: { id: string; content: InlineRun[] }[];
  lang: string;
  provenancePartial: ProvenancePartial;
  isReaderable: boolean;
  /** ADR 0016 — 1-based numbers of the pages whose reading order was worked
   * out from the layout without confidence ([] when every page is sure).
   * PDF-only; the orchestrator discloses them in the limit note. */
  readingOrderUncertainPages: number[];
  /** Issue #121 — the outline's chapter entries that landed on a block, in
   * outline order: the block index (into `blocks`) and the outline's title.
   * [] when the PDF has no outline or no chapter entry landed. */
  outlineChapters: OutlineChapter[];
  /** Issue #208 — every outline entry that landed on a block, at every
   * depth, in outline order: the evidence a PDF added as a book is divided
   * by (Contents review). [] without an outline. Never stored on the
   * article: it rides the ingest response only. */
  outlineEntries: PdfOutlineEntry[];
  /** Issue #208 — the 1-based page each block came from (one per block),
   * so a chapter of a PDF book keeps the reading-order flags of its own
   * pages. Rides the ingest response only. */
  blockPages: number[];
  /** Issue #188 — the tier that produced `provenancePartial.title`, for the
   * ingestion evidence; undefined when no tier did (the orchestrator then
   * falls back to the filename). */
  titleSource: PdfTitleSource | undefined;
}

/**
 * pdfToBlocks — the unpdf → Block tree adapter. One proxy runs getMeta +
 * extractTextItems + getOutline under the caps/timeout above; errors map via
 * mapPdfjsError BEFORE anything else; the scanned verdict refuses BEFORE any
 * assembly; then each page's reading order is rebuilt from its geometry
 * (ADR 0016) and assembly runs region by region: y-descending lines
 * (Pitfall 1), paragraph grouping on
 * vertical gap / font regime, hyphenation joins, outline-first heading
 * coercion with the font-size fallback (D11-08), and honest unsupported
 * blocks for non-text regions (Task 2).
 */
export async function pdfToBlocks(pdfBytes: Uint8Array): Promise<PdfToBlocksResult> {
  return withPdfDocument(pdfBytes, async (pdf) => {
    let meta: Awaited<ReturnType<typeof getMeta>>;
    let text: Awaited<ReturnType<typeof extractTextItems>>;
    let outline: OutlineEntryLike[] | null;
    let outlineTargets: OutlineTarget[];
    let pageGeometries: PageGeometry[];
    try {
      meta = await getMeta(pdf);
      text = await extractTextItems(pdf);
      outline = await pdf.getOutline();
      outlineTargets = await outlineHeadingTargets(pdf);
      pageGeometries = await pageSizes(pdf);
    } catch (err) {
      const mapped = mapPdfjsError(err);
      throw mapped ?? err;
    }

    // Detection BEFORE assembly. Furniture (repeated running heads / bare
    // page numbers — 11-06 calibration Pattern 6a) is stripped FIRST so
    // classification, reading order, and assembly
    // all see the cleaned pages: furniture blocks polluted block agreement,
    // section-end gaps down to a lone folio manufactured unsupported
    // "figure" regions, and repeated head text made quote resolution
    // ambiguous at the SC#4a anchor gate.
    const strippedPages = stripPageFurniture(text.items);
    const verdict = classifyDocument(strippedPages);
    if (verdict.scanned) {
      throw new IngestionError(
        "pdf-scanned",
        "This PDF looks like scanned images rather than text; an OCR tool could convert it first.",
      );
    }

    // Char-count-weighted modal body fontSize — the heading fallback's
    // baseline (Pattern 5). Computed over the STRIPPED pages so running-head
    // fonts (typically smaller) do not skew the body estimate.
    const allReal = strippedPages.flatMap((page) => realItems(page));
    const bodyFontSize = modalFontSize(allReal, true);

    // Per-page assembly + the near-empty-page disclosure. A near-empty page
    // inside an ADMITTED document (minority — a scanned majority refused above)
    // emits ONE unsupported block instead of vanishing silently — EXCEPT a
    // page with ZERO real items after furniture stripping: that page is
    // honestly blank (its only content was a folio), not a "non-text region"
    // claiming a figure may live there.
    let drafts: DraftBlock[] = [];
    const readingOrderUncertainPages: number[] = [];
    const columnPages = new Set<number>();
    let textBearingPages = 0;
    strippedPages.forEach((pageItems, pageIndex) => {
      const real = realItems(pageItems);
      const chars = real.reduce((n, it) => n + nonWsChars(it.str), 0);
      if (
        real.length >= PDF_THRESHOLDS.scannedItemFloor &&
        chars >= PDF_THRESHOLDS.scannedCharFloor
      ) {
        textBearingPages += 1;
      }
      const isNearEmpty =
        real.length < PDF_THRESHOLDS.nearEmptyItemFloor ||
        chars < PDF_THRESHOLDS.nearEmptyCharFloor;
      if (real.length === 0) {
        // Blank page (often furniture-only after stripping) — no content
        // claim, no disclosure block. Still counted by classifyDocument's
        // near-empty majority on the stripped pages.
        return;
      }
      if (isNearEmpty) {
        drafts.push({
          kind: "unsupported",
          originalKind: "non-text-region",
          plainDescription: NON_TEXT_REGION_DESCRIPTION,
          pageIndex,
          topY: 0,
          fontSize: bodyFontSize,
          lineDelta: bodyFontSize,
        });
        return;
      }
      // ADR 0016 — rebuild the page's reading order from its geometry.
      const order = orderPage(real, pageGeometries[pageIndex]);
      if (order.uncertain) readingOrderUncertainPages.push(pageIndex + 1);
      if (order.regions.length > 1) columnPages.add(pageIndex);
      drafts.push(...assemblePage(pageIndex, real, order.regions));
    });
    drafts = joinColumnContinuations(drafts, columnPages);

    // Resolve bookmark locations first, then require semantic corroboration.
    // Geometry alone must never promote prose. Fit/top-of-page destinations
    // identify the original first text block, even after another bookmark
    // has matched it; duplicates must not redirect to neighboring prose.
    const coerced = new Set<DraftBlock>();
    // Where each entry's destination landed, one per target in outline order
    // (null when it landed on no block). A destination is position evidence:
    // the chapter (#121) or entry (#208) starts there whether or not the
    // block is corroborated as a heading below — unless the printed title
    // shows the destination is early (#187, `correctedLandings`).
    const positionalLandings: (DraftBlock | null)[] = [];
    for (const target of outlineTargets) {
      const candidates = drafts.filter(
        (d) => (d.kind === "paragraph" || d.kind === "heading") && d.pageIndex === target.pageIndex,
      );
      if (candidates.length === 0) {
        positionalLandings.push(null);
        continue;
      }
      let chosen: DraftBlock | null = null;
      if (target.destY === null) {
        chosen = candidates[0] ?? null; // Fit-style dest → top of page
      } else {
        let best: DraftBlock | null = null;
        let bestDist = Infinity;
        for (const candidate of candidates) {
          const dist = Math.abs(candidate.topY - target.destY);
          if (dist < bestDist) {
            best = candidate;
            bestDist = dist;
          }
        }
        const tolerance = PDF_THRESHOLDS.outlineYToleranceLines * (best?.lineDelta ?? bodyFontSize);
        const maxTopY = Math.max(...candidates.map((c) => c.topY));
        if (best && bestDist <= tolerance) {
          chosen = best;
        } else if (target.destY >= maxTopY) {
          chosen = candidates[0] ?? null; // dest at/above page content
        }
      }
      positionalLandings.push(chosen);
      // Resolve geometry against the original candidates, including already
      // matched blocks. Duplicate bookmarks must not drift into later prose.
      // A destination is location evidence, not evidence of heading semantics.
      const title = normalizeTitle(target.title);
      const meaningfulAgreement =
        /\p{L}/u.test(title) && title === normalizeTitle(chosen?.text ?? "");
      const presentation =
        chosen !== null && chosen.fontSize >= bodyFontSize * PDF_THRESHOLDS.headingFontRatio;
      if (chosen && !coerced.has(chosen) && (meaningfulAgreement || presentation)) {
        chosen.kind = "heading";
        chosen.level = target.level;
        coerced.add(chosen);
      }
    }

    // Headings the outline vouched for; the #183 settling pass below never
    // second-guesses them.
    const outlineCoerced = new Set(coerced);

    // Independent display-size evidence also works without bookmarks.
    // Length is not a semantic veto: a genuine long heading stays a heading.
    // (Letter furniture set large is settled after broken titles rejoin —
    // settleHeadings, #183.)
    for (const draft of drafts) {
      if (draft.kind !== "paragraph" || coerced.has(draft)) continue;
      const words = (draft.text ?? "").trim().split(/\s+/).filter(Boolean).length;
      if (draft.fontSize >= bodyFontSize * PDF_THRESHOLDS.headingFontRatio && words > 0) {
        draft.kind = "heading";
        draft.level = 2;
      }
    }

    // Bold-section fallback arm (11-06 calibration — Pattern 5b): unpdf
    // exposes only generic fontFamily ("serif"), so same-size BOLD section
    // titles are invisible to the size rule. Corpus-proven discriminator: a
    // STANDALONE short ASCII title (≤ sectionTitleMaxWords, letter-first, no
    // sentence punctuation, no math glyphs) at body size is a section
    // heading — "Summary" / "Core Strengths" / "Experience" — while 4+-word
    // standalone lines ("Orphic Hymn to Artemis"), sentence-shaped lines,
    // quoted dialogue, and display equations stay paragraphs.
    for (const draft of drafts) {
      if (
        draft.kind !== "paragraph" ||
        coerced.has(draft) ||
        !(draft.standalone || draft.pageTop)
      ) {
        continue;
      }
      const text = (draft.text ?? "").trim();
      const words = text.split(/\s+/).filter(Boolean).length;
      if (
        words > 0 &&
        words <= PDF_THRESHOLDS.sectionTitleMaxWords &&
        SECTION_TITLE_TEXT.test(text) &&
        // #183 — a letter's date, salutation or closing, or a sentence
        // fragment leading into a quotation, is a short standalone line too.
        !isLetterFurniture(text) &&
        !DANGLING_END.test(text) &&
        draft.fontSize >= bodyFontSize * 0.95 &&
        draft.fontSize < bodyFontSize * PDF_THRESHOLDS.headingFontRatio
      ) {
        draft.kind = "heading";
        draft.level = 2;
        coerced.add(draft);
      }
    }

    // Numbered-section fallback arm (11-06 calibration — Pattern 5b): a
    // standalone "N.N Title" group (dotted section number, ≤ headingMaxWords)
    // is a heading even at body size — catches subsections whose outline
    // dest failed to coerce (TRACE's "5.3 Metaphysics: …"). The DOT is
    // load-bearing: table rows ("1 Special relativity…") and footnote
    // markers ("3Philosophically…") never match; body sentences referencing
    // a section never carry the paragraph-gap-above standalone flag.
    for (const draft of drafts) {
      if (
        draft.kind !== "paragraph" ||
        coerced.has(draft) ||
        !(draft.standalone || draft.pageTop)
      ) {
        continue;
      }
      const text = (draft.text ?? "").trim();
      const words = text.split(/\s+/).filter(Boolean).length;
      if (
        words > 0 &&
        words <= PDF_THRESHOLDS.headingMaxWords &&
        NUMBERED_SECTION_TEXT.test(text)
      ) {
        draft.kind = "heading";
        draft.level = 2;
        coerced.add(draft);
      }
    }

    const mergedInto = new Map<DraftBlock, DraftBlock>();
    drafts = settleHeadings(drafts, {
      bodyFontSize,
      outlineCoerced,
      outlineTitles: outlineTargets.map((target) => target.title),
      mergedInto,
    });

    const blocks: Block[] = drafts.map((draft): Block => {
      if (draft.kind === "heading") {
        return {
          kind: "heading",
          level: draft.level ?? 2,
          content: [{ text: draft.text ?? "", marks: [] }],
        };
      }
      if (draft.kind === "unsupported") {
        return {
          kind: "unsupported",
          originalKind: draft.originalKind ?? "non-text-region",
          plainDescription: draft.plainDescription ?? NON_TEXT_REGION_DESCRIPTION,
        };
      }
      return { kind: "paragraph", content: [{ text: draft.text ?? "", marks: [] }] };
    });

    // Drafts map to blocks one to one, so a draft's index is its block's. A
    // landing on a line the settling pass joined into its neighbour follows
    // the line into the joined heading.
    const landings = correctedLandings(
      outlineTargets,
      positionalLandings.map((draft) =>
        draft === null ? null : drafts.indexOf(followMerges(draft, mergedInto)),
      ),
      drafts,
    );
    // The cap is the schema's; a real outline title is far shorter.
    const landed = outlineTargets.map((target, i) => ({
      target,
      blockIndex: landings[i] ?? null,
      title: target.title.trim().slice(0, 1000),
    }));
    const outlineChapters = landed.flatMap(({ target, blockIndex, title }) =>
      target.chapter && blockIndex !== null ? [{ blockIndex, title }] : [],
    );
    // A landing whose line no block holds any more is dropped on purpose:
    // the entry then simply offers no chapter start in Contents review.
    const outlineEntries = landed.flatMap(({ target, blockIndex, title }) =>
      isLiveLanding(blockIndex) ? [{ blockIndex, title, depth: target.depth }] : [],
    );
    const blockPages = drafts.map((draft) => draft.pageIndex + 1);
    // Without XMP, unpdf hands back a plain {} in place of pdfjs's Metadata.
    const xmp = meta.metadata as { get?: (name: string) => unknown } | null | undefined;
    const chosenTitle = documentTitle({
      info: meta.info,
      xmpTitle: typeof xmp?.get === "function" ? xmp.get("dc:title") : undefined,
      outline,
      drafts,
      bodyFontSize,
    });

    return {
      blocks,
      outlineChapters,
      outlineEntries,
      blockPages,
      footnotes: [], // PDF footnotes are body text in Phase 11 (Pattern 1)
      lang: "en", // English-only corpus per Pitfall 5 scope note
      provenancePartial: chosenTitle !== undefined ? { title: chosenTitle.title } : {},
      titleSource: chosenTitle?.source,
      // Admission algebra (11-07 gap closure): admit when blocks.length >= 3
      // AND (at least one text-bearing page OR no near-empty page at all).
      // WHY: legitimately sparse structured documents (outline/title-page
      // shapes) can carry zero pages reaching scannedItemFloor while NO page
      // is near-empty; the scanned majority gate (nearEmptyPages >
      // scannedMajorityRatio × totalPages) already refuses scanned documents
      // BEFORE assembly, so the old text-bearing conjunct double-guarded and
      // false-refused this class. Safety envelope: a zero nearEmptyPages
      // count means EVERY page carried at least nearEmptyItemFloor real
      // items AND nearEmptyCharFloor non-whitespace chars — a scanned
      // document's image-only pages are near-empty and refuse earlier via
      // pdf-scanned, while documents with a minority of near-empty pages but
      // no text-bearing page (the middle band) remain refused (pinned by the
      // 11-07 admission-guard test). scannedItemFloor and every
      // PDF_THRESHOLDS value stay frozen — the 11-06 calibration replay pins
      // them, and re-tuning requires re-running the derive harness (out of
      // scope for this gap closure).
      isReaderable: blocks.length >= 3 && (textBearingPages >= 1 || verdict.nearEmptyPages === 0),
      readingOrderUncertainPages,
    };
  });
}
