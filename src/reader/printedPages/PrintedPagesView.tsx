// src/reader/printedPages/PrintedPagesView.tsx
// Issue #234 (ADR 0027, CONTEXT.md "Printed pages") — a PDF article's own
// pages, shown as they were laid out, beside its text and never in place of
// it. Not a reading mode: it replaces the reading surface while it is up,
// as the Correction view does, and declares what it supports — page turning
// (chevrons, arrow and Page keys, swipe), zoom, Contents jumps, and
// highlights. Read-aloud, block stepping and margin notes stay in the
// reading modes.
//
// Each page is pixels on a canvas (pdf.js, annotation layer disabled) under
// a transparent layer of the page's own words as plain React text, so the
// reader can select them. A selection becomes a highlight only when its
// words match the article's text exactly and once; a highlight is drawn
// only where its words occur exactly once on its page. Never approximately.
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { CanonicalArticle } from "../../content/types";
import { getKeptFile } from "../../persistence/keptFilesStore";
import { turnOnPrintedPages, type PrintedPagesOwner } from "../../persistence/printedPagesStore";
import { StatusRegion } from "../../ui/StatusRegion";
import { useHighlightOverlay } from "../annotations/HighlightOverlay";
import { resolvedSkips } from "../../annotations/skips";
import { keyIsTaken } from "../readerKeys";
import {
  blockAtOffset,
  blocksForPage,
  buildPageText,
  keptOnPage,
  matchSelection,
  offsetForPage,
  pageAtOffset,
  pageSpan,
  pieceRanges,
  placeOnPage,
  textIndexAt,
  textOfRange,
  type PageText,
} from "./placement";
import {
  openPrintedPdf,
  type DrawResult,
  type PrintedPageText,
  type PrintedPdf,
} from "./printedPdf";
import "./printedPages.css";

export const PRINTED_PAGES_SR_NOTE =
  "Printed pages show this PDF as it was laid out. The article reads in order in its text: press Printed pages in the reader bar to go back to it.";
export const PRINTED_PAGES_REFUSAL =
  "This passage can't be highlighted on the printed page. Highlight it in the text.";
export const PRINTED_PAGES_NO_FILE =
  "This PDF’s file did not come with it, so its printed pages can’t be shown here. Choose the PDF you added; it is checked against the fingerprint saved then. The text is all here.";
export const PRINTED_PAGES_NOT_SHOWN =
  "These printed pages could not be shown. The text is all here.";
export const PRINTED_PAGES_PAGE_NOT_DRAWN =
  "This page couldn’t be drawn on this device. You can still select its words, and the text is all here.";
export const PRINTED_PAGES_SOFT =
  "This page is drawn at lower detail at this zoom, to stay within this device’s memory. Zoom out for a sharper page.";
export const PRINTED_PAGES_NO_PAGE_EVIDENCE =
  "This article was added before Keepbook recorded which page its text is on, so printed pages open at the first page. Reprocessing it records the pages.";

/** What the reader is told about a page's drawing (issue #252). */
const DRAW_NOTES = {
  drawn: "",
  soft: PRINTED_PAGES_SOFT,
  failed: PRINTED_PAGES_PAGE_NOT_DRAWN,
} as const;

/** Zoom steps over the page fitted to the view. */
const ZOOMS = [1, 1.25, 1.5, 2, 3] as const;
/** A swipe: a mostly-horizontal touch move at least this far, in CSS px. */
const SWIPE_MIN = 60;

export interface PrintedPagesHandle {
  /** The text offset that stands for where the reader is: the entry
   * passage while they are still on its page, else the page's first
   * passage. */
  captureOffset(): number;
  /** Turn to the page holding a text offset (a Contents jump). */
  goToOffset(offset: number): void;
  /** Turn to a highlight's page; false when it is not shown on any. */
  goToHighlight(id: string): boolean;
}

