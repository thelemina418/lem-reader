// tests/unit/server/pdf-calibration/heading-levels.spec.ts
// Issue #190 — LOCAL-ONLY heading-level report over the real corpus
// (env-gated like derive.spec.ts: `npm run calibrate:pdf:headings`). The
// calibration metric matches kind + prefix, never level, so a change to how
// levels are assigned cannot show in pdf-evidence.json. This report is the
// evidence instead: run it on the base branch and on the change, and diff
// the two files. It writes `{ file: ["h2 Title", "h3 Section", …] }` for
// every manifest PDF that is not scanned, plus any other PDF in the corpus
// folder (levels need no ground truth), to PDF_HEADING_LEVELS_OUT (default:
// stdout). A PDF that ingest refuses is listed by its refusal code.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { IngestionError } from "../../../../server/errors";
import { pdfToBlocks } from "../../../../server/pdfToBlocks";
import { loadManifest, verifyCorpus } from "./harness";

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(HERE, "manifest.json");
const CORPUS_DIR = join(HERE, "..", "..", "..", "..", "corpus", "pdf");

describe.skipIf(process.env.PDF_HEADING_LEVELS !== "1")(
  "PDF heading-level report (LOCAL ONLY — PDF_HEADING_LEVELS=1)",
  () => {
    it("lists every admitted corpus PDF's headings with their levels", async () => {
      const manifest = loadManifest(MANIFEST_PATH);
      expect(
        verifyCorpus(CORPUS_DIR, manifest).ok,
        "the report requires the local corpus — see docs/pdf-calibration.md",
      ).toBe(true);
      const scanned = new Set(
        manifest.entries.filter((e) => e.expectedClass === "scanned").map((e) => e.file),
      );
      const files = readdirSync(CORPUS_DIR)
        .filter((file) => file.toLowerCase().endsWith(".pdf") && !scanned.has(file))
        .sort();
      const report: Record<string, string[]> = {};
      for (const file of files) {
        const bytes = new Uint8Array(readFileSync(join(CORPUS_DIR, file)));
        let blocks;
        try {
          ({ blocks } = await pdfToBlocks(bytes));
        } catch (err) {
          report[file] = [`refused: ${err instanceof IngestionError ? err.reason : String(err)}`];
          continue;
        }
        report[file] = blocks.flatMap((b) =>
          b.kind === "heading"
            ? [
                `h${b.level} ${b.content
                  .map((run) => run.text)
                  .join("")
                  .slice(0, 80)}`,
              ]
            : [],
        );
      }
      const json = JSON.stringify(report, null, 2) + "\n";
      const out = process.env.PDF_HEADING_LEVELS_OUT;
      if (out) writeFileSync(out, json);
      else console.log(json);
    }, 300_000);
  },
);
