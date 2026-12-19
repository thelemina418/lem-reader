// tests/unit/server/pdf-to-blocks.spec.ts
// Plan 11-02 Task 1 — the pdfToBlocks adapter suite (sibling of
// `markdown-to-blocks.spec.ts`). Task 1 asserts the proxy lifecycle's typed
// refusals, the pdfjs error mapping, the page cap, and the page-weighted
// scanned detection (columns are no longer a verdict — ADR 0016) over BOTH the committed synthetic fixtures
// (real pdf.js extraction) and hand-built item arrays (detection algebra).
//
// Task 2 (same file) adds the assembly describes: headings (outline-first +
// font-size fallback), hyphenation joins, x-gap space insertion, honest
// unsupported blocks, title sanity, and the six-field adapter contract.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { StructuredTextItem } from "unpdf";
import {
  assertPageCap,
  classifyDocument,
  isSanePdfTitle,
  mapPdfjsError,
  outlineHeadingTargets,
  PDF_THRESHOLDS,
  pdfToBlocks,
  saneInfoTitle,
} from "../../../server/pdfToBlocks";
import { IngestionError } from "../../../server/errors";
import { BlockSchema, type Block } from "../../../src/content/schema";
import {
  buildContentStream,
  serializePdf,
  type OutlineEntry,
  type TextLine,
} from "../../fixtures/pdf/generate-synthetic-pdfs";

// ── Synthetic fixture loading (tests/fixtures/pdf — committed corpus) ────────
const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "pdf");

function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES_DIR, name)));
}

/** Rejects with an IngestionError carrying exactly `reason`. */
async function refusalOf(name: string): Promise<string> {
  try {
    await pdfToBlocks(fixtureBytes(name));
  } catch (err) {
    expect(err).toBeInstanceOf(IngestionError);
    return (err as IngestionError).reason;
  }
  throw new Error(`expected ${name} to refuse; it resolved instead`);
}

// ── Hand-built item arrays (detection algebra — no I/O) ──────────────────────
/** One positional text item; width approximated at 0.5em per char like 12pt
 * Helvetica body text (fixtures measure ~6pt average glyph advance). */
function titem(str: string, x: number, y: number, fontSize = 12): StructuredTextItem {
  return {
    str,
    x,
    y,
    width: str.length * 6,
    height: fontSize,
    fontSize,
    fontFamily: "sans-serif",
    dir: "ltr",
    hasEOL: true,
  };
}

/** A columnar page: 10 rows × two x-clusters (gutter 60→180 vs 312→432). */
function columnarPage(): StructuredTextItem[] {
  const items: StructuredTextItem[] = [];
  for (let row = 0; row < 10; row++) {
    const y = 740 - row * 16;
    items.push(titem("aaaaaaaaaaaaaaaaaaaa", 60, y));
    items.push(titem("bbbbbbbbbbbbbbbbbbbb", 312, y));
  }
  return items;
}

/** A prose page: 10 full-width single-column lines. */
function prosePage(): StructuredTextItem[] {
  const items: StructuredTextItem[] = [];
  for (let row = 0; row < 10; row++) {
    items.push(titem("c".repeat(60), 60, 740 - row * 16));
  }
  return items;
}

/** A near-empty page: 2 short items (below nearEmptyItemFloor=3). */
function sparsePage(): StructuredTextItem[] {
  return [titem("hi", 60, 740), titem("ok", 60, 720)];
}

// ── Task 1 — typed refusals over the committed fixtures ──────────────────────
describe("pdfToBlocks — typed refusals (synthetic fixtures, real pdf.js)", () => {
  it("synthetic-corrupt.pdf refuses with pdf-unreadable", async () => {
    await expect(refusalOf("synthetic-corrupt.pdf")).resolves.toBe("pdf-unreadable");
  });

  it("synthetic-scanned.pdf refuses with pdf-scanned (zero-text majority)", async () => {
    await expect(refusalOf("synthetic-scanned.pdf")).resolves.toBe("pdf-scanned");
  });

  it("synthetic-two-column.pdf is admitted, each column read down before the next (ADR 0016)", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-two-column.pdf"));
    expect(result.blocks.map((b) => textOf(b).slice(0, 20))).toEqual([
      "Columns divide a pri",
      "Magazines and journa",
      "Screens inherited th",
      "A repagination engin",
      "The detector compare",
      "Detection happens be",
      "Refusal is honest fa",
      "The reader keeps a p",
    ]);
    expect(result.readingOrderUncertainPages).toEqual([]);
  });

  it("synthetic-single-column.pdf resolves (admitted, not refused)", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    expect(result).toBeDefined();
    expect(Array.isArray(result.blocks)).toBe(true);
  });

  it("synthetic-outline.pdf resolves (admitted, not refused)", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-outline.pdf"));
    expect(result).toBeDefined();
    expect(Array.isArray(result.blocks)).toBe(true);
    // 11-07 gap closure — the adapter-level ADMISSION assertion the coverage
    // gap never proved: the orchestrator's !isReaderable gate
    // (server/ingest.ts L329) reads exactly this field, and the fixture's
    // sparse pages (6/4 real items, both under scannedItemFloor) carry ZERO
    // text-bearing pages while NO page is near-empty — legitimately sparse
    // structured documents (outline/title-page shapes) must admit.
    expect(result.isReaderable).toBe(true);
    expect(result.blocks.length).toBeGreaterThanOrEqual(3);
    // The outline-coerced section headings are present as level-2 blocks
    // (heading coercion itself is pinned in the outline-destinations
    // describe below; re-observed here so admission + structure assert
    // together — the UAT Test 2 expectation at adapter level).
    const headings = result.blocks
      .filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading")
      .map((b) => ({ text: textOf(b), level: b.level }));
    expect(headings).toContainEqual({ text: "Outlined Document", level: 2 });
    expect(headings).toContainEqual({ text: "Second Section", level: 2 });
  });
});

