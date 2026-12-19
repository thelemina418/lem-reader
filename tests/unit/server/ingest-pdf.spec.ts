// tests/unit/server/ingest-pdf.spec.ts
// Plan 11-03 — the fourth-branch integration suite (created fresh by this
// plan; no 11-01 sentinel predecessor — checker scope revision). Proves the
// pdf Stage-1 branch end-to-end through the REAL orchestrator `ingest()`:
// happy path (pdf-<hash> id, D11-07 title chain, upload origin), content-hash
// id stability (D7-07 save-once substrate), typed refusal serialization
// through the existing IngestionError catch, and the D11-09 doubled-title
// consume helper. Task 2 adds the middleware body-cap tests, the explicit
// round-trip anchor re-proof (SC#4a), and the stripPdfExtension units.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import type { Connect, ViteDevServer } from "vite";
import { viteIngestMiddleware } from "../../../dev-server/ingest-middleware";
import {
  probeRoundTripAnchor,
  consumeDuplicatedTitle,
  ingest,
  stripPdfExtension,
} from "../../../server/ingest";
import { handleIngestBody } from "../../../server/ingestAdapter";
import { MAX_INGEST_BODY_BYTES, PDF_MAX_BYTES } from "../../../server/limits";
import type { StagedUploadStore } from "../../../server/stagedUpload";
import type { Block } from "../../../src/content/schema";
import { buildContentStream, serializePdf } from "../../fixtures/pdf/generate-synthetic-pdfs";

// ── Synthetic fixture loading (tests/fixtures/pdf — committed corpus) ────────
const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "pdf");

function fixtureB64(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name)).toString("base64");
}

// ── Hand-built block helpers (consumeDuplicatedTitle unit table) ─────────────
function heading(text: string): Block {
  return { kind: "heading", level: 2, content: [{ text, marks: [] }] };
}

function para(text: string): Block {
  return { kind: "paragraph", content: [{ text, marks: [] }] };
}

// ── Task 1 — happy path through the real orchestrator ────────────────────────
describe("ingest — pdf fourth branch happy path", () => {
  it("admits synthetic-single-column.pdf with a pdf-<hash> id, upload origin, and the filename title chain", async () => {
    // The synthetic fixtures carry NO Info-dictionary title (the generator
    // writes no /Info object), so provenancePartial.title is undefined and
    // the D11-07 chain resolves through the filename: "calm-report.pdf" →
    // "calm-report".
    const response = await ingest({
      pdf: fixtureB64("synthetic-single-column.pdf"),
      filename: "calm-report.pdf",
    });

    expect(response.ok).toBe(true);
    // Two ok-variants since Phase 12 — narrow on the article key.
    if (!response.ok || !("article" in response)) {
      throw new Error("expected ok:true article envelope");
    }

    const article = response.article;
    // D7-07/D8-18/D11 id discipline — content-hash slug, never the filename.
    expect(article.id).toMatch(/^pdf-[0-9a-f]{12}$/);
    // Stage-1 metadata — the fourth branch's own channel values.
    expect(article.ingestionMeta?.source).toBe("pdf");
    expect(article.ingestionMeta?.origin).toBe("upload");
    expect(article.ingestionMeta?.sourceUrl).toBeUndefined();
    // D11-07 chain — filename minus .pdf (no sane Info title on the fixture).
    expect(article.provenance.title).toBe("calm-report");
    // ING-06 — admitted articles are confidently or low-flagged, never
    // "unsupported" (that state is refused upstream).
    expect(["high", "low"]).toContain(article.ingestionMeta?.extractionConfidence);
    expect(["confident", "low"]).toContain(response.confidence.state);
    // The fixture assembles heading + paragraph blocks (≥ 3 by isReaderable).
    expect(article.blocks.length).toBeGreaterThanOrEqual(3);
    expect(article.blocks.some((b) => b.kind === "heading")).toBe(true);
    expect(article.blocks.some((b) => b.kind === "paragraph")).toBe(true);
  });

  it("falls back to the neutral 'PDF document' title when no filename is given", async () => {
    const response = await ingest({ pdf: fixtureB64("synthetic-single-column.pdf") });
    expect(response.ok).toBe(true);
    if (response.ok && "article" in response) {
      expect(response.article.provenance.title).toBe("PDF document");
    }
  });
});

