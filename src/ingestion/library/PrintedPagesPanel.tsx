// src/ingestion/library/PrintedPagesPanel.tsx
// Issue #234 (ADR 0027) — turning Printed pages on and off from Reading
// details, for a standalone PDF article or a PDF book.
//
//   - Off: the reader chooses the PDF they added (checked against the
//     fingerprint saved then, as reprocessing does) to turn them on.
//   - On, with the file: turning them off deletes the kept PDF; the text
//     stays.
//   - On, without the file (it arrived by import without one): says so and
//     asks for the file, rather than silently dropping the view.
import { useEffect, useId, useState } from "react";
import type { Book, CanonicalArticle } from "../../content/schema";
import { getKeptFile } from "../../persistence/keptFilesStore";
import {
  turnOffPrintedPages,
  turnOnPrintedPages,
  type PrintedPagesOwner,
} from "../../persistence/printedPagesStore";
import { StatusRegion } from "../../ui/StatusRegion";
import "./pdfRepair.css";

export const PRINTED_PAGES_OFF_COPY =
  "Printed pages show this PDF’s own pages beside its text. Keepbook keeps the PDF only while they are on. Choose the PDF you added; it is checked against the fingerprint saved then.";
export const PRINTED_PAGES_ON_COPY =
  "Printed pages are on. Keepbook keeps this PDF to show its pages. Turning them off deletes the kept PDF; the text stays.";
export const PRINTED_PAGES_MISSING_FILE_COPY =
  "Printed pages are on, but this PDF’s file did not come with it. Choose the PDF you added to see its pages; it is checked against the fingerprint saved then.";

export function PrintedPagesPanel({
  target,
  onSaved,
  onBusy,
}: {
  target: { article: CanonicalArticle } | { book: Book };
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const inputId = useId();
  const record = "article" in target ? target.article : target.book;
  const owner: PrintedPagesOwner =
    "article" in target
      ? { kind: "article", articleId: target.article.id }
      : { kind: "book", bookId: target.book.id };
  const on = record.printedPages === true;
  // Whether the kept file is here: null until read.
  const [hasFile, setHasFile] = useState<boolean | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!on) return;
    let live = true;
    void getKeptFile(record.id).then((kept) => {
      if (live) setHasFile(kept !== null);
    });
    return () => {
      live = false;
    };
  }, [on, record.id]);

  async function run(action: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      const result = await action();
      if (result.ok) onSaved();
      else setError(result.message);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  const asksForFile = !on || hasFile === false;
  return (
    <details className="pdf-repair-panel printed-pages-panel">
      <summary>Printed pages</summary>
      <p>
        {!on
          ? PRINTED_PAGES_OFF_COPY
          : hasFile === false
            ? PRINTED_PAGES_MISSING_FILE_COPY
            : PRINTED_PAGES_ON_COPY}
      </p>
      {asksForFile && (
        <>
          <label htmlFor={inputId}>PDF file</label>
          <input
            id={inputId}
            type="file"
            accept=".pdf,application/pdf"
            disabled={busy}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setError("");
            }}
          />
          <button
            type="button"
            className="btn btn-quiet"
            disabled={busy || file === null}
            onClick={() =>
              void run(async () =>
                turnOnPrintedPages(owner, new Uint8Array(await file!.arrayBuffer())),
              )
            }
          >
            {busy ? "Checking file…" : on ? "Use this file" : "Turn on printed pages"}
          </button>
        </>
      )}
      {on && hasFile !== null && (
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => void run(() => turnOffPrintedPages(owner))}
        >
          Turn off printed pages
        </button>
      )}
      <StatusRegion>{error}</StatusRegion>
    </details>
  );
}