// ── Task 1 — pdfjs error mapping (name-string match — Pattern 7) ─────────────
describe("mapPdfjsError — PasswordException / InvalidPDFException name match", () => {
  it("maps a PasswordException-named error to IngestionError pdf-encrypted", () => {
    const err = Object.assign(new Error("No password given"), { name: "PasswordException" });
    const mapped = mapPdfjsError(err);
    expect(mapped).toBeInstanceOf(IngestionError);
    expect((mapped as IngestionError).reason).toBe("pdf-encrypted");
  });

  it("maps an InvalidPDFException-named error to IngestionError pdf-unreadable", () => {
    const err = Object.assign(new Error("Invalid PDF structure."), { name: "InvalidPDFException" });
    const mapped = mapPdfjsError(err);
    expect(mapped).toBeInstanceOf(IngestionError);
    expect((mapped as IngestionError).reason).toBe("pdf-unreadable");
  });

  it("returns null for unknown error names (caller rethrows; orchestrator maps to server-error)", () => {
    expect(mapPdfjsError(new Error("boom"))).toBeNull();
    expect(
      mapPdfjsError(Object.assign(new Error("x"), { name: "SomethingElseException" })),
    ).toBeNull();
    expect(mapPdfjsError("not an error")).toBeNull();
    expect(mapPdfjsError(null)).toBeNull();
  });
});

// ── Task 1 — page cap (Pitfall 9: checked BEFORE any extract call) ───────────
describe("assertPageCap — pdf-too-large boundary", () => {
  it("throws IngestionError pdf-too-large at 501 pages", () => {
    expect(() => assertPageCap(501)).toThrowError(IngestionError);
    try {
      assertPageCap(501);
    } catch (err) {
      expect((err as IngestionError).reason).toBe("pdf-too-large");
    }
  });

  it("does not throw at exactly 500 pages (PDF_MAX_PAGES)", () => {
    expect(() => assertPageCap(500)).not.toThrow();
  });
});

// ── Task 1 — page-weighted detection algebra (D11-03 majorities) ─────────────
describe("classifyDocument — page-weighted verdicts over hand-built items", () => {
  it("columnar text-bearing pages are ordinary text-bearing pages (ADR 0016 — no column verdict)", () => {
    const verdict = classifyDocument([columnarPage(), columnarPage(), prosePage()]);
    expect(verdict).toEqual({
      totalPages: 3,
      textBearingPages: 3,
      nearEmptyPages: 0,
      scanned: false,
    });
  });

  it("2-of-3 near-empty pages → scanned true (majority of ALL pages)", () => {
    const verdict = classifyDocument([sparsePage(), sparsePage(), prosePage()]);
    expect(verdict.nearEmptyPages).toBe(2);
    expect(verdict.totalPages).toBe(3);
    expect(verdict.scanned).toBe(true);
  });

  it("1-of-3 near-empty pages → scanned false (a decorative cover admits)", () => {
    const verdict = classifyDocument([sparsePage(), prosePage(), prosePage()]);
    expect(verdict.nearEmptyPages).toBe(1);
    expect(verdict.scanned).toBe(false);
  });

  it("a page with zero text items is not text-bearing", () => {
    const verdict = classifyDocument([[]]);
    expect(verdict.totalPages).toBe(1);
    expect(verdict.textBearingPages).toBe(0);
    expect(verdict.scanned).toBe(true); // 1-of-1 near-empty is a scanned majority
  });
});

// ── Task 1 — the exported calibration surface (11-06 harness imports this) ───
describe("PDF_THRESHOLDS — exported calibration surface", () => {
  it("carries the D11-02 starting values the calibration harness records", () => {
    // Detection (Pattern 4) — the numbers the 11-06 evidence file snapshots.
    // (The Pattern 3 column vote left with ADR 0016; reading-order numbers
    // live in PDF_READING_ORDER_THRESHOLDS.)
    expect(PDF_THRESHOLDS.scannedItemFloor).toBe(8);
    expect(PDF_THRESHOLDS.scannedCharFloor).toBe(40);
    expect(PDF_THRESHOLDS.nearEmptyItemFloor).toBe(3);
    expect(PDF_THRESHOLDS.nearEmptyCharFloor).toBe(15);
    expect(PDF_THRESHOLDS.scannedMajorityRatio).toBe(0.5);
  });
});

// ── Task 2 helpers ────────────────────────────────────────────────────────────
/** Concatenated inline-run text of a heading/paragraph block (""). */
function textOf(block: Block): string {
  if (block.kind === "heading" || block.kind === "paragraph") {
    return block.content.map((run) => run.text).join("");
  }
  return "";
}

/** A tiny one-page probe PDF from the SAME serializer that built the
 * committed corpus (no forked PDF writer). */