// ── Task 1 — id stability (D7-07 save-once dedupe substrate) ─────────────────
describe("ingest — pdf id stability", () => {
  it("identical pdf bytes produce identical ids regardless of filename", async () => {
    const first = await ingest({
      pdf: fixtureB64("synthetic-single-column.pdf"),
      filename: "calm-report.pdf",
    });
    const second = await ingest({
      pdf: fixtureB64("synthetic-single-column.pdf"),
      filename: "a-completely-different-name.pdf",
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok && "article" in first && "article" in second) {
      expect(first.article.id).toBe(second.article.id);
    }
  });
});

// ── Issue #235 — the id never moves when the pipeline takes bytes ────────────
// The literals below are sha256 of the fixture's base64 text, computed
// outside this code (`base64 -w0 <fixture> | sha256sum`) — the derivation the
// orchestrator used when it hashed the base64 request string. Existing
// library ids and duplicate detection depend on them staying put.
describe("ingest — pdf id is unchanged through the direct and staged entries (#235)", () => {
  const SINGLE_COLUMN_SHA = "7862446cef06a6c896ea7bbeab6f3dffe6ef984c0c3064a415ed44d11c0e7d52";
  const PATH = "ingest-uploads/0b8f3c1e-1234-4abc-9def-001122334455-Xy7AbC.pdf";

  function stagedStore(bytes: Uint8Array): StagedUploadStore {
    return {
      read: async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            // Uneven chunks, as a real object store streams them.
            for (let i = 0; i < bytes.byteLength; i += 1000) {
              controller.enqueue(bytes.slice(i, i + 1000));
            }
            controller.close();
          },
        }),
      delete: async () => undefined,
    };
  }

  function articleOf(response: Awaited<ReturnType<typeof ingest>>) {
    if (!response.ok || !("article" in response)) throw new Error("expected an article");
    return response.article;
  }

  it("keeps a fixture's id and source hash through the direct (base64) entry", async () => {
    const article = articleOf(await ingest({ pdf: fixtureB64("synthetic-single-column.pdf") }));
    expect(article.id).toBe(`pdf-${SINGLE_COLUMN_SHA.slice(0, 12)}`);
    expect(article.provenance.originalHtmlHash).toBe(`sha256:${SINGLE_COLUMN_SHA}`);
  });

  it("gives the same id and source hash through the staged (bytes) entry", async () => {
    const bytes = new Uint8Array(readFileSync(join(FIXTURES_DIR, "synthetic-single-column.pdf")));
    const result = await handleIngestBody(
      { staged: { format: "pdf", pathname: PATH } },
      {},
      stagedStore(bytes),
    );
    const article = articleOf(result.body as Awaited<ReturnType<typeof ingest>>);
    expect(article.id).toBe(`pdf-${SINGLE_COLUMN_SHA.slice(0, 12)}`);
    expect(article.provenance.originalHtmlHash).toBe(`sha256:${SINGLE_COLUMN_SHA}`);
  });

  it("hashes a multi-megabyte file exactly as its base64 text, across hashing chunks", async () => {
    // The fixture padded past several hashing chunks with trailing
    // whitespace after %%EOF (pdf.js reads it; the bytes are what matter).
    const fixture = readFileSync(join(FIXTURES_DIR, "synthetic-single-column.pdf"));
    const padded = Buffer.concat([fixture, Buffer.alloc(5 * 1024 * 1024 + 7, 0x20)]);
    const expected = createHash("sha256").update(padded.toString("base64")).digest("hex");
    const direct = articleOf(await ingest({ pdf: padded.toString("base64") }));
    const staged = articleOf(
      (
        await handleIngestBody(
          { staged: { format: "pdf", pathname: PATH } },
          {},
          stagedStore(new Uint8Array(padded)),
        )
      ).body as Awaited<ReturnType<typeof ingest>>,
    );
    expect(direct.id).toBe(`pdf-${expected.slice(0, 12)}`);
    expect(direct.provenance.originalHtmlHash).toBe(`sha256:${expected}`);
    expect(staged.id).toBe(direct.id);
    expect(staged.provenance.originalHtmlHash).toBe(direct.provenance.originalHtmlHash);
  });
});

