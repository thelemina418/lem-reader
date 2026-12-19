// scripts/measure-ingest-memory.ts — issue #235 (ADR 0028): peak memory of a
// near-cap PDF ingested through the STAGED path (the production route for
// large files), above a baseline taken once the fake object store holds the
// file. Re-run this before raising PDF_MAX_BYTES or changing the ingest
// function's memory in vercel.json.
//
//   node --expose-gc node_modules/.bin/tsx scripts/measure-ingest-memory.ts [MB]
//
// The file is a committed synthetic fixture padded with trailing whitespace
// after %%EOF to the requested size (default: just under the cap). The
// figure is the RSS high-water mark during the ingest above the baseline.
// It varies by a few percent run to run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleIngestBody } from "../server/ingestAdapter";
import { PDF_MAX_BYTES } from "../src/ingestion/types";

const MB = 1024 * 1024;
const requestedMb = Number(process.argv[2] ?? NaN);
const size = Number.isFinite(requestedMb) ? Math.round(requestedMb * MB) : PDF_MAX_BYTES - 1024;
const PATH = "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455-Xy7AbC.pdf";

const fixture = readFileSync(join("tests", "fixtures", "pdf", "synthetic-single-column.pdf"));
const file = new Uint8Array(size).fill(0x20);
file.set(fixture, 0);

const gc = (globalThis as { gc?: () => void }).gc;
gc?.();
// maxRSS is the kernel's high-water mark, so a peak inside synchronous work
// (base64, hashing, joining) is never missed the way a timer sample would be.
const baseRss = Math.max(process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024);

const store = {
  // Streams 1 MB copies, as a network body would allocate them.
  read: async () => {
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= file.byteLength) return controller.close();
        controller.enqueue(file.slice(offset, offset + MB));
        offset += MB;
      },
    });
  },
  delete: async () => undefined,
};

const started = Date.now();
const result = await handleIngestBody({ staged: { format: "pdf", pathname: PATH } }, {}, store);
const peakRss = process.resourceUsage().maxRSS * 1024;

const outcome = result.body.ok ? "ok" : `refused (${result.body.reason})`;
const mb = (n: number) => `${(n / MB).toFixed(0)} MB`;
console.log(`file:      ${mb(size)} (${outcome}, ${Date.now() - started} ms)`);
console.log(`peak RSS:  ${mb(peakRss)}, baseline ${mb(baseRss)} with the file already in memory`);
console.log(
  `ingest:    +${mb(peakRss - baseRss)} (${((peakRss - baseRss) / size).toFixed(1)}x the file)`,
);
