// tests/unit/server/pdf-calibration/harness.test.ts
// Plan 11-06 Task 1 (TDD RED→GREEN) — the pure behavior table for the
// calibration harness core. Every fixture here is IN-MEMORY (or a tmp-dir
// byte file for the SHA-256 verification paths): these tests prove the
// harness MECHANICS only. They are NOT calibration fixtures — D11-04 forbids
// synthesizing PDFs for calibration; the real corpus stays local + gitignored
// and is exercised exclusively by the env-gated derive.spec.ts (Task 3).
//
// Behavior table (11-06-PLAN.md Task 1 <behavior>):
//   - loadManifest rejects duplicate files / unknown expectedClass /
//     missing schemaVersion
//   - verifyCorpus detects a sha256 mismatch (returns the offending file)
//   - validateEvidence fails on: missing result, sha256 disagreement,
//     admitted-vs-scanned/multi-column contradiction, refused-vs-
//     single-column/borderline contradiction, agreement < 0.90, absent
//     thresholds, empty results (refuse-empty — fingerprint.compare.ts
//     L205-211 precedent)
//   - validateEvidence passes a hand-built valid manifest+evidence pair
//   - (the corpus-dir gitignore is proven by `git check-ignore` in the task
//     verify step, not here)
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseManifest,
  loadManifest,
  verifyCorpus,
  validateEvidence,
  writeEvidence,
  computeAgreement,
  misorderedPages,
  type PdfCalibrationEvidence,
  type GroundTruthLabel,
} from "./harness";
import type { Block } from "../../../../src/content/schema";

// ── Helpers ──────────────────────────────────────────────────────────────────

function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const para = (t: string): Block => ({
  kind: "paragraph",
  content: [{ text: t, marks: [] }],
});
const heading = (t: string, level: 2 | 3 = 2): Block => ({
  kind: "heading",
  level,
  content: [{ text: t, marks: [] }],
});

const SINGLE_BYTES = "single-column-report-bytes";
const SCAN_BYTES = "scanned-image-only-bytes";
const JOURNAL_BYTES = "journal-two-column-bytes";
const ESSAY_BYTES = "borderline-essay-bytes";

const VALID_MANIFEST: unknown = {
  schemaVersion: 1,
  entries: [
    {
      file: "report.pdf",
      sha256: sha256(SINGLE_BYTES),
      expectedClass: "single-column",
      producer: "Word",
    },
    { file: "scan.pdf", sha256: sha256(SCAN_BYTES), expectedClass: "scanned" },
    {
      file: "journal.pdf",
      sha256: sha256(JOURNAL_BYTES),
      expectedClass: "multi-column",
      producer: "LaTeX",
    },
    { file: "essay.pdf", sha256: sha256(ESSAY_BYTES), expectedClass: "borderline" },
  ],
};

/** A hand-built VALID evidence record for VALID_MANIFEST — the bar
 * satisfied: classifications correct (borderline, single-column and
 * multi-column admitted, scanned refused pdf-scanned), single-column and
 * borderline entries at agreement ≥ 0.90 with no page flagged, the
 * multi-column entry's out-of-order pages all among its flagged pages
 * (ADR 0016 — zero silent misorders), and anchorRoundTrip true for every
 * admitted entry. */
function validEvidence(): PdfCalibrationEvidence {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-16T00:00:00.000Z",
    thresholds: { headingFontRatio: 1.15, scannedItemFloor: 8 },
    results: [
      {
        file: "report.pdf",
        sha256: sha256(SINGLE_BYTES),
        expectedClass: "single-column",
        verdict: "admitted",
        agreement: 0.95,
        anchorRoundTrip: true,
        uncertainPages: [],
      },
      {
        file: "essay.pdf",
        sha256: sha256(ESSAY_BYTES),
        expectedClass: "borderline",
        verdict: "admitted",
        agreement: 0.92,
        anchorRoundTrip: true,
        uncertainPages: [],
      },
      {
        file: "scan.pdf",
        sha256: sha256(SCAN_BYTES),
        expectedClass: "scanned",
        verdict: "refused:pdf-scanned",
      },
      {
        file: "journal.pdf",
        sha256: sha256(JOURNAL_BYTES),
        expectedClass: "multi-column",
        verdict: "admitted",
        anchorRoundTrip: true,
        uncertainPages: [3, 5],
        misorderedPages: [3],
      },
    ],
  };
}

// ── parseManifest / loadManifest ────────────────────────────────────────────