function tinyPdf(lines: TextLine[]): Uint8Array {
  return new Uint8Array(serializePdf({ pages: [buildContentStream(lines)] }));
}

// ── Task 2 — adapter contract (six-field result, locked invariant) ───────────
describe("pdfToBlocks — six-field adapter contract (single-column fixture)", () => {
  it("resolves with the MarkdownToBlocksResult-shaped fields plus the PDF evidence fields", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    expect(Object.keys(result).sort()).toEqual([
      "blockPages",
      "blocks",
      "footnotes",
      "isReaderable",
      "lang",
      "outlineChapters",
      "outlineEntries",
      "provenancePartial",
      "readingOrderUncertainPages",
      "titleSource",
    ]);
    expect(result.readingOrderUncertainPages).toEqual([]);
    expect(result.outlineChapters).toEqual([]); // no outline
    // Issue #208 — the book evidence: no outline, one page per block.
    expect(result.outlineEntries).toEqual([]);
    expect(result.blockPages).toHaveLength(result.blocks.length);
  });

  it("footnotes is empty, lang is 'en', isReaderable is true, blocks ≥ 3", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    expect(result.footnotes).toEqual([]);
    expect(result.lang).toBe("en");
    expect(result.isReaderable).toBe(true);
    expect(result.blocks.length).toBeGreaterThanOrEqual(3);
  });

  it("every block parses against the Block schema (ArticleSchema's own union)", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    for (const block of blocks) {
      expect(() => BlockSchema.parse(block)).not.toThrow();
    }
  });

  it("provenancePartial.title is the title page's title (fixtures carry no Info titles — issue #188)", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    expect(result.provenancePartial.title).toBe("A Study of Calm Reading");
    expect(result.titleSource).toBe("title-page");
  });

  it("names nothing when the first page has no qualifying line (two-column fixture)", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-two-column.pdf"));
    expect(result.provenancePartial.title).toBeUndefined();
    expect(result.titleSource).toBeUndefined();
  });
});

// ── Task 2 — headings via font-size fallback (D11-08) ─────────────────────────
describe("pdfToBlocks — font-size heading fallback", () => {
  it("18pt short groups become heading blocks; 12pt groups stay paragraphs", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    const headingTexts = blocks
      .filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading")
      .map((b) => textOf(b));
    expect(headingTexts).toContain("A Study of Calm Reading");
    expect(headingTexts).toContain("Method");

    const paragraphs = blocks.filter((b) => b.kind === "paragraph");
    expect(paragraphs.length).toBeGreaterThan(0);
    for (const p of paragraphs) {
      if (p.kind === "paragraph") {
        // body text is 12pt — never a heading under the 1.15 ratio
        expect(p.content.map((r) => r.text).join("")).not.toBe("A Study of Calm Reading");
      }
    }
  });

  it("fallback headings are level 2 (bodies start at h2 — one-h1 rule)", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    const headings = blocks.filter(
      (b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading",
    );
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) {
      expect(h.level).toBeGreaterThanOrEqual(2);
      expect(h.level).toBeLessThanOrEqual(6);
    }
  });
});

// ── Task 2 — paragraph assembly + hyphenation joins (Pattern 6) ───────────────
describe("pdfToBlocks — paragraph assembly and hyphenation", () => {
  it("lines of one paragraph join with a space", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    const texts = blocks.map(textOf).join("\n");
    // "…keeps its / measure, and its…" spans a wrapped line break.
    expect(texts).toContain("its measure,");
  });

  it("a line ending in a hyphen before a lowercase line dehyphenates (no hyphen, no space)", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    const texts = blocks.map(textOf).join("\n");
    expect(texts).toContain("conclusion rather than interruption.");
    expect(texts).not.toContain("conclu-");
  });

  it("the page-3 large vertical gap yields one unsupported block mentioning no extractable text", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-single-column.pdf"));
    const gaps = blocks.filter(
      (b): b is Extract<Block, { kind: "unsupported" }> => b.kind === "unsupported",
    );
    expect(gaps.length).toBe(1);
    expect(gaps[0]?.plainDescription).toMatch(/no extractable text/i);
    expect(gaps[0]?.originalKind).toBe("non-text-region");
    // the gap block sits BETWEEN the two paragraph groups of page 3
    const idx = blocks.findIndex((b) => b.kind === "unsupported");
    const before = blocks.slice(0, idx).map(textOf).join(" ");
    const after = blocks
      .slice(idx + 1)
      .map(textOf)
      .join(" ");
    expect(before).toContain("figure stand-in");
    expect(after).toContain("resumes below the figure stand-in");
  });
});

