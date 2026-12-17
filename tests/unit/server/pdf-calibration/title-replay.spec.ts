// tests/unit/server/pdf-calibration/title-replay.spec.ts
// Issue #188 — the title-chain calibration replay (LOCAL ONLY, env-gated via
// `npm run calibrate:pdf-titles`: PDF_TITLE_REPLAY=1). Runs the adapter over
// every PDF in the local corpus (corpus/pdf, gitignored — manifest entries
// and held-out files alike) and prints each PDF whose title the new chain
// changes, old → new, as a Markdown table for the PR description. The owner
// reviews that list; a wrong title (a masthead, a running head) blocks the
// merge until the title-page guard is tightened for that case.
//
// The old chain (D11-07) was Info /Title → filename → "PDF document"; the
// new one inserts XMP, single-root outline and title-page tiers before the
// filename. So a title changes exactly when a new tier named the document.
// In normal `npm run test` runs this skips visibly, like derive.spec.ts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pdfToBlocks } from "../../../../server/pdfToBlocks";
import { stripPdfExtension } from "../../../../server/ingest";
import { IngestionError } from "../../../../server/errors";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, "..", "..", "..", "..", "corpus", "pdf");
const REPLAY_TIMEOUT_MS = 300_000;

describe.skipIf(process.env.PDF_TITLE_REPLAY !== "1")(
  "PDF title-chain replay (LOCAL ONLY — PDF_TITLE_REPLAY=1)",
  () => {
    it(
      "lists every corpus PDF whose title changes, old → new",
      async () => {
        expect(existsSync(CORPUS_DIR), `no corpus at ${CORPUS_DIR}`).toBe(true);
        const files = readdirSync(CORPUS_DIR)
          .filter((name) => /\.pdf$/i.test(name))
          .sort();
        expect(files.length, "the corpus holds no PDFs").toBeGreaterThan(0);
        const rows: string[] = [];
        const unchanged: string[] = [];
        for (const file of files) {
          const filenameTitle = stripPdfExtension(file);
          try {
            const result = await pdfToBlocks(new Uint8Array(readFileSync(join(CORPUS_DIR, file))));
            const next = result.provenancePartial.title ?? filenameTitle;
            const old = result.titleSource === "info" ? next : filenameTitle;
            if (old === next) unchanged.push(`${file} (${result.titleSource ?? "filename"})`);
            else rows.push(`| ${file} | ${old} | ${next} | ${result.titleSource} |`);
          } catch (err) {
            if (!(err instanceof IngestionError)) throw err;
            unchanged.push(`${file} (refused: ${err.reason})`);
          }
        }
        console.log(
          [
            `PDF title replay — ${files.length} PDFs, ${rows.length} titles change`,
            "",
            "| PDF | Old title | New title | Tier |",
            "| --- | --- | --- | --- |",
            ...rows,
            "",
            `Unchanged: ${unchanged.join("; ") || "none"}`,
          ].join("\n"),
        );
      },
      REPLAY_TIMEOUT_MS,
    );
  },
);