// ── 11-07 — outline-fixture full-pipeline admission (UAT Test 2 gap) ──────────
describe("ingest — outline-fixture admission (11-07)", () => {
  it("admits synthetic-outline.pdf with both outline-coerced h2 headings surviving", async () => {
    // The UAT Test 2 regression this gap closure pins: the outline
    // fixture's sparse pages (6/4 real items — under scannedItemFloor)
    // previously false-refused extraction-unsupported at the !isReaderable
    // gate. FILENAME IS LOAD-BEARING — do not change it to "outlined-doc"
    // or similar: consumeDuplicatedTitle normalizes [-_\s]+ to whitespace
    // (D11-09), so "outlined-doc" → "outlined doc" IS contained in the
    // first heading's "outlined document" and the heading would be
    // (correctly) consumed. "outline notes" matches NEITHER heading in
    // either containment direction, so BOTH headings surviving the D11-09
    // consume is itself part of the proof.
    const response = await ingest({
      pdf: fixtureB64("synthetic-outline.pdf"),
      filename: "outline-notes.pdf",
    });

    expect(response.ok).toBe(true);
    // Two ok-variants since Phase 12 — narrow on the article key.
    if (!response.ok || !("article" in response)) {
      throw new Error("expected ok:true article envelope");
    }

    const article = response.article;
    // D7-07/D8-18/D11 id discipline — content-hash slug, never the filename.
    expect(article.id).toMatch(/^pdf-[0-9a-f]{12}$/);
    // Stage-1 metadata — the fourth branch's own channel values.
    expect(article.ingestionMeta?.source).toBe("pdf");
    expect(article.ingestionMeta?.origin).toBe("upload");
    // ING-06 — admitted articles are high|low confidence, never
    // "unsupported" (that state is refused upstream).
    expect(["high", "low"]).toContain(article.ingestionMeta?.extractionConfidence);
    // D11-07 chain — the fixture carries no Info title, so the filename
    // channel resolves: stripPdfExtension("outline-notes.pdf").
    expect(article.provenance.title).toBe("outline-notes");
    // BOTH outline-coerced section headings survive into the article body.
    const headingTexts = article.blocks
      .filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading")
      .map((b) => b.content.map((run) => run.text).join(""));
    expect(headingTexts).toContain("Outlined Document");
    expect(headingTexts).toContain("Second Section");
    expect(article.blocks.length).toBeGreaterThanOrEqual(3);
  });
});

// ── ADR-0003 — thin-content admission reaches the PDF path too ───────────────
describe("ingest — pdf thin-content admission (ADR-0003)", () => {
  it("a two-block text PDF admits flagged instead of refusing extraction-unsupported", async () => {
    // Reading-first applies to EVERY text path, not just the web path: the
    // shared zero-block guard (blocks.length === 0) is the only content-based
    // refusal left, so a text PDF with fewer blocks than isReaderable's floor
    // (>= 3) enters the library flagged low — the reader sees the fidelity
    // note instead of a refusal wall. The adapter REFUSAL classes (scanned,
    // multi-column, unreadable, too-large) above are untouched.
    const twoParagraphPdf = serializePdf({
      pages: [
        buildContentStream([
          // Three tight lines merge into ONE paragraph block (blocks < 3 →
          // isReaderable false), while ≥ 3 items + ≥ 15 chars keep the page
          // out of the adapter's near-empty/scanned detector class.
          { x: 60, y: 740, font: "F1", size: 12, text: "A short memo with barely any content." },
          { x: 60, y: 724, font: "F1", size: 12, text: "One more line of honest, readable text." },
          {
            x: 60,
            y: 708,
            font: "F1",
            size: 12,
            text: "And a third line so the page is not near-empty.",
          },
        ]),
      ],
    });
    const response = await ingest({
      pdf: twoParagraphPdf.toString("base64"),
      filename: "thin-memo.pdf",
    });
    expect(response.ok).toBe(true);
    if (!response.ok || !("article" in response)) {
      throw new Error("expected ok:true article envelope");
    }
    expect(response.article.blocks.length).toBeLessThan(3);
    expect(response.article.ingestionMeta?.extractionConfidence).toBe("low");
    expect(response.confidence.state).toBe("low");
  });
});