// ── Task 2 — x-gap space insertion (tiny probe PDFs, real pdf.js widths) ──────
describe("pdfToBlocks — intra-line x-gap space rule (itemGapRatio × fontSize)", () => {
  it("a wide x-gap inserts a space; a tight x-gap does not", async () => {
    // Real pdf.js metrics (measured): 12pt "Hello" is 27.336pt wide, ending
    // at x≈87.34. pdfjs pre-joins close runs into single items (its own
    // space synthesis — RESEARCH A4) and emits separate items plus a
    // whitespace-only synthetic for wide gaps (filtered by the adapter; the
    // x-gap rule owns that join):
    // y=700 pair: "wonderful" at x=100 → 3 items, gap 12.66 > 0.2×12 ⇒ the
    //             adapter's x-gap rule inserts the space.
    // y=650 pair: "world" at x=88 → pdfjs merges gap-free ⇒ "Helloworld".
    const bytes = tinyPdf([
      { x: 60, y: 700, font: "F1", size: 12, text: "Hello" },
      { x: 100, y: 700, font: "F1", size: 12, text: "wonderful" },
      { x: 60, y: 650, font: "F1", size: 12, text: "Hello" },
      { x: 88, y: 650, font: "F1", size: 12, text: "world" },
    ]);
    const result = await pdfToBlocks(bytes);
    const texts = result.blocks.map(textOf);
    const joined = texts.join("\n");
    expect(joined).toContain("Hello wonderful");
    expect(joined).toContain("Helloworld");
  });

  it("isReaderable is false when fewer than 3 blocks (single-paragraph probe)", async () => {
    const bytes = tinyPdf([
      { x: 60, y: 700, font: "F1", size: 12, text: "Hello" },
      { x: 100, y: 700, font: "F1", size: 12, text: "wonderful" },
      { x: 60, y: 650, font: "F1", size: 12, text: "Hello" },
      { x: 88, y: 650, font: "F1", size: 12, text: "world" },
    ]);
    const result = await pdfToBlocks(bytes);
    expect(result.blocks.length).toBeLessThan(3);
    expect(result.isReaderable).toBe(false);
  });

  it("middle band refuses: ≥3 blocks, zero text-bearing pages, a near-empty page ⇒ isReaderable false (11-07 admission guard)", async () => {
    // The boundary test for the isReaderable relaxation: a MULTI-page probe
    // (tinyPdf builds single-page only — call serializePdf directly with an
    // array of buildContentStream pages; do not fork the serializer). Two
    // pages carry 4 widely-spaced short real-text lines each — above the
    // near-empty floors (≥3 items, ≥15 non-ws chars per page) but below
    // scannedItemFloor=8 (4 items), so they are NEITHER near-empty NOR
    // text-bearing. A third page carries a single 1-2 word line (1 real
    // item < nearEmptyItemFloor=3 ⇒ near-empty; 1-of-3 near-empty is NOT a
    // scanned majority, so the adapter RESOLVES rather than throwing
    // pdf-scanned). Blocks comfortably assemble, yet admission must refuse:
    // nearEmptyPages ≥ 1 AND textBearingPages = 0. Proves the relaxed
    // conjunct can never collapse into a blocks-count-only check.
    const sparseLinesPage = (label: string): string =>
      buildContentStream([
        { x: 60, y: 740, font: "F1", size: 12, text: `${label} opening line of text` },
        { x: 60, y: 724, font: "F1", size: 12, text: `${label} second line of text` },
        { x: 60, y: 708, font: "F1", size: 12, text: `${label} third line of text` },
        // 64pt drop over the 16pt modal line delta → beyond paragraph
        // spacing (1.35×16) so this short line is its own block; still far
        // under the 5×lineDelta figure-gap window; full-width x=60 lines
        // keep the page a single region.
        { x: 60, y: 644, font: "F1", size: 12, text: `${label} fourth line of text` },
      ]);
    const bytes = new Uint8Array(
      serializePdf({
        pages: [
          sparseLinesPage("Alpha page"),
          sparseLinesPage("Beta page"),
          buildContentStream([{ x: 60, y: 740, font: "F1", size: 12, text: "Closing note" }]),
        ],
      }),
    );
    const result = await pdfToBlocks(bytes);
    // Assembles ≥3 blocks: two paragraph blocks per sparse page (the 3-line
    // group + the gap-separated line) plus the near-empty page's ONE
    // unsupported disclosure block.
    expect(result.blocks.length).toBeGreaterThanOrEqual(3);
    // …but the middle band keeps refusing admission.
    expect(result.isReaderable).toBe(false);
  });
});

