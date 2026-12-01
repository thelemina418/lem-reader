// Issue #101 (spec #100) — the reusable HEAVY LIBRARY: a deterministic,
// network-free, schema-valid personal library on the scale a real reader
// accumulates (hundreds of articles, a few of them book-length, thousands of
// highlights + notes, article notes, reading sessions, locations).
//
// Pure data, no browser: `heavyLibrary()` builds every row in Node, each one
// validated through the SAME Zod schema the app's store seams parse with, so
// a seeded row is never silently dropped at read. The Playwright side
// (tests/e2e/_heavyLibrary.ts → seedHeavyLibrary) writes these rows into
// IndexedDB. Reused by #101 (reader → library navigation), #102 (review
// panel) and #103 (page-turn lag) — see docs/agents/heavy-library-seed.md.
//
// Determinism: a seeded PRNG drives every choice, ids are derived from
// indices, and every timestamp is offset from a fixed epoch — the same
// options always produce byte-identical rows, so numbers measured against
// the seed compare like-for-like across runs and machines.
//
// Anchoring: every sentence carries a unique token (`a12p3s4`), and every
// highlight covers exactly one whole sentence — its quote selector is
// derived with the app's own deriveQuoteSelector over the app's own
// normalizeText, so highlights resolve uniquely (never "ambiguous", never
// "orphan") and #102's review panel renders real rows.

import {
  ArticleNoteSchema,
  ArticleSchema,
  HighlightRecordSchema,
  LocationRecordSchema,
  NoteRecordSchema,
  ReadingSessionRecordSchema,
} from "../../src/content/schema";
import type {
  ArticleNote,
  CanonicalArticle,
  HighlightRecord,
  LocationRecord,
  NoteRecord,
  ReadingSessionRecord,
} from "../../src/content/schema";
import { deriveQuoteSelector, mainTextLength } from "../../src/content/normalizeText";

export interface HeavyLibraryOptions {
  /** Ordinary articles (default 300). */
  articles?: number;
  /** Of those, how many are book-length (default 8; placed first). */
  longArticles?: number;
  /** Paragraphs per ordinary article (default 18). */
  paragraphsPerArticle?: number;
  /** Paragraphs per book-length article (default 700, ≈ 300 KB of text). */
  paragraphsPerLongArticle?: number;
  /** Total highlights spread across the library (default 3000). */
  highlights?: number;
  /** Fraction of highlights carrying a note (default 0.4). */
  noteRatio?: number;
  /** Article notes (default 400). */
  articleNotes?: number;
  /** Reading sessions (default 2000). */
  readingSessions?: number;
  /** Articles with a saved reading position (default 200). */
  locations?: number;
  /** PRNG seed (default 101). */
  seed?: number;
}

export interface HeavyLibrary {
  articles: CanonicalArticle[];
  highlights: HighlightRecord[];
  notes: NoteRecord[];
  articleNotes: ArticleNote[];
  readingSessions: ReadingSessionRecord[];
  locations: LocationRecord[];
  /** Article ids, longest first — `articleIds[0]` is a book-length article
   * with highlights (the natural one to open in a measurement). */
  articleIds: string[];
}

/** The documented default scale (exported so specs can report it). */
export const HEAVY_LIBRARY_DEFAULTS: Required<HeavyLibraryOptions> = {
  articles: 300,
  longArticles: 8,
  paragraphsPerArticle: 18,
  paragraphsPerLongArticle: 700,
  highlights: 3000,
  noteRatio: 0.4,
  articleNotes: 400,
  readingSessions: 2000,
  locations: 200,
  seed: 101,
};