// ── Task 1 — typed refusals serialize through the IngestionError catch ───────
describe("ingest — pdf typed refusals", () => {
  it("corrupt bytes refuse with pdf-unreadable", async () => {
    const response = await ingest({ pdf: fixtureB64("synthetic-corrupt.pdf") });
    expect(response).toEqual({ ok: false, reason: "pdf-unreadable" });
  });

  it("scanned fixture refuses with pdf-scanned", async () => {
    const response = await ingest({ pdf: fixtureB64("synthetic-scanned.pdf") });
    expect(response).toEqual({ ok: false, reason: "pdf-scanned" });
  });

  it("decoded length over PDF_MAX_BYTES refuses with pdf-too-large BEFORE parsing", async () => {
    // PDF_MAX_BYTES + 1 zero bytes: not a PDF at all — if the decoded
    // re-check did NOT fire first, the parser would refuse with
    // pdf-unreadable instead. The typed reason proves guard ordering.
    const oversizedB64 = Buffer.alloc(PDF_MAX_BYTES + 1).toString("base64");
    const response = await ingest({ pdf: oversizedB64 });
    expect(response).toEqual({ ok: false, reason: "pdf-too-large" });
  });

  it("admits a 60 MB PDF (past the old 10 MB cap, under the 100 MB one)", async () => {
    // A real fixture padded to 60 MB with trailing whitespace after %%EOF.
    const fixture = readFileSync(join(FIXTURES_DIR, "synthetic-single-column.pdf"));
    const padded = new Uint8Array(60 * 1024 * 1024).fill(0x20);
    padded.set(fixture, 0);
    const response = await ingest({ pdfBytes: padded });
    expect(response.ok && "article" in response).toBe(true);
  });
});

// ── Task 1 — consumeDuplicatedTitle (D11-09 doubled-title consume) ───────────
describe("consumeDuplicatedTitle", () => {
  it("drops a leading heading whose normalized text equals the title (case/whitespace-insensitive)", () => {
    const blocks = [heading("Calm   Report"), para("Body text follows.")];
    const consumed = consumeDuplicatedTitle(blocks, "calm-report");
    expect(consumed).toHaveLength(1);
    expect(consumed[0]?.kind).toBe("paragraph");
  });

  it("drops a leading heading contained in the title (either direction)", () => {
    // Block text contained in the longer title.
    const contained = consumeDuplicatedTitle(
      [heading("A Study of Calm Reading"), para("Body.")],
      "A Study of Calm Reading — Final Report",
    );
    expect(contained).toHaveLength(1);
    expect(contained[0]?.kind).toBe("paragraph");

    // Title contained in the longer block text.
    const containing = consumeDuplicatedTitle(
      [heading("A Study of Calm Reading Well"), para("Body.")],
      "calm reading",
    );
    expect(containing).toHaveLength(1);
    expect(containing[0]?.kind).toBe("paragraph");
  });

  it("keeps a non-matching leading heading", () => {
    const blocks = [heading("Method"), para("Body text follows.")];
    expect(consumeDuplicatedTitle(blocks, "calm-report")).toEqual(blocks);
  });

  it("keeps a non-heading first block untouched", () => {
    const blocks = [para("Long-form reading asks for steady attention."), para("More body.")];
    expect(consumeDuplicatedTitle(blocks, "calm-report")).toEqual(blocks);
  });

  it("returns an empty block list unchanged", () => {
    expect(consumeDuplicatedTitle([], "calm-report")).toEqual([]);
  });
});

// ── Task 2 — stripPdfExtension (D11-07 filename channel) ────────────────────
describe("stripPdfExtension", () => {
  it("strips a trailing .pdf (case-insensitive)", () => {
    expect(stripPdfExtension("Report.pdf")).toBe("Report");
    expect(stripPdfExtension("report.PDF")).toBe("report");
    expect(stripPdfExtension("archive.v2.Pdf")).toBe("archive.v2");
  });

  it("passes a filename without a .pdf extension through unchanged", () => {
    expect(stripPdfExtension("no-extension")).toBe("no-extension");
    expect(stripPdfExtension("pdf-like-name")).toBe("pdf-like-name");
  });

  it("does not strip an embedded .pdf that is not the extension", () => {
    expect(stripPdfExtension("report.pdfdraft")).toBe("report.pdfdraft");
  });
});