describe("parseManifest", () => {
  it("accepts a valid manifest (4 classes, optional producer)", () => {
    const m = parseManifest(VALID_MANIFEST);
    expect(m.entries).toHaveLength(4);
    expect(m.entries[0]).toMatchObject({ file: "report.pdf", expectedClass: "single-column" });
    expect(m.entries[3]?.producer).toBeUndefined();
  });

  it("rejects duplicate files", () => {
    const dup = JSON.parse(JSON.stringify(VALID_MANIFEST)) as { entries: unknown[] };
    dup.entries[1] = { ...dup.entries[1]!, file: "report.pdf" };
    expect(() => parseManifest(dup)).toThrow(/duplicate/i);
  });

  it("rejects unknown expectedClass values", () => {
    const bad = JSON.parse(JSON.stringify(VALID_MANIFEST)) as { entries: unknown[] };
    bad.entries[0] = { ...bad.entries[0]!, expectedClass: "two-column" };
    expect(() => parseManifest(bad)).toThrow();
  });

  it("rejects a missing schemaVersion", () => {
    const bad = JSON.parse(JSON.stringify(VALID_MANIFEST)) as Record<string, unknown>;
    delete bad.schemaVersion;
    expect(() => parseManifest(bad)).toThrow(/schemaVersion/i);
  });
});

describe("loadManifest", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pdf-calib-manifest-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads and parses a valid manifest file from disk", () => {
    const path = join(dir, "manifest.json");
    writeFileSync(path, JSON.stringify(VALID_MANIFEST), "utf8");
    const m = loadManifest(path);
    expect(m.entries).toHaveLength(4);
  });

  it("throws on an unreadable path", () => {
    expect(() => loadManifest(join(dir, "nope.json"))).toThrow();
  });
});

// ── verifyCorpus (T-11-07 — manifest SHA-256 verification before derive) ────

describe("verifyCorpus", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pdf-calib-corpus-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes when every file is present with the manifest sha256", () => {
    writeFileSync(join(dir, "report.pdf"), SINGLE_BYTES, "utf8");
    writeFileSync(join(dir, "scan.pdf"), SCAN_BYTES, "utf8");
    writeFileSync(join(dir, "journal.pdf"), JOURNAL_BYTES, "utf8");
    writeFileSync(join(dir, "essay.pdf"), ESSAY_BYTES, "utf8");
    const v = verifyCorpus(dir, parseManifest(VALID_MANIFEST));
    expect(v.ok).toBe(true);
  });

  it("detects a sha256 mismatch and returns the offending file", () => {
    writeFileSync(join(dir, "report.pdf"), "TAMPERED-BYTES", "utf8");
    writeFileSync(join(dir, "scan.pdf"), SCAN_BYTES, "utf8");
    writeFileSync(join(dir, "journal.pdf"), JOURNAL_BYTES, "utf8");
    writeFileSync(join(dir, "essay.pdf"), ESSAY_BYTES, "utf8");
    const v = verifyCorpus(dir, parseManifest(VALID_MANIFEST));
    expect(v.ok).toBe(false);
    expect(v.mismatched).toContain("report.pdf");
  });

  it("reports a missing corpus file", () => {
    writeFileSync(join(dir, "report.pdf"), SINGLE_BYTES, "utf8");
    const v = verifyCorpus(dir, parseManifest(VALID_MANIFEST));
    expect(v.ok).toBe(false);
    expect(v.missing).toContain("scan.pdf");
  });
});

// ── validateEvidence (the D11-06 promotion bar) ─────────────────────────────