describe("pdfToBlocks — unreliable bookmark evidence", () => {
  it("retains an independently display-sized long heading even without bookmarks", async () => {
    const title =
      "A genuine heading with many words which must retain its meaning even without bookmarks";
    const bytes = new Uint8Array(
      serializePdf({
        pages: [
          buildContentStream([
            ...title.match(/.{1,48}(?:\s|$)/g)!.map((line, index): TextLine => ({
              x: 60,
              y: 740 - index * 18,
              font: "F2",
              size: 18,
              text: line.trim(),
            })),
            {
              x: 60,
              y: 650,
              font: "F1",
              size: 12,
              text: "Ordinary prose below the independent display title remains plain.",
            },
            {
              x: 60,
              y: 634,
              font: "F1",
              size: 12,
              text: "Another line of ordinary prose establishes the body presentation.",
            },
            {
              x: 60,
              y: 618,
              font: "F1",
              size: 12,
              text: "The final line contributes enough text to identify the body font.",
            },
          ]),
        ],
      }),
    );
    const { blocks } = await pdfToBlocks(bytes);
    expect(blocks.filter((block) => block.kind === "heading").map(textOf)).toEqual([title]);
  });
  it("recognizes a meaningful matching bookmark at body size without using length as a veto", async () => {
    const title = "A meaningful title with more than ten words and no display font";
    const bytes = new Uint8Array(
      serializePdf({
        pages: [
          buildContentStream([
            { x: 60, y: 740, font: "F1", size: 12, text: title },
            {
              x: 60,
              y: 690,
              font: "F1",
              size: 12,
              text: "Body prose starts here and continues below the meaningful title.",
            },
            {
              x: 60,
              y: 674,
              font: "F1",
              size: 12,
              text: "Another ordinary line makes the source text useful to the reader.",
            },
            {
              x: 60,
              y: 658,
              font: "F1",
              size: 12,
              text: "The final body line completes this small synthetic document.",
            },
          ]),
        ],
        outlines: [{ title, pageIndex: 0 }],
      }),
    );
    const { blocks } = await pdfToBlocks(bytes);
    expect(blocks.filter((block) => block.kind === "heading").map(textOf)).toEqual([title]);
  });
  it("retains numbered and long display headings without redirecting duplicate bookmarks", async () => {
    const titles = [
      "1",
      "A genuine long heading with many words that must retain its author supplied meaning",
    ];
    for (const title of titles) {
      const bytes = new Uint8Array(
        serializePdf({
          pages: [
            buildContentStream([
              ...title.match(/.{1,48}(?:\s|$)/g)!.map((line, index): TextLine => ({
                x: 60,
                y: 740 - index * 18,
                font: "F2",
                size: 18,
                text: line.trim(),
              })),
              {
                x: 60,
                y: 650,
                font: "F1",
                size: 12,
                text: "This is ordinary body prose beneath a genuine heading.",
              },
              {
                x: 60,
                y: 634,
                font: "F1",
                size: 12,
                text: "It continues on the next line without a new paragraph.",
              },
              {
                x: 60,
                y: 618,
                font: "F1",
                size: 12,
                text: "The final line supplies more ordinary body text for this page.",
              },
            ]),
          ],
          outlines: [
            { title, pageIndex: 0 },
            { title, pageIndex: 0 },
          ],
        }),
      );
      const { blocks } = await pdfToBlocks(bytes);
      expect(blocks.filter((block) => block.kind === "heading").map(textOf)).toEqual([title]);
      expect(
        blocks
          .filter((block) => block.kind === "paragraph")
          .map(textOf)
          .join(" "),
      ).toBe(
        "This is ordinary body prose beneath a genuine heading. It continues on the next line without a new paragraph. The final line supplies more ordinary body text for this page.",
      );
    }
  });
  it("preserves prose at numeric and unmatched bookmark destinations without redirecting duplicates", async () => {
    const first = "The following work is ordinary body prose, not a chapter title.";
    const second = "Nevertheless it was a year before this ordinary paragraph was finished.";
    const bytes = new Uint8Array(
      serializePdf({
        pages: [
          buildContentStream([
            { x: 60, y: 740, font: "F1", size: 12, text: first },
            { x: 60, y: 700, font: "F1", size: 12, text: second },
            {
              x: 60,
              y: 660,
              font: "F1",
              size: 12,
              text: "A final body paragraph remains unchanged.",
            },
          ]),
        ],
        outlines: [
          { title: "123", pageIndex: 0 },
          { title: "456", pageIndex: 0 },
          { title: "Missing chapter", pageIndex: 0 },
        ],
      }),
    );
    const { blocks } = await pdfToBlocks(bytes);
    expect(blocks.map((block) => [block.kind, textOf(block)])).toEqual([
      ["paragraph", `${first} ${second} A final body paragraph remains unchanged.`],
    ]);
  });
});

// ── Task 2 — outline-first heading coercion (D11-08, Pitfall 10) ──────────────
describe("pdfToBlocks — outline destinations coerce target blocks (outline fixture)", () => {
  it("top-level bookmarks coerce their page-top targets to heading level 2", async () => {
    const { blocks } = await pdfToBlocks(fixtureBytes("synthetic-outline.pdf"));
    const headings = blocks
      .filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading")
      .map((b) => ({ text: textOf(b), level: b.level }));
    const opening = headings.find((h) => h.text === "Outlined Document");
    const second = headings.find((h) => h.text === "Second Section");
    // clamp(depth + 2, 2, 6) with depth 0 → level 2 (bodies start at h2).
    expect(opening?.level).toBe(2);
    expect(second?.level).toBe(2);
  });

  it("reports where each top-level bookmark landed as an outline chapter (issue #121)", async () => {
    const { blocks, outlineChapters } = await pdfToBlocks(fixtureBytes("synthetic-outline.pdf"));
    expect(outlineChapters.map((c) => [c.title, textOf(blocks[c.blockIndex]!)])).toEqual([
      ["Opening Notes", "Outlined Document"],
      ["Second Section", "Second Section"],
    ]);
  });

  it("the outline fixture stays a multi-block readable document", async () => {
    const result = await pdfToBlocks(fixtureBytes("synthetic-outline.pdf"));
    expect(result.blocks.length).toBeGreaterThanOrEqual(3);
    expect(() => BlockSchema.parse(result.blocks[0])).not.toThrow();
  });
});