// ── Task 2 — SC#4a round-trip re-proof at integration level ──────────────────
describe("ingest — pdf round-trip anchor re-proof (SC#4a)", () => {
  it("re-running probeRoundTripAnchor on the returned article passes", async () => {
    const response = await ingest({
      pdf: fixtureB64("synthetic-single-column.pdf"),
      filename: "calm-report.pdf",
    });
    expect(response.ok).toBe(true);
    if (!response.ok || !("article" in response))
      throw new Error("expected ok:true article envelope");
    // The orchestrator already ran the gate internally (Stage 7); re-running
    // it here proves the PERSISTED article shape round-trips — an admitted
    // PDF is a fixture to the reading engine (SC#4a integration proof).
    expect(probeRoundTripAnchor(response.article)).toBe("pass");
  });
});

// ── Task 2 — middleware body caps (Pitfall 7: refuse BEFORE accumulation) ───
/** Captured connect handler shape the Vite middleware installs. */
type InstalledHandler = (
  req: Connect.IncomingMessage,
  res: ServerResponse,
  next: Connect.NextFunction,
) => void | Promise<void>;

/** Drive viteIngestMiddleware against a fake ViteDevServer whose
 * middlewares.use captures the installed handler. */
function captureHandler(): InstalledHandler {
  let captured: InstalledHandler | undefined;
  const fakeServer = {
    middlewares: {
      use: (handler: InstalledHandler) => {
        captured = handler;
      },
    },
  } as unknown as ViteDevServer;
  viteIngestMiddleware()(fakeServer);
  if (!captured) throw new Error("middleware did not install a handler");
  return captured;
}

/** Response stub capturing statusCode / headers / body. */
interface ResStub {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  ended: boolean;
  setHeader(name: string, value: string): void;
  end(chunk?: string): void;
  // The middleware listens for "close" (the client going away aborts
  // ingest's media work); this stub never closes early.
  on(event: string, listener: () => void): ResStub;
  off(event: string, listener: () => void): ResStub;
}

function resStub(): ResStub {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    ended: false,
    setHeader(name: string, value: string) {
      // Node's ServerResponse.setHeader stores names lowercase — mirror that
      // so assertions can read headers["content-type"] like real code does.
      this.headers[name.toLowerCase()] = value;
    },
    on() {
      return this;
    },
    off() {
      return this;
    },
    end(chunk?: string) {
      this.ended = true;
      this.body = chunk ?? "";
    },
  };
}

/** Build a POST /api/ingest request stub over a node Readable. When `read`
 * fires (`pulled === true` afterwards) a data listener switched the stream
 * to flowing mode — i.e. the body WAS read. */
function reqStub(
  headers: Record<string, string>,
  chunks: string[] = [],
): { req: Connect.IncomingMessage; pulled: () => boolean } {
  let pulled = false;
  const stream = new Readable({
    read() {
      pulled = true;
      this.push(null);
    },
  });
  // Pre-load the chunks without starting flow (paused mode until a listener
  // attaches) so the not-read assertion below is meaningful.
  for (const chunk of chunks) stream.push(chunk);
  const req = stream as unknown as Connect.IncomingMessage;
  req.method = "POST";
  req.url = "/api/ingest";
  req.headers = headers;
  return { req, pulled: () => pulled };
}