describe("validateEvidence", () => {
  it("passes a hand-built valid manifest+evidence pair", () => {
    const res = validateEvidence(parseManifest(VALID_MANIFEST), validEvidence());
    expect(res.ok).toBe(true);
  });

  it("fails when a manifest entry lacks a result", () => {
    const evidence = validEvidence();
    evidence.results = evidence.results.filter((r) => r.file !== "essay.pdf");
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => p.includes("essay.pdf"))).toBe(true);
  });

  it("fails when a result's sha256 disagrees with the manifest", () => {
    const evidence = validEvidence();
    evidence.results[0]!.sha256 = sha256("different-bytes");
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => p.includes("sha256"))).toBe(true);
  });

  it("fails when an admitted verdict contradicts an expected scanned class", () => {
    const evidence = validEvidence();
    const scan = evidence.results.find((r) => r.file === "scan.pdf")!;
    scan.verdict = "admitted";
    scan.agreement = 0.95;
    scan.anchorRoundTrip = true;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when a multi-column document is refused (ADR 0016 — columns are read, never refused)", () => {
    const evidence = validEvidence();
    const journal = evidence.results.find((r) => r.file === "journal.pdf")!;
    journal.verdict = "refused:pdf-scanned";
    delete journal.anchorRoundTrip;
    delete journal.uncertainPages;
    delete journal.misorderedPages;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => p.includes("journal.pdf"))).toBe(true);
  });

  it("fails on a silent misorder: a page out of sequence that the article does not flag", () => {
    const evidence = validEvidence();
    const journal = evidence.results.find((r) => r.file === "journal.pdf")!;
    journal.misorderedPages = [3, 4];
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(
      res.ok === false && res.problems.some((p) => p.includes("journal.pdf") && p.includes("4")),
    ).toBe(true);
  });

  it("fails when a multi-column result carries no reading-order evidence", () => {
    const evidence = validEvidence();
    const journal = evidence.results.find((r) => r.file === "journal.pdf")!;
    delete journal.misorderedPages;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when a single-column document has flagged pages (its reading must not change)", () => {
    const evidence = validEvidence();
    evidence.results[0]!.uncertainPages = [2];
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => p.includes("report.pdf"))).toBe(true);
  });

  it("fails when a refused verdict contradicts an expected single-column class", () => {
    const evidence = validEvidence();
    evidence.results[0]!.verdict = "refused:pdf-scanned";
    delete evidence.results[0]!.agreement;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when a refused verdict contradicts an expected borderline class", () => {
    const evidence = validEvidence();
    const essay = evidence.results.find((r) => r.file === "essay.pdf")!;
    essay.verdict = "refused:pdf-scanned";
    delete essay.agreement;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when a scanned class is refused with the WRONG reason (must be pdf-scanned)", () => {
    const evidence = validEvidence();
    evidence.results[2]!.verdict = "refused:pdf-unreadable";
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => p.includes("scan.pdf"))).toBe(true);
  });

  it("fails when an admitted result's agreement is below 0.90", () => {
    const evidence = validEvidence();
    evidence.results[0]!.agreement = 0.85;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when an admitted result's agreement is missing", () => {
    const evidence = validEvidence();
    delete evidence.results[0]!.agreement;
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });

  it("fails when thresholds are absent", () => {
    const evidence = validEvidence() as unknown as Record<string, unknown>;
    delete evidence.thresholds;
    const res = validateEvidence(
      parseManifest(VALID_MANIFEST),
      evidence as unknown as PdfCalibrationEvidence,
    );
    expect(res.ok).toBe(false);
  });

  it("fails when results are empty (refuse-empty — fingerprint.compare.ts L205-211 precedent)", () => {
    const evidence = validEvidence();
    evidence.results = [];
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.problems.some((p) => /empty/i.test(p))).toBe(true);
  });

  it("fails on a result for a file the manifest does not list", () => {
    const evidence = validEvidence();
    evidence.results.push({
      file: "ghost.pdf",
      sha256: sha256("ghost-bytes"),
      expectedClass: "single-column",
      verdict: "admitted",
      agreement: 0.99,
      anchorRoundTrip: true,
    });
    const res = validateEvidence(parseManifest(VALID_MANIFEST), evidence);
    expect(res.ok).toBe(false);
  });
});

// ── writeEvidence (refuse-empty guard on the committed artifact) ────────────

describe("writeEvidence", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pdf-calib-write-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses to write empty results and creates no file", () => {
    const evidence = validEvidence();
    evidence.results = [];
    const path = join(dir, "pdf-evidence.json");
    expect(() => writeEvidence(evidence, path)).toThrow(/empty/i);
    expect(existsSync(path)).toBe(false);
  });

  it("writes a valid evidence record as JSON + trailing newline", () => {
    const path = join(dir, "pdf-evidence.json");
    writeEvidence(validEvidence(), path);
    expect(existsSync(path)).toBe(true);
    const txt = readFileSync(path, "utf8");
    expect(txt.endsWith("\n")).toBe(true);
    expect(JSON.parse(txt).results).toHaveLength(4);
  });
});

// ── computeAgreement (labels ↔ extracted blocks; D11-06 metric) ─────────────