describe("outlineHeadingTargets — two-shaped dest resolution (stub pdf)", () => {
  it("resolves string-named AND explicit-array dests; skips url-bearing and null dests; nests clamp depth", async () => {
    const stubPdf = {
      getOutline: async () => [
        { title: "Named Dest", dest: "dest-a", url: null, items: [] },
        {
          title: "Array Dest",
          dest: [{ num: 9, gen: 0 }, { name: "XYZ" }, 0, 500, 0],
          url: null,
          items: [],
        },
        { title: "Null Dest", dest: null, url: null, items: [] },
        { title: "Url Entry", dest: "dest-b", url: "https://example.com", items: [] },
        {
          title: "Parent",
          dest: [{ num: 11, gen: 0 }, { name: "XYZ" }, 0, 400, 0],
          url: null,
          items: [
            {
              title: "Nested Child",
              dest: [{ num: 11, gen: 0 }, { name: "XYZ" }, 0, 380, 0],
              url: null,
              items: [],
            },
          ],
        },
      ],
      getDestination: async (id: string) =>
        id === "dest-a" ? [{ num: 3, gen: 0 }, { name: "XYZ" }, 0, 700, 0] : null,
      getPageIndex: async (ref: unknown) => ((ref as { num: number }).num === 3 ? 0 : 1),
    };
    const targets = await outlineHeadingTargets(stubPdf);
    // Null-dest and url-bearing entries are skipped; a parent with a valid
    // dest IS a target itself (sections nest — parent + child both coerce).
    expect(targets).toHaveLength(4);
    const named = targets.find((t) => t.title === "Named Dest");
    expect(named?.pageIndex).toBe(0);
    expect(named?.destY).toBe(700);
    expect(named?.level).toBe(2);
    const array = targets.find((t) => t.title === "Array Dest");
    expect(array?.pageIndex).toBe(1);
    expect(array?.destY).toBe(500);
    expect(array?.level).toBe(2);
    const parent = targets.find((t) => t.title === "Parent");
    expect(parent?.level).toBe(2);
    const nested = targets.find((t) => t.title === "Nested Child");
    expect(nested?.level).toBe(3); // depth 1 → clamp(1 + 2, 2, 6)
  });
});

// ── Task 2 — title sanity (D11-07 helper half) ────────────────────────────────
describe("isSanePdfTitle — producer-garbage table", () => {
  it("rejects empty, whitespace, and placeholder titles", () => {
    expect(isSanePdfTitle("")).toBe(false);
    expect(isSanePdfTitle("   ")).toBe(false);
    expect(isSanePdfTitle("untitled")).toBe(false);
    expect(isSanePdfTitle("Untitled")).toBe(false);
  });

  it("rejects producer-filename garbage", () => {
    expect(isSanePdfTitle("Microsoft Word - report.docx")).toBe(false);
    expect(isSanePdfTitle("slides.pptx")).toBe(false);
    expect(isSanePdfTitle("export.pdf")).toBe(false);
  });

  it("rejects hex/UUID blobs and over-200-char titles", () => {
    expect(isSanePdfTitle("0123456789abcdef0123456789abcdef01234567")).toBe(false);
    expect(isSanePdfTitle("123e4567-e89b-12d3-a456-426614174000")).toBe(false);
    expect(isSanePdfTitle("A".repeat(201))).toBe(false);
    // Issue #188 — Word's generated outline root names no document.
    expect(isSanePdfTitle("Word Bookmarks")).toBe(false);
  });

  it("accepts real titles", () => {
    expect(isSanePdfTitle("Annual Report 2025")).toBe(true);
    expect(isSanePdfTitle("A Study of Calm Reading")).toBe(true);
  });
});

describe("saneInfoTitle — Info-dict wiring", () => {
  it("returns the Info title when sane, undefined otherwise", () => {
    expect(saneInfoTitle({ Title: "Annual Report 2025" })).toBe("Annual Report 2025");
    expect(saneInfoTitle({ Title: "untitled" })).toBeUndefined();
    expect(saneInfoTitle({ Title: "Microsoft Word - x.docx" })).toBeUndefined();
    expect(saneInfoTitle({})).toBeUndefined();
    expect(saneInfoTitle({ Title: 42 })).toBeUndefined();
  });
});