export interface PrintedPagesViewProps {
  /** Whose kept file: the article, or its PDF book. */
  owner: PrintedPagesOwner;
  /** The article being read (corrections applied — highlights' text). */
  article: CanonicalArticle;
  /** The page each block of `article` starts on, or null without page
   * evidence. */
  pages: readonly number[] | null;
  /** A chapter of a PDF book shows only the pages its text spans. */
  chapter: boolean;
  /** The reading position carried in. */
  entryOffset: number;
  /** The reader turned to a new page: its offset is their place. */
  onPlaceChange?: (offset: number) => void;
  /** The highlights that can't be drawn on the printed page (null until
   * every page in range has been read). */
  onNotShownChange?: (ids: ReadonlySet<string> | null) => void;
  /** Calm announcements (page turns, refusals, saves). */
  announce: (message: string) => void;
}

/** Where a highlight is drawn: a page, and a range of its text. */
type Placement = { page: number; start: number; end: number };

type Load =
  | { kind: "loading" }
  | { kind: "no-file" }
  | { kind: "failed" }
  | { kind: "ready"; pdf: PrintedPdf };

export const PrintedPagesView = forwardRef<PrintedPagesHandle, PrintedPagesViewProps>(
  function PrintedPagesView(
    { owner, article, pages, chapter, entryOffset, onPlaceChange, onNotShownChange, announce },
    ref,
  ) {
    const ownerId = owner.kind === "article" ? owner.articleId : owner.bookId;
    const [load, setLoad] = useState<Load>({ kind: "loading" });
    const [reloads, setReloads] = useState(0);
    useEffect(() => {
      let live = true;
      let opened: PrintedPdf | null = null;
      setLoad({ kind: "loading" });
      void (async () => {
        try {
          const kept = await getKeptFile(ownerId);
          if (!live) return;
          if (kept === null) {
            setLoad({ kind: "no-file" });
            return;
          }
          // The Blob itself: pdf.js reads the parts it needs (issue #252).
          const pdf = await openPrintedPdf(kept.data, () => {
            if (live) setLoad({ kind: "failed" });
          });
          if (!live) {
            void pdf.destroy();
            return;
          }
          opened = pdf;
          setLoad({ kind: "ready", pdf });
        } catch {
          if (live) setLoad({ kind: "failed" });
        }
      })();
      return () => {
        live = false;
        if (opened) void opened.destroy();
      };
    }, [ownerId, reloads]);

    const pdf = load.kind === "ready" ? load.pdf : null;
    // The pages in range: a chapter's span, else the whole document.
    const range = useMemo(() => {
      if (!pdf) return null;
      const span = chapter && pages ? pageSpan(pages) : null;
      const first = Math.min(Math.max(1, span?.first ?? 1), pdf.numPages);
      const last = Math.min(Math.max(first, span?.last ?? pdf.numPages), pdf.numPages);
      return { first, last };
    }, [pdf, chapter, pages]);
    const entryPage = pages ? pageAtOffset(article, pages, entryOffset) : 1;
    const [page, setPage] = useState(entryPage);
    const clampedPage = range ? Math.min(Math.max(page, range.first), range.last) : page;

    // ── Every page's text (for placing highlights) ─────────────────────
    const [pageTexts, setPageTexts] = useState<{
      layout: Map<number, PrintedPageText>;
      text: Map<number, PageText>;
      complete: boolean;
    }>({ layout: new Map(), text: new Map(), complete: false });
    useEffect(() => {
      if (!pdf || !range) return;
      let live = true;
      void (async () => {
        const layout = new Map<number, PrintedPageText>();
        const text = new Map<number, PageText>();
        // The page the reader is on first, then the rest in order.
        const order = [clampedPage];
        for (let n = range.first; n <= range.last; n++) if (n !== clampedPage) order.push(n);
        for (const n of order) {
          try {
            const read = await pdf.text(n);
            if (!live) return;
            layout.set(n, read);
            text.set(n, buildPageText(read.pieces));
          } catch {
            // A page whose text can't be read holds no highlights.
          }
          if (n === clampedPage && live) {
            setPageTexts({ layout: new Map(layout), text: new Map(text), complete: false });
          }
        }
        if (live) setPageTexts({ layout, text, complete: true });
      })();
      return () => {
        live = false;
      };
      // Read once per document and range; turning pages never re-reads.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pdf, range]);

    // ── Highlights on the printed page ───────────────────────────────
    const overlay = useHighlightOverlay();
    const textByPage = pageTexts.text;
    const placements = useMemo(() => {
      const placed = new Map<string, Placement>();
      const notShown = new Set<string>();
      for (const h of overlay.highlights) {
        const position = h.resolvedPosition;
        if (!position || h.status === "ambiguous" || h.status === "orphan" || !pages) {
          notShown.add(h.record.id);
          continue;
        }
        const startPage = pages[blockAtOffset(article, position.start)];
        const where =
          startPage === undefined
            ? null
            : placeOnPage(
                textByPage,
                startPage,
                textOfRange(article, position.start, position.end),
              );
        if (where) placed.set(h.record.id, where);
        else notShown.add(h.record.id);
      }
      return { placed, notShown };
    }, [overlay.highlights, pages, article, textByPage]);
    useEffect(() => {
      onNotShownChange?.(pageTexts.complete ? placements.notShown : null);
    }, [onNotShownChange, pageTexts.complete, placements.notShown]);
    useEffect(() => () => onNotShownChange?.(null), [onNotShownChange]);

    // ── Fitting and zoom ─────────────────────────────────────────────
    const stageRef = useRef<HTMLDivElement>(null);
    const [stage, setStage] = useState<{ width: number; height: number } | null>(null);
    useLayoutEffect(() => {
      const el = stageRef.current;
      if (!el) return;
      const measure = () => setStage({ width: el.clientWidth, height: el.clientHeight });
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }, [load.kind]);
    const [zoomStep, setZoomStep] = useState(0);
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    useEffect(() => {
      if (!pdf) return;
      let live = true;
      void pdf.size(clampedPage).then(
        (next) => live && setSize(next),
        () => undefined,
      );
      return () => {
        live = false;
      };
    }, [pdf, clampedPage]);
    const scale =
      size && stage && size.width > 0 && size.height > 0
        ? Math.min(stage.width / size.width, stage.height / size.height) * ZOOMS[zoomStep]!
        : null;

    // ── Drawing ──────────────────────────────────────────────────────
    // Issue #252: a page that can't be drawn, or is drawn soft to stay in
    // the pixel budget, says so in place; the other pages carry on.
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const drawnCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const [drawOutcome, setDrawOutcome] = useState<{
      page: number;
      result: Exclude<DrawResult, "replaced"> | "failed";
    } | null>(null);
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!pdf || !canvas || scale === null) return;
      drawnCanvasRef.current = canvas;
      let live = true;
      pdf.draw(clampedPage, canvas, scale).then(
        (result) => {
          // A replaced draw says nothing: the draw that replaced it will.
          if (live && result !== "replaced") setDrawOutcome({ page: clampedPage, result });
        },
        () => {
          if (live) setDrawOutcome({ page: clampedPage, result: "failed" });
        },
      );
      return () => {
        live = false;
      };
    }, [pdf, clampedPage, scale]);
    // Closing printed pages gives the canvas's pixels back at once, rather
    // than whenever the browser collects it (iOS Safari counts them).
    useEffect(
      () => () => {
        const canvas = drawnCanvasRef.current;
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      },
      [],
    );
    // An outcome belongs to its page: turning away clears its note.
    const drawNote = pdf && drawOutcome?.page === clampedPage ? DRAW_NOTES[drawOutcome.result] : "";

    // ── Turning pages ────────────────────────────────────────────────
    const turnTo = useCallback(
      (next: number) => {
        if (!range) return;
        const target = Math.min(Math.max(next, range.first), range.last);
        if (target === clampedPage) return;
        setPage(target);
        setNotice("");
        announce(`Page ${target} of ${pdf?.numPages ?? target}.`);
        if (pages) onPlaceChange?.(offsetForPage(article, pages, target));
      },
      [range, clampedPage, announce, pdf, pages, onPlaceChange, article],
    );
    const turnRef = useRef(turnTo);
    turnRef.current = turnTo;
    const pageRef = useRef(clampedPage);
    pageRef.current = clampedPage;

    useImperativeHandle(
      ref,
      () => ({
        captureOffset() {
          if (!pages || pageRef.current === entryPage) return entryOffset;
          return offsetForPage(article, pages, pageRef.current);
        },
        goToOffset(offset) {
          if (pages) turnRef.current(pageAtOffset(article, pages, offset));
        },
        goToHighlight(id) {
          const where = placements.placed.get(id);
          if (!where) return false;
          turnRef.current(where.page);
          return true;
        },
      }),
      [pages, entryPage, entryOffset, article, placements],
    );

    // ── Highlighting a selection ─────────────────────────────────────
    const textLayerRef = useRef<HTMLDivElement>(null);
    // The visible line for a refused highlight (announced as it appears).
    const [notice, setNotice] = useState("");
    const highlightSelection = useCallback(async () => {
      const selection = window.getSelection();
      const layer = textLayerRef.current;
      const text = pageTexts.text.get(clampedPage);
      if (!selection || selection.isCollapsed || !layer || !text || !pages) {
        setNotice("Select words on the page to highlight them.");
        return;
      }
      const start = pointInPage(layer, selection.getRangeAt(0), "start");
      const end = pointInPage(layer, selection.getRangeAt(0), "end");
      const target =
        start && end
          ? matchSelection(
              article,
              blocksForPage(pages, clampedPage),
              text.text.slice(
                textIndexAt(text, start.piece, start.char),
                textIndexAt(text, end.piece, end.char),
              ),
            )
          : null;
      if (!target) {
        setNotice(PRINTED_PAGES_REFUSAL);
        return;
      }
      setNotice("");
      const result = await overlay.createHighlightAt(target);
      if (result.ok) selection.removeAllRanges();
    }, [pageTexts.text, clampedPage, pages, article, overlay]);
    const highlightRef = useRef(highlightSelection);
    highlightRef.current = highlightSelection;

    useEffect(() => {
      const onKey = (event: KeyboardEvent) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (keyIsTaken(event)) return;
        if (document.querySelector("dialog[open]")) return;
        const key = event.key;
        if (key === "ArrowRight" || key === "PageDown") {
          event.preventDefault();
          turnRef.current(pageRef.current + 1);
        } else if (key === "ArrowLeft" || key === "PageUp") {
          event.preventDefault();
          turnRef.current(pageRef.current - 1);
        } else if (key === "h" || key === "H") {
          event.preventDefault();
          void highlightRef.current();
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, []);

    const swipeRef = useRef<{ x: number; y: number; id: number } | null>(null);

    // ── The text layer: plain spans, stretched to the drawn words ────
    const layout = pageTexts.layout.get(clampedPage) ?? null;
    const pageText = pageTexts.text.get(clampedPage) ?? null;
    const marksByPiece = useMemo(() => {
      const out = new Map<number, { start: number; end: number; id: string; color: string }[]>();
      if (!pageText) return out;
      for (const h of overlay.highlights) {
        const where = placements.placed.get(h.record.id);
        if (!where || where.page !== clampedPage) continue;
        // Skipped sections stay unfilled here too (skips.ts).
        const kept =
          article && h.resolvedPosition
            ? keptOnPage(pageText, where, article, h.resolvedPosition, resolvedSkips(h))
            : [where];
        for (const span of kept) {
          for (const [piece, ranges] of pieceRanges(pageText, span.start, span.end)) {
            const list = out.get(piece) ?? [];
            for (const [start, end] of ranges) {
              list.push({ start, end, id: h.record.id, color: h.record.color ?? "default" });
            }
            out.set(piece, list);
          }
        }
      }
      return out;
    }, [pageText, overlay.highlights, placements.placed, clampedPage, article]);
    useLayoutEffect(() => {
      const layer = textLayerRef.current;
      if (!layer || !layout || scale === null) return;
      for (const span of layer.querySelectorAll<HTMLElement>("[data-piece]")) {
        const piece = layout.pieces[Number(span.dataset.piece)];
        if (!piece) continue;
        span.style.transform = "";
        const natural = span.getBoundingClientRect().width;
        if (natural > 0) span.style.transform = `scaleX(${(piece.width * scale) / natural})`;
      }
    }, [layout, scale, marksByPiece]);

    if (load.kind === "no-file") {
      return (
        <section className="printed-pages" aria-label="Printed pages">
          <MissingFile
            owner={owner}
            onAdded={() => {
              announce("Printed pages are back.");
              setReloads((n) => n + 1);
            }}
          />
        </section>
      );
    }

    const total = pdf?.numPages ?? 0;
    return (
      <section className="printed-pages" aria-label="Printed pages">
        <p className="visually-hidden">{PRINTED_PAGES_SR_NOTE}</p>
        {load.kind === "failed" && <p className="printed-pages-note">{PRINTED_PAGES_NOT_SHOWN}</p>}
        {pages === null && load.kind === "ready" && (
          <p className="printed-pages-note">{PRINTED_PAGES_NO_PAGE_EVIDENCE}</p>
        )}
        <div className="printed-pages-controls">
          <button
            type="button"
            className="btn btn-icon printed-pages-previous"
            aria-label="Previous page"
            disabled={!range || clampedPage <= range.first}
            onClick={() => turnTo(clampedPage - 1)}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <p className="printed-pages-count" aria-live="off">
            {pdf ? `Page ${clampedPage} of ${total}` : "Opening printed pages…"}
          </p>
          <button
            type="button"
            className="btn btn-icon printed-pages-next"
            aria-label="Next page"
            disabled={!range || clampedPage >= range.last}
            onClick={() => turnTo(clampedPage + 1)}
          >
            <span aria-hidden="true">›</span>
          </button>
          <button
            type="button"
            className="btn btn-quiet printed-pages-zoom-out"
            disabled={zoomStep === 0}
            onClick={() => setZoomStep((step) => Math.max(0, step - 1))}
          >
            Zoom out
          </button>
          <button
            type="button"
            className="btn btn-quiet printed-pages-zoom-in"
            disabled={zoomStep === ZOOMS.length - 1}
            onClick={() => setZoomStep((step) => Math.min(ZOOMS.length - 1, step + 1))}
          >
            Zoom in
          </button>
          <button
            type="button"
            className="btn btn-quiet printed-pages-highlight"
            aria-keyshortcuts="H"
            disabled={!pageText}
            // Keep the selection on the page while the button is pressed.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void highlightSelection()}
          >
            Highlight
          </button>
        </div>
        <StatusRegion className="printed-pages-notice">{notice}</StatusRegion>
        <StatusRegion className="printed-pages-notice printed-pages-draw-note">
          {drawNote}
        </StatusRegion>
        <div
          ref={stageRef}
          className="printed-pages-stage"
          data-zoomed={zoomStep > 0 ? "true" : undefined}
          onPointerDown={(event) => {
            if (event.pointerType !== "touch" || zoomStep > 0) return;
            swipeRef.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
          }}
          onPointerUp={(event) => {
            const start = swipeRef.current;
            swipeRef.current = null;
            if (!start || start.id !== event.pointerId) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 2) return;
            turnTo(clampedPage + (dx < 0 ? 1 : -1));
          }}
          onPointerCancel={() => {
            swipeRef.current = null;
          }}
        >
          {pdf && size && scale !== null && (
            <div
              className="printed-pages-page"
              aria-hidden="true"
              style={{ width: size.width * scale, height: size.height * scale }}
            >
              <canvas
                ref={canvasRef}
                className="printed-pages-canvas"
                style={{ width: size.width * scale, height: size.height * scale }}
              />
              <div ref={textLayerRef} className="printed-pages-text">
                {layout?.pieces.map((piece, i) => (
                  <span
                    key={i}
                    data-piece={i}
                    style={{
                      left: piece.left * scale,
                      top: piece.top * scale,
                      fontSize: piece.height * scale,
                    }}
                  >
                    {withMarks(piece.str, marksByPiece.get(i))}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  },
);

/** A piece's text with its highlighted characters wrapped in <mark>. */
function withMarks(
  str: string,
  marks: readonly { start: number; end: number; id: string; color: string }[] | undefined,
): ReactNode {
  if (!marks || marks.length === 0) return str;
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let at = 0;
  for (const mark of sorted) {
    if (mark.start > at) out.push(str.slice(at, mark.start));
    out.push(
      <mark
        key={`${mark.id}-${mark.start}`}
        className={`printed-pages-mark color-${mark.color}`}
        data-highlight-id={mark.id}
      >
        {str.slice(Math.max(at, mark.start), mark.end)}
      </mark>,
    );
    at = Math.max(at, mark.end);
  }
  if (at < str.length) out.push(str.slice(at));
  return out;
}

/** A selection boundary as (piece, character) in the text layer, or null
 * when it lies outside the page's words. */
function pointInPage(
  layer: HTMLElement,
  range: Range,
  edge: "start" | "end",
): { piece: number; char: number } | null {
  const node = edge === "start" ? range.startContainer : range.endContainer;
  const offset = edge === "start" ? range.startOffset : range.endOffset;
  if (!layer.contains(node)) return null;
  const element = node instanceof Element ? node : node.parentElement;
  const span = element?.closest<HTMLElement>("[data-piece]");
  if (!span || !layer.contains(span)) {
    // A boundary between spans: the nearest piece after it (start) or
    // before it (end).
    const spans = Array.from(layer.querySelectorAll<HTMLElement>("[data-piece]"));
    const point = document.createRange();
    point.setStart(node, offset);
    const index = spans.findIndex(
      (s) => point.comparePoint(s, 0) > 0 || (point.comparePoint(s, 0) === 0 && edge === "start"),
    );
    if (edge === "start") {
      const next = spans[index === -1 ? spans.length : index];
      return next ? { piece: Number(next.dataset.piece), char: 0 } : null;
    }
    const previous = spans[(index === -1 ? spans.length : index) - 1];
    return previous
      ? { piece: Number(previous.dataset.piece), char: previous.textContent?.length ?? 0 }
      : null;
  }
  const before = document.createRange();
  before.setStart(span, 0);
  before.setEnd(node, offset);
  return { piece: Number(span.dataset.piece), char: before.toString().length };
}

/** The file didn't come with the article: say so and ask for it. */
function MissingFile({ owner, onAdded }: { owner: PrintedPagesOwner; onAdded: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="printed-pages-missing">
      <p>{PRINTED_PAGES_NO_FILE}</p>
      <label htmlFor="printed-pages-file">PDF file</label>
      <input
        id="printed-pages-file"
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
        onClick={() => {
          if (!file) return;
          setBusy(true);
          void (async () => {
            const result = await turnOnPrintedPages(
              owner,
              new Uint8Array(await file.arrayBuffer()),
            );
            setBusy(false);
            if (result.ok) onAdded();
            else setError(result.message);
          })();
        }}
      >
        {busy ? "Checking file…" : "Use this file"}
      </button>
      <StatusRegion>{error}</StatusRegion>
    </div>
  );
}