/** mulberry32 — tiny deterministic PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = (
  "archive valley lantern ferry harbor ledger river orchard meadow quarry " +
  "beacon compass cartographer bridge granary mill tide cliff signal journey " +
  "letter winter summer evening morning window garden market chapel station " +
  "careful patient quiet steady distant narrow gentle bright hollow ancient " +
  "kept carried noted crossed gathered followed measured remembered mended read"
).split(" ");

const TAGS = ["history", "craft", "maps", "rivers", "letters", "method", "Margin", "margin"];
const EPOCH = Date.UTC(2026, 0, 1);
const iso = (offsetMs: number) => new Date(EPOCH + offsetMs).toISOString();

/** Build the heavy library. Same options → byte-identical rows. */
export function heavyLibrary(options: HeavyLibraryOptions = {}): HeavyLibrary {
  const o = { ...HEAVY_LIBRARY_DEFAULTS, ...options };
  const rand = prng(o.seed);
  function pick<T>(list: readonly T[]): T {
    return list[Math.floor(rand() * list.length)]!;
  }
  const int = (n: number) => Math.floor(rand() * n);

  // Sentence boundaries per article (normalized-text grapheme ranges) so
  // highlights can cover exactly one unique sentence. Paragraph text is
  // ASCII with single spaces, so normalized graphemes == UTF-16 units here.
  const sentenceRanges: Array<Array<{ start: number; end: number }>> = [];

  const articles: CanonicalArticle[] = [];
  for (let a = 0; a < o.articles; a++) {
    const long = a < o.longArticles;
    const paragraphCount = long ? o.paragraphsPerLongArticle : o.paragraphsPerArticle;
    const blocks: unknown[] = [];
    const ranges: Array<{ start: number; end: number }> = [];
    let cursor = 0;
    for (let p = 0; p < paragraphCount; p++) {
      if (p % 40 === 0) {
        const text = `Part ${p / 40 + 1} of heavy article ${a}`;
        blocks.push({ kind: "heading", level: 2, content: [{ text, marks: [] }] });
        cursor += text.length + 1;
      }
      const sentences: string[] = [];
      const sentenceCount = 4 + int(3);
      for (let s = 0; s < sentenceCount; s++) {
        const words = Array.from({ length: 10 + int(8) }, () => pick(WORDS));
        const sentence = `The a${a}p${p}s${s} ${words.join(" ")}.`;
        sentences.push(sentence);
      }
      const text = sentences.join(" ");
      let offset = cursor;
      for (const sentence of sentences) {
        ranges.push({ start: offset, end: offset + sentence.length });
        offset += sentence.length + 1;
      }
      blocks.push({ kind: "paragraph", content: [{ text, marks: [] }] });
      cursor += text.length + 1;
    }
    sentenceRanges.push(ranges);
    articles.push(
      ArticleSchema.parse({
        id: `heavy-${String(a).padStart(3, "0")}`,
        revision: 1,
        lang: "en",
        provenance: {
          title: long ? `Heavy book-length article ${a}` : `Heavy article ${a}`,
          author: `Author ${a % 37}`,
          sourceUrl: `https://example.org/heavy/${a}`,
          retrievedAt: iso(a * 60_000),
          originalHtmlHash: `sha256:heavy-${o.seed}-${a}`,
        },
        blocks,
        ingestionMeta: {
          source: "url",
          origin: "url",
          sourceUrl: `https://example.org/heavy/${a}`,
          originalHtmlHash: `sha256:heavy-${o.seed}-${a}`,
          fetchedAt: iso(a * 60_000),
          extractionConfidence: "high",
          extractionWarnings: [],
        },
        tags: a % 3 === 0 ? [TAGS[a % 6]!] : [],
        addedAt: iso(a * 60_000),
      }),
    );
  }

  // Highlights: weighted toward the long articles (they are where readers
  // annotate most), never two on the same sentence (no overlap refusals).
  const used = articles.map(() => new Set<number>());
  const highlights: HighlightRecord[] = [];
  for (let h = 0; h < o.highlights; h++) {
    const ai = rand() < 0.5 && o.longArticles > 0 ? int(o.longArticles) : int(o.articles);
    const ranges = sentenceRanges[ai]!;
    if (used[ai]!.size >= ranges.length) continue;
    let si = int(ranges.length);
    while (used[ai]!.has(si)) si = (si + 1) % ranges.length;
    used[ai]!.add(si);
    const position = ranges[si]!;
    const article = articles[ai]!;
    highlights.push(
      HighlightRecordSchema.parse({
        schemaVersion: 1,
        id: `heavy-h${String(h).padStart(5, "0")}`,
        articleId: article.id,
        revision: article.revision,
        position,
        quote: deriveQuoteSelector(article, position),
        createdAt: iso(3_600_000 + h * 1000),
        tags: rand() < 0.3 ? [pick(TAGS)] : [],
        color: pick(["default", "default", "yellow", "green", "blue", "pink"] as const),
      }),
    );
  }

  const notes: NoteRecord[] = [];
  for (const [i, highlight] of highlights.entries()) {
    if (rand() >= o.noteRatio) continue;
    notes.push(
      NoteRecordSchema.parse({
        schemaVersion: 1,
        id: `heavy-n${String(i).padStart(5, "0")}`,
        highlightId: highlight.id,
        text: `Note on ${highlight.id}: ${Array.from({ length: 12 + int(30) }, () => pick(WORDS)).join(" ")}.`,
        updatedAt: iso(7_200_000 + i * 1000),
      }),
    );
  }

  const articleNotes: ArticleNote[] = [];
  for (let n = 0; n < o.articleNotes; n++) {
    const article = articles[int(o.articles)]!;
    articleNotes.push(
      ArticleNoteSchema.parse({
        schemaVersion: 1,
        id: `heavy-an${String(n).padStart(4, "0")}`,
        articleId: article.id,
        text: `Reflection ${n} on ${article.id}: ${Array.from({ length: 20 + int(40) }, () => pick(WORDS)).join(" ")}.`,
        tags: rand() < 0.4 ? [pick(TAGS)] : [],
        createdAt: iso(10_800_000 + n * 1000),
        updatedAt: iso(10_800_000 + n * 1000),
      }),
    );
  }

  const totals = articles.map((a) => mainTextLength(a));
  const readingSessions: ReadingSessionRecord[] = [];
  for (let s = 0; s < o.readingSessions; s++) {
    const ai = int(Math.min(o.articles, Math.max(o.locations, 1)));
    const total = totals[ai]!;
    const start = int(Math.max(1, total - 1));
    const end = Math.min(total, start + int(4000));
    const startedAt = 14_400_000 + s * 600_000;
    readingSessions.push(
      ReadingSessionRecordSchema.parse({
        schemaVersion: 1,
        id: `heavy-s${String(s).padStart(5, "0")}`,
        articleId: articles[ai]!.id,
        startedAt: iso(startedAt),
        endedAt: iso(startedAt + 60_000 + int(1_200_000)),
        startOffset: start,
        endOffset: end,
        activeSeconds: 30 + int(1200),
      }),
    );
  }

  const locations: LocationRecord[] = [];
  for (let l = 0; l < Math.min(o.locations, o.articles); l++) {
    locations.push(
      LocationRecordSchema.parse({
        schemaVersion: 1,
        articleId: articles[l]!.id,
        revision: 1,
        graphemeOffset: Math.floor(totals[l]! * (l % 10) * 0.1),
        savedAt: iso(20_000_000_000 + l * 60_000),
      }),
    );
  }

  return {
    articles,
    highlights,
    notes,
    articleNotes,
    readingSessions,
    locations,
    articleIds: articles.map((a) => a.id),
  };
}