// ── Issue #187 — early bookmarks are corrected forward to the printed heading ─
describe("pdfToBlocks — outline landings corrected to the printed heading (issue #187)", () => {
  const body = (y: number, text: string): TextLine => ({ x: 60, y, font: "F1", size: 12, text });
  const display = (y: number, text: string): TextLine => ({ x: 60, y, font: "F2", size: 18, text });
  /** A chapter page in the LaTeX `\chapter*` shape: a display title at the
   * top (or none), an opening paragraph, then a second paragraph lower down. */
  const chapterPage = (title: string | null, words: string): string =>
    buildContentStream([
      ...(title === null ? [] : [display(740, title)]),
      body(700, `${words} opens the chapter with ordinary prose for the reader.`),
      body(684, `${words} continues on the next line of the same paragraph.`),
      body(668, `${words} ends the opening paragraph with one more line.`),
      body(560, `${words} starts a second paragraph further down the page.`),
      body(544, `${words} finishes that second paragraph on this line.`),
    ]);
  const chaptersOf = async (pages: string[], outlines: OutlineEntry[]) => {
    const { blocks, outlineChapters } = await pdfToBlocks(
      new Uint8Array(serializePdf({ pages, outlines })),
    );
    return outlineChapters.map((c) => [c.title, textOf(blocks[c.blockIndex]!)]);
  };
  const FIRST_LETTER_SECOND_PARAGRAPH =
    "The first letter starts a second paragraph further down the page. The first letter finishes that second paragraph on this line.";

  it("lands each chapter on its printed heading when its bookmark points at the previous anchor", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage("The War in the East", "The war essay"),
      chapterPage("A Reply to Critics", "The reply"),
    ];
    // Each bookmark targets the previous chapter's last paragraph.
    const chapters = await chaptersOf(pages, [
      { title: "The First Letter", pageIndex: 0 },
      { title: "The War in the East", pageIndex: 0, top: 560 },
      { title: "A Reply to Critics", pageIndex: 1, top: 560 },
    ]);
    expect(chapters).toEqual([
      ["The First Letter", "The First Letter"],
      ["The War in the East", "The War in the East"],
      ["A Reply to Critics", "A Reply to Critics"],
    ]);
  });

  it("recovers an entry whose destination lands on no block, from the next page's printed heading", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage("From a Scratch", "The scratch essay"),
    ];
    // The destination sits in the gap between the two paragraphs, too far
    // from either line to land on one.
    const chapters = await chaptersOf(pages, [
      { title: "The First Letter", pageIndex: 0 },
      { title: "From a Scratch", pageIndex: 0, top: 614 },
    ]);
    expect(chapters).toEqual([
      ["The First Letter", "The First Letter"],
      ["From a Scratch", "From a Scratch"],
    ]);
  });

  it("corrects a landing that is whole pages early, across a blank page", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage(null, "The first letter carries on"),
      "", // \cleardoublepage — a blank verso before the next chapter
      chapterPage("A Reply to Critics", "The reply"),
    ];
    const chapters = await chaptersOf(pages, [
      { title: "The First Letter", pageIndex: 0 },
      { title: "A Reply to Critics", pageIndex: 0, top: 560 },
    ]);
    expect(chapters[1]).toEqual(["A Reply to Critics", "A Reply to Critics"]);
  });

  it("keeps the positional landing when no later block reads as the entry's title", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage("Replies, Collected", "The reply"),
    ];
    const chapters = await chaptersOf(pages, [
      { title: "The First Letter", pageIndex: 0 },
      { title: "A Reply to Critics", pageIndex: 0, top: 560 },
    ]);
    expect(chapters[1]).toEqual(["A Reply to Critics", FIRST_LETTER_SECOND_PARAGRAPH]);
  });

  it("never corrects a landing past where the next entry landed", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage("A Reply to Critics", "The reply"),
    ];
    // The second entry lands on the printed title the first entry names; the
    // first entry stays where its own destination put it.
    const chapters = await chaptersOf(pages, [
      { title: "A Reply to Critics", pageIndex: 0 },
      { title: "The Reply Itself", pageIndex: 1 },
    ]);
    expect(chapters).toEqual([
      ["A Reply to Critics", "The First Letter"],
      ["The Reply Itself", "A Reply to Critics"],
    ]);
  });

  it("never corrects an entry past a nested entry's landing, so entries keep outline order", async () => {
    const pages = [
      chapterPage("The First Letter", "The first letter"),
      chapterPage("A Reply to Critics", "The reply"),
    ];
    const { blocks, outlineEntries } = await pdfToBlocks(
      new Uint8Array(
        serializePdf({
          pages,
          outlines: [
            { title: "The First Letter", pageIndex: 0, top: 760 },
            {
              title: "A Reply to Critics",
              pageIndex: 0,
              top: 700,
              // The section's destination lands between the parent's landing
              // and the heading the parent names.
              children: [{ title: "The Second Paragraph", pageIndex: 0, top: 560 }],
            },
          ],
        }),
      ),
    );
    expect(
      outlineEntries.map((e) => [e.title, textOf(blocks[e.blockIndex]!).slice(0, 26)]),
    ).toEqual([
      ["The First Letter", "The First Letter"],
      ["A Reply to Critics", "The first letter opens the"],
      ["The Second Paragraph", "The first letter starts a "],
    ]);
  });
});