describe("computeAgreement", () => {
  const labels: GroundTruthLabel[] = [
    { kind: "heading", level: 2, textPrefix: "Introduction" },
    { kind: "paragraph", textPrefix: "This paper studies calm reading" },
  ];

  it("returns 1 on a perfectly aligned pair", () => {
    const blocks = [heading("Introduction"), para("This paper studies calm reading in depth.")];
    expect(computeAgreement(labels, blocks)).toBe(1);
  });

  it("tolerates ±1 boundary drift — an extra extracted block between labels still matches both", () => {
    const blocks = [
      heading("Introduction"),
      para("a stray boundary fragment"),
      para("This paper studies calm reading in depth."),
    ];
    // matched 2 of max(labels=2, blocks=3) — drift preserves the matches;
    // the extra block still costs the denominator (extra content honesty).
    expect(computeAgreement(labels, blocks)).toBeCloseTo(2 / 3, 5);
  });

  it("penalizes kind mismatch (paragraph where a heading is labeled)", () => {
    const blocks = [para("Introduction and overview"), para("This paper studies calm reading.")];
    expect(computeAgreement(labels, blocks)).toBeLessThan(1);
  });

  it("matches case- and whitespace-insensitively on the text prefix", () => {
    const blocks = [heading("INTRODUCTION"), para("This   paper studies calm reading in depth.")];
    expect(computeAgreement(labels, blocks)).toBe(1);
  });

  // ── Widened label vocabulary (11-06 Task 3 — the human-corrected labels) ──
  it("accepts the corrected-label kinds: footnote / table header / table content + level 1", () => {
    // The schema half: loadGroundTruth parses the observed vocabulary.
    const widened: GroundTruthLabel[] = [
      { kind: "heading", level: 1, textPrefix: "A Science of Reality:" },
      { kind: "paragraph", textPrefix: "Observation is the foundation" },
      { kind: "footnote", textPrefix: "1The following section outlines" },
      { kind: "table header", textPrefix: "# Domain Conjecture" },
      { kind: "table content", textPrefix: "1 Special relativity Minkowski" },
    ];
    // The metric half: body-text kinds match extracted paragraph blocks
    // (PDF footnotes/tables ARE body text in Phase 11 — pdfToBlocks
    // Pattern 1); heading labels still require heading blocks.
    const blocks = [
      heading("A Science of Reality:"),
      para("Observation is the foundation of science"),
      para("1The following section outlines a stream"),
      para("# Domain Conjecture"),
      para("1 Special relativity Minkowski space eme"),
    ];
    expect(computeAgreement(widened, blocks)).toBe(1);
  });

  it("still discriminates heading-vs-body across the widened vocabulary", () => {
    const widened: GroundTruthLabel[] = [
      { kind: "heading", textPrefix: "Introduction" },
      { kind: "footnote", textPrefix: "1A footnote body" },
    ];
    // A paragraph extracted where a heading is labeled, and a heading
    // extracted where body text is labeled — both cost agreement.
    const blocks = [para("Introduction and overview"), heading("1A footnote body")];
    expect(computeAgreement(widened, blocks)).toBe(0);
  });
});

describe("misorderedPages (ADR 0016 — reading-order labels ↔ extracted blocks)", () => {
  const labels = {
    pages: [
      { page: 1, anchors: ["A Title Over Two Columns", "The left column opens the article"] },
      { page: 2, anchors: ["The first column of page two", "The second column of page two"] },
    ],
  };

  it("returns no pages when every anchor follows the one before it", () => {
    const blocks = [
      heading("A Title Over Two Columns"),
      para("The left column opens the article and runs on."),
      para("The first column of page two, read down."),
      para("The second column of page two, read after it."),
    ];
    expect(misorderedPages(labels, blocks)).toEqual([]);
  });

  it("names the page whose columns were read in the wrong order", () => {
    const blocks = [
      heading("A Title Over Two Columns"),
      para("The left column opens the article and runs on."),
      para("The second column of page two, read after it."),
      para("The first column of page two, read down."),
    ];
    expect(misorderedPages(labels, blocks)).toEqual([2]);
  });

  it("matches across case, punctuation, hyphenation and run boundaries", () => {
    const blocks = [
      heading("a title over two-columns"),
      para("The left col-umn opens — the article."),
      para("THE FIRST COLUMN of page two"),
      para("The second column of page two"),
    ];
    expect(misorderedPages(labels, blocks)).toEqual([]);
  });

  it("names a page whose anchor is missing or appears twice — its order cannot be confirmed", () => {
    const missing = [
      heading("A Title Over Two Columns"),
      para("The first column of page two, read down."),
      para("The second column of page two, read after it."),
    ];
    expect(misorderedPages(labels, missing)).toEqual([1]);
    const doubled = [
      heading("A Title Over Two Columns"),
      para("The left column opens the article and runs on."),
      para("The first column of page two, read down."),
      para("The second column of page two, read after it."),
      para("The second column of page two, again."),
    ];
    expect(misorderedPages(labels, doubled)).toEqual([2]);
  });
});