describe("viteIngestMiddleware — body caps (T-11-02)", () => {
  it("refuses an over-cap content-length with 413 pdf-too-large WITHOUT reading the body", async () => {
    const handler = captureHandler();
    const { req, pulled } = reqStub({
      "content-length": String(MAX_INGEST_BODY_BYTES + 1),
    });
    const res = resStub();
    let nextCalled = false;
    await handler(req, res as unknown as ServerResponse, () => {
      nextCalled = true;
    });

    expect(res.statusCode).toBe(413);
    expect(JSON.parse(res.body)).toEqual({ ok: false, reason: "pdf-too-large" });
    expect(res.headers["content-type"]).toBe("application/json");
    // Pitfall 7 — the guard fires BEFORE readBody accumulates anything.
    expect(pulled()).toBe(false);
    expect(nextCalled).toBe(false);
  });

  it("refuses an over-cap chunked body (no content-length) with the same 413 envelope after readBody", async () => {
    const handler = captureHandler();
    // One giant non-JSON chunk: readBody accumulates it, the raw-length
    // re-check fires, and the typed envelope must still come back 413.
    const { req } = reqStub({}, ["A".repeat(MAX_INGEST_BODY_BYTES + 1)]);
    const res = resStub();
    await handler(req, res as unknown as ServerResponse, () => {});

    expect(res.statusCode).toBe(413);
    expect(JSON.parse(res.body)).toEqual({ ok: false, reason: "pdf-too-large" });
    expect(res.headers["content-type"]).toBe("application/json");
  });

  it("still delegates an under-cap pdf body through the full pipeline (guard does not over-fire)", async () => {
    const handler = captureHandler();
    const body = JSON.stringify({
      pdf: fixtureB64("synthetic-single-column.pdf"),
      filename: "calm-report.pdf",
    });
    const { req } = reqStub({ "content-length": String(Buffer.byteLength(body, "utf-8")) }, [body]);
    const res = resStub();
    await handler(req, res as unknown as ServerResponse, () => {});

    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body) as { ok: boolean; article?: { id: string } };
    expect(parsed.ok).toBe(true);
    expect(parsed.article?.id).toMatch(/^pdf-[0-9a-f]{12}$/);
  });

  it("falls through to next() for non-matching routes", async () => {
    const handler = captureHandler();
    const stream = new Readable({
      read() {
        this.push(null);
      },
    });
    const req = stream as unknown as Connect.IncomingMessage;
    req.method = "GET";
    req.url = "/";
    req.headers = {};
    const res = resStub();
    let nextCalled = false;
    await handler(req, res as unknown as ServerResponse, () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);
    expect(res.ended).toBe(false);
  });
});

// Issue #120 / ADR 0016 — columns are no longer a refusal: each page's
// reading order is rebuilt from where its text sits, and pages the rebuild
// is unsure of are named on the article (admitted flagged, never refused).
describe("ingest — pdf reading order rebuilt from page geometry (ADR 0016)", () => {
  function articleOf(response: Awaited<ReturnType<typeof ingest>>) {
    if (!response.ok || !("article" in response)) {
      throw new Error(`expected ok:true article envelope, got ${JSON.stringify(response)}`);
    }
    return response.article;
  }
  const textOf = (block: Block): string =>
    "content" in block && Array.isArray(block.content)
      ? block.content.map((run) => ("text" in run ? run.text : "")).join("")
      : "";

  it("admits the two-column fixture, reading each column down before the next", async () => {
    const article = articleOf(await ingest({ pdf: fixtureB64("synthetic-two-column.pdf") }));
    const starts = article.blocks.map((block) => textOf(block).slice(0, 24));
    expect(starts).toEqual([
      "Columns divide a printed",
      "Magazines and journals u",
      "Screens inherited the co",
      "A repagination engine mu",
      "The detector compares te",
      "Detection happens before",
      "Refusal is honest failur",
      "The reader keeps a predi",
    ]);
    // Every page was confident: no reading-order note.
    expect(article.ingestionMeta?.readingOrderUncertainPages).toBeUndefined();
  });

  it("names the pages whose order is uncertain (text set over other text) on the article", async () => {
    const prose = (y: number) => [
      {
        x: 60,
        y,
        font: "F1" as const,
        size: 12,
        text: "Plain prose that reads from the top of the page.",
      },
      {
        x: 60,
        y: y - 16,
        font: "F1" as const,
        size: 12,
        text: "Its second line follows at an ordinary spacing.",
      },
      {
        x: 60,
        y: y - 32,
        font: "F1" as const,
        size: 12,
        text: "And a third line closes the opening paragraph.",
      },
    ];
    const pdf = serializePdf({
      pages: [
        buildContentStream(prose(740)),
        buildContentStream([
          ...prose(740),
          // A caption set over a headline — two lines of text in one place.
          { x: 60, y: 600, font: "F1", size: 12, text: "A headline set over a photograph" },
          { x: 64, y: 602, font: "F1", size: 12, text: "with a caption printed on top of it" },
        ]),
      ],
    });
    const article = articleOf(
      await ingest({ pdf: pdf.toString("base64"), filename: "overlap.pdf" }),
    );
    expect(article.ingestionMeta?.readingOrderUncertainPages).toEqual([2]);
  });
});