// ── Issue #188 — the document title chain ─────────────────────────────────────
// Info /Title → XMP dc:title → single-root outline title → title-page title,
// each passing isSanePdfTitle. The filename and "PDF document" tiers live in
// the orchestrator (ingest-pdf.spec.ts).
describe("pdfToBlocks — the document title chain (issue #188)", () => {
  const body = (y: number, text: string): TextLine => ({ x: 60, y, font: "F1", size: 12, text });
  const sized = (y: number, size: number, text: string): TextLine => ({
    x: 60,
    y,
    font: "F2",
    size,
    text,
  });
  const prose = (top: number, lead: string): TextLine[] => [
    body(top, `${lead} opens with an ordinary sentence of steady prose for the reader.`),
    body(top - 16, `${lead} continues the same paragraph on its second printed line.`),
    body(top - 32, `${lead} closes the paragraph with a third line of plain words.`),
  ];
  /** A page with an optional display line over three lines of body prose. */
  const page = (display: TextLine[] = [], lead = "The page"): string =>
    buildContentStream([...display, ...prose(680, lead)]);
  const titleOf = async (spec: Parameters<typeof serializePdf>[0]) => {
    const result = await pdfToBlocks(new Uint8Array(serializePdf(spec)));
    return { title: result.provenancePartial.title, source: result.titleSource };
  };
  const titlePage = page([sized(740, 18, "A Study of Calm Reading")]);

  it("a sane Info title wins over every later tier", async () => {
    expect(
      await titleOf({
        pages: [titlePage],
        infoTitle: "Annual Report 2025",
        xmpTitle: "The XMP Title",
        outlines: [
          { title: "Whole Book", pageIndex: 0, children: [{ title: "One", pageIndex: 0 }] },
        ],
      }),
    ).toEqual({ title: "Annual Report 2025", source: "info" });
  });

  it("an empty or insane Info title falls through to the XMP title", async () => {
    expect(await titleOf({ pages: [titlePage], infoTitle: "", xmpTitle: "The XMP Title" })).toEqual(
      { title: "The XMP Title", source: "xmp" },
    );
    expect(
      await titleOf({ pages: [titlePage], infoTitle: "untitled", xmpTitle: "The XMP Title" }),
    ).toEqual({ title: "The XMP Title", source: "xmp" });
  });

  it("an insane XMP title falls through to a single-root outline's title", async () => {
    expect(
      await titleOf({
        pages: [titlePage],
        xmpTitle: "Microsoft Word - draft.docx",
        outlines: [
          {
            title: "In Defense of Marxism",
            pageIndex: 0,
            children: [{ title: "A Petty-Bourgeois Opposition", pageIndex: 0 }],
          },
        ],
      }),
    ).toEqual({ title: "In Defense of Marxism", source: "outline" });
  });

  it("a multi-root outline does not name the document: the title page does", async () => {
    expect(
      await titleOf({
        pages: [titlePage, page([], "The second page")],
        outlines: [
          { title: "Opening Notes", pageIndex: 0 },
          { title: "Second Section", pageIndex: 1 },
        ],
      }),
    ).toEqual({ title: "A Study of Calm Reading", source: "title-page" });
  });

  it("an insane single-root outline title falls through to the title page", async () => {
    expect(
      await titleOf({
        pages: [titlePage],
        outlines: [{ title: "Untitled", pageIndex: 0, children: [{ title: "One", pageIndex: 0 }] }],
      }),
    ).toEqual({ title: "A Study of Calm Reading", source: "title-page" });
  });

  it("the title page's single largest line is the title, on the first page with text", async () => {
    expect(
      await titleOf({
        pages: [
          "",
          page([sized(760, 17.2, "In Defense of Marxism"), sized(730, 13, "Leon Trotsky")]),
        ],
      }),
    ).toEqual({ title: "In Defense of Marxism", source: "title-page" });
  });

  it("a tie for the largest title-page line produces no title-page title", async () => {
    expect(
      await titleOf({
        pages: [page([sized(760, 18, "Calm Reading"), sized(730, 18, "Steady Places")])],
      }),
    ).toEqual({ title: undefined, source: undefined });
  });

  it("a title page whose largest line is too long produces no title-page title", async () => {
    // Short words, so the 18pt line stays inside the page's width.
    const sixteenWords = "We set out to read one long page at a time and keep our place in";
    expect(await titleOf({ pages: [page([sized(740, 18, sixteenWords)])] })).toEqual({
      title: undefined,
      source: undefined,
    });
  });

  it("a largest line under the heading ratio or failing the sanity check produces no title", async () => {
    expect(await titleOf({ pages: [page([sized(740, 12.5, "Barely Larger")])] })).toEqual({
      title: undefined,
      source: undefined,
    });
    expect(await titleOf({ pages: [page([sized(740, 18, "Untitled")])] })).toEqual({
      title: undefined,
      source: undefined,
    });
  });

  it("never uses the document-wide maximum from a later page", async () => {
    expect(
      await titleOf({
        pages: [page([], "The first page"), page([sized(740, 24.8, "Contents")], "The next")],
      }),
    ).toEqual({ title: undefined, source: undefined });
  });

  // Title replay guards (issue #188 calibration): each case below misfired
  // on a real corpus PDF and the tier now abstains for it.
  it("a largest line ending in a colon is cut off before its subtitle: no title", async () => {
    // A LaTeX white paper sets "A Science of Reality:" over its subtitle.
    expect(
      await titleOf({
        pages: [
          page([
            sized(760, 24.8, "A Science of Reality:"),
            sized(730, 17.2, "Observers and Traces"),
          ]),
        ],
      }),
    ).toEqual({ title: undefined, source: undefined });
  });

  it("a name over a line of contact details is a letterhead, not a title", async () => {
    // A résumé or letter heads its first page with the writer's name.
    const letterhead = (contact: string) =>
      page([sized(760, 14.4, "Jordan Example Person"), body(740, contact)]);
    expect(
      await titleOf({ pages: [letterhead("Springfield | jordan@example.org | Portfolio")] }),
    ).toEqual({ title: undefined, source: undefined });
    expect(await titleOf({ pages: [letterhead("Springfield | (555) 010-0199")] })).toEqual({
      title: undefined,
      source: undefined,
    });
  });

  it("a periodical cover's headline is not its title: the page names an issue", async () => {
    // A newspaper front page: masthead and dateline, then a huge headline.
    // Extraction can glue the masthead onto the dateline, as in the second.
    for (const dateline of ["Issue #2 | Sept. / Oct. 2017", "THE CALM GAZETTEIssue No. 14"]) {
      expect(
        await titleOf({
          pages: [page([body(770, dateline), sized(740, 36, "Which Side Are You On?")])],
        }),
      ).toEqual({ title: undefined, source: undefined });
    }
  });
});
