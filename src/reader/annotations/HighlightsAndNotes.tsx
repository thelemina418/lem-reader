// src/reader/annotations/HighlightsAndNotes.tsx
// Highlights and notes (CONTEXT.md; ADR 0025): one reading's annotations,
// read alongside the reading.
//
// Two placements, one body:
//   - DOCKED — where the inline-end margin band has room, a non-modal,
//     flat labelled region (role complementary) sitting in the band margin
//     notes use, standing in for them. The reading never moves and nothing
//     repaginates. Whether it sits open is a device setting; when the band
//     gets too narrow it leaves quietly and returns with the room.
//   - SHEET — where the band is too narrow, the native modal <dialog> over
//     the reading (focus trap, Escape, inert backdrop), opened only when the
//     reader asks.
//
// The body is the Notebook's vocabulary scoped to this reading: search over
// quotes, notes and annotation tags; the All / Highlights / Article notes
// type filter; annotation-tag chips; and a "Couldn't place" chip only when
// some highlight couldn't be relocated. Entries run in reading order, article
// notes grouped ahead (they have no passage). The entries on the reader's
// page are marked, and a "You are here" divider sits at the reading position.
//
// Rows: the quote painted in its highlight's tint, the note, the annotation
// tags. Activating a row brings the passage into view (docked: focus stays
// in the list, so arrows study entry after entry; sheet: the sheet closes and
// focus lands on the highlight). One secondary action — Open — opens the
// annotation panel, which (docked) opens within the entry and holds Delete.
//
// Pitfall 8: every quote, note and tag renders as React text. NEVER raw HTML.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { ArticleNote } from "../../persistence/articleNotesStore";
import { hasNoteContent } from "../../annotations/noteText";
import { customHighlightTint, type HighlightTintBases } from "../../settings/highlightTint";
import { ActionButton } from "../../ui/ActionButton";
import { StatusRegion } from "../../ui/StatusRegion";
import {
  CloseIcon,
  DownloadIcon,
  EditIcon,
  ReviewListIcon,
  SearchIcon,
  TrashIcon,
} from "../../ui/icons";
import { effectiveZoom } from "./anchorPosition";
import { ArticleNotes } from "./ArticleNotes";
import { useHighlightOverlay } from "./HighlightOverlay";
import type { ResolvedHighlight } from "./useAnnotationState";
import {
  collectTags,
  entryMatches,
  filtersActive,
  matchRuns,
  NO_FILTERS,
  quoteDisplay,
  youAreHereIndex,
  type DockBand,
  type EntryFilters,
  type EntryType,
} from "./highlightsAndNotesModel";

const ARIA_EXCERPT_CHARS = 60;

const DOCKED_SELECTOR = ".hn-panel[data-placement='docked']";

/** ADR 0025 — the highlight's entry rect inside the DOCKED panel (visual
 *  px), scrolled into the list's view first, so the annotation panel can open
 *  within it. Null when the panel isn't docked or lists no such entry. */
export function dockedEntryRectFor(
  highlightId: string,
): { left: number; top: number; width: number } | null {
  const panel = document.querySelector<HTMLElement>(DOCKED_SELECTOR);
  if (!panel) return null;
  const entry = Array.from(panel.querySelectorAll<HTMLElement>(".hn-entry")).find(
    (el) => el.dataset.highlightId === highlightId,
  );
  if (!entry) return null;
  const list = panel.querySelector<HTMLElement>(".hn-scroll");
  if (list) {
    const listRect = list.getBoundingClientRect();
    const rect = entry.getBoundingClientRect();
    if (rect.top < listRect.top || rect.bottom > listRect.bottom) {
      list.scrollTop += rect.top - listRect.top - listRect.height / 4;
    }
  }
  const panelRect = panel.getBoundingClientRect();
  const rect = entry.getBoundingClientRect();
  return { left: panelRect.left, top: rect.top, width: panelRect.width };
}

/** Whether focus is inside the docked panel. */
export function focusInDockedPanel(): boolean {
  return document.activeElement?.closest(DOCKED_SELECTOR) != null;
}

/** Move focus into the docked panel: the current entry, else the first entry
 *  on the reader's page, else the search field. False when not docked. */
export function focusDockedPanel(): boolean {
  const panel = document.querySelector<HTMLElement>(DOCKED_SELECTOR);
  if (!panel) return false;
  const target =
    panel.querySelector<HTMLElement>(".hn-entry[aria-current='true'] .hn-jump:not(:disabled)") ??
    panel.querySelector<HTMLElement>(".hn-entry[data-on-page] .hn-jump:not(:disabled)") ??
    panel.querySelector<HTMLElement>(".hn-search-input");
  target?.focus({ preventScroll: false });
  return target != null;
}

export interface HighlightsAndNotesProps {
  articleId: string;
  /** "docked" sits in the margin band; "sheet" is the modal dialog. */
  placement: "docked" | "sheet";
  /** Whether it shows at all (the sheet's open state; docked: dock on). */
  open: boolean;
  /** The docked panel's band (visual px). Required when docked. */
  band: DockBand | null;
  /** The highlight the reader last moved to (row activation or stepping). */
  currentId: string | null;
  /** The reader's position (canonical offset), read on every refresh. */
  getReadingOffset: () => number;
  /** The highlight tint bases for custom colours (the active theme's). */
  tintBases?: HighlightTintBases;
  onClose: () => void;
  /** Bring a highlight's passage into view. */
  onLocate: (highlightId: string) => void;
  /** Open the annotation panel on a highlight. */
  onOpen: (highlightId: string) => void;
  /** Copy a highlight's passage as plain text (C on a focused entry). */
  onCopy: (highlightId: string) => void;
  /** Delete a highlight with the proportional rule: the button on one that
   *  couldn't be placed (the annotation panel can't open on it), and D or
   *  Delete on any focused entry. */
  onDelete: (highlightId: string) => void;
  /** Highlight stepping from inside the panel ([ and ]). */
  onStep: (direction: "next" | "previous") => void;
  onExportHighlights: () => void;
  exportingHighlights: boolean;
  /** This reading in the Notebook. */
  notebookHref?: string;
  /** Issue #234 (ADR 0027) — while Printed pages are up: the highlights
   * that can't be drawn on the printed page, each listed as not shown
   * there (null otherwise, or until every page has been read). */
  notShownOnPrintedPage?: ReadonlySet<string> | null;
}

/** Issue #234 (ADR 0027) — a highlight Printed pages can't draw exactly. */
export const NOT_SHOWN_ON_PRINTED_PAGE = "Not shown on the printed page";

function startOf(h: ResolvedHighlight): number | null {
  if (h.status === "ambiguous" || h.status === "orphan") return null;
  return h.resolvedPosition?.start ?? h.record.position.start ?? null;
}

function isUnplaced(h: ResolvedHighlight): boolean {
  return h.status === "ambiguous" || h.status === "orphan";
}

/** Visible marks on the reading surface: the measurement clone never counts. */
function onPageHighlightIds(): Set<string> {
  const ids = new Set<string>();
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const column = (() => {
    for (const body of document.querySelectorAll<HTMLElement>(".article-body")) {
      if (!body.closest(".article-body-measurement")) return body.getBoundingClientRect();
    }
    return null;
  })();
  if (column === null) return ids;
  const top = Math.max(column.top, 0);
  const bottom = Math.min(column.bottom, vh);
  for (const mark of document.querySelectorAll<HTMLElement>("mark.highlight[data-highlight-id]")) {
    if (mark.closest(".article-body-measurement")) continue;
    const id = mark.dataset.highlightId;
    if (!id || ids.has(id)) continue;
    for (const line of mark.getClientRects()) {
      if (line.height > 0 && line.bottom > top && line.top < bottom) {
        ids.add(id);
        break;
      }
    }
  }
  return ids;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** The entries on the reader's page and the reading offset, refreshed on
 *  page turns, scrolling, resizing and reflow (one rAF-coalesced pass). */
function useReadingPlace(active: boolean, getReadingOffset: () => number) {
  const [place, setPlace] = useState<{ onPage: Set<string>; offset: number }>(() => ({
    onPage: new Set(),
    offset: 0,
  }));
  const readRef = useRef(getReadingOffset);
  readRef.current = getReadingOffset;
  useEffect(() => {
    if (!active) return;
    let frame: number | null = null;
    const refresh = () => {
      frame = null;
      const onPage = onPageHighlightIds();
      const offset = readRef.current();
      setPlace((prev) =>
        prev.offset === offset && sameSet(prev.onPage, onPage) ? prev : { onPage, offset },
      );
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(refresh);
    };
    refresh();
    const vv = window.visualViewport;
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    vv?.addEventListener("resize", schedule);
    const main = document.getElementById("main") ?? document.body;
    const mutations = new MutationObserver((records) => {
      // The panel's own rendering never moves the reading.
      if (records.every((r) => (r.target as Element).closest?.(".hn-panel"))) return;
      schedule();
    });
    mutations.observe(main, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      vv?.removeEventListener("resize", schedule);
      mutations.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [active]);
  return place;
}

function Runs({ text, query }: { text: string; query: string }) {
  return (
    <>
      {matchRuns(text, query).map((run, i) =>
        run.match ? (
          <mark key={i} className="hn-match">
            {run.text}
          </mark>
        ) : (
          run.text
        ),
      )}
    </>
  );
}

interface EntryProps {
  highlight: ResolvedHighlight;
  /** "You are here" sits just before (or, for the last entry, after) it. */
  here: "before" | "after" | null;
  query: string;
  current: boolean;
  onPage: boolean;
  /** Issue #234 — Printed pages are up and this highlight isn't drawn. */
  notShownOnPrintedPage: boolean;
  expanded: boolean;
  forceExpanded: boolean;
  tintBases?: HighlightTintBases;
  onToggleExpanded: (id: string) => void;
  actionsRef: React.RefObject<{
    onLocate: (id: string) => void;
    onOpen: (id: string) => void;
    onDelete: (id: string) => void;
  }>;
}

const Entry = memo(function Entry({
  highlight: h,
  here,
  query,
  current,
  onPage,
  notShownOnPrintedPage,
  expanded,
  forceExpanded,
  tintBases,
  onToggleExpanded,
  actionsRef,
}: EntryProps) {
  const id = h.record.id;
  const quote = quoteDisplay(h.record.quote.exact);
  const noteText = h.note?.text ?? "";
  const hasNote = hasNoteContent(noteText);
  const tags = h.record.tags ?? [];
  const unplaced = isUnplaced(h);
  const tint = customHighlightTint(h.record.customColor, tintBases);
  const color = h.record.color ?? "default";
  const ariaQuote =
    quote.length > ARIA_EXCERPT_CHARS ? `${quote.slice(0, ARIA_EXCERPT_CHARS)}…` : quote;
  const ariaLabel = unplaced
    ? `${ariaQuote}. This highlight can't be located, so going to it is disabled.`
    : `Go to highlight: ${ariaQuote}${hasNote ? `; note: ${noteText.trim().slice(0, ARIA_EXCERPT_CHARS)}` : ""}${
        tags.length > 0 ? `; tags: ${tags.join(", ")}` : ""
      }${onPage ? "; on this page" : ""}${notShownOnPrintedPage ? `; ${NOT_SHOWN_ON_PRINTED_PAGE.toLowerCase()}` : ""}`;
  const open = expanded || forceExpanded;
  return (
    <li
      className="hn-entry drawer-item"
      data-highlight-id={id}
      data-on-page={onPage ? "" : undefined}
      data-expanded={open ? "" : undefined}
      aria-current={current ? "true" : undefined}
      data-here={here ?? undefined}
    >
      {here === "before" && <HereDivider />}
      <div className="hn-entry-body">
        <button
          type="button"
          className="hn-jump drawer-entry"
          aria-label={ariaLabel}
          disabled={unplaced}
          onClick={(event) => {
            // WebKit does not focus a button on a mouse click; focus stays in
            // the list either way (ADR 0025), so arrows continue from here.
            event.currentTarget.focus({ preventScroll: true });
            if (!unplaced) actionsRef.current.onLocate(id);
          }}
        >
          <span className="hn-quote hn-clamp" data-lines="3">
            <span
              className={`hn-quote-mark${tint === undefined ? ` hn-tint-${color}` : ""}`}
              style={tint !== undefined ? { backgroundColor: tint } : undefined}
            >
              <Runs text={quote} query={query} />
            </span>
          </span>
          {unplaced && (
            <span className="hn-flag">
              {h.status === "ambiguous"
                ? "Couldn't find a unique match. The passage may have changed."
                : "Couldn't relocate this highlight. The passage may have changed."}
            </span>
          )}
          {!unplaced && notShownOnPrintedPage && (
            <span className="hn-flag">{NOT_SHOWN_ON_PRINTED_PAGE}.</span>
          )}
          {hasNote && (
            <span className="hn-note hn-clamp" data-lines="4">
              <Runs text={noteText.trim()} query={query} />
            </span>
          )}
          {tags.length > 0 && (
            <span className="hn-tags">
              {tags.map((tag) => (
                <span key={tag} className="hn-tag">
                  <Runs text={tag} query={query} />
                </span>
              ))}
            </span>
          )}
        </button>
        <div className="hn-entry-foot">
          {onPage && (
            <span className="hn-on-page" aria-hidden="true">
              On this page
            </span>
          )}
          {!forceExpanded && (
            <button
              type="button"
              className="hn-more"
              aria-expanded={open}
              hidden
              onClick={() => onToggleExpanded(id)}
            >
              {open ? "Show less" : "Show all"}
            </button>
          )}
          {unplaced ? (
            <ActionButton
              label={`Delete highlight: ${ariaQuote}`}
              text="Delete"
              icon={<TrashIcon />}
              align="end"
              className="hn-action drawer-entry-action drawer-entry-action-delete"
              onActivate={(event) => {
                event.currentTarget.focus();
                actionsRef.current.onDelete(id);
              }}
            />
          ) : (
            <ActionButton
              label={`Open highlight: ${ariaQuote}`}
              text="Open"
              icon={<EditIcon />}
              align="end"
              className="hn-action hn-open"
              onActivate={(event) => {
                // Safari pointer clicks do not focus buttons: capture it so the
                // annotation panel returns here when it closes.
                event.currentTarget.focus();
                actionsRef.current.onOpen(id);
              }}
            />
          )}
        </div>
      </div>
      {here === "after" && <HereDivider />}
    </li>
  );
});

const TYPE_OPTIONS: ReadonlyArray<{ value: EntryType; label: string }> = [
  { value: "all", label: "All" },
  { value: "highlights", label: "Highlights" },
  { value: "article-notes", label: "Article notes" },
];

export function HighlightsAndNotes(props: HighlightsAndNotesProps): React.ReactElement | null {
  const {
    articleId,
    placement,
    open,
    band,
    currentId,
    getReadingOffset,
    tintBases,
    onClose,
    onLocate,
    onOpen,
    onCopy,
    onDelete,
    onStep,
    onExportHighlights,
    exportingHighlights,
    notebookHref,
    notShownOnPrintedPage = null,
  } = props;
  const docked = placement === "docked";
  const visible = open && (!docked || band !== null);

  // Search and filters last while the reader stays in this reading (the
  // host keys the component by article, so a new reading starts fresh).
  const [filters, setFilters] = useState<EntryFilters>(NO_FILTERS);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [articleNotes, setArticleNotes] = useState<readonly ArticleNote[]>([]);
  const [editingArticleNote, setEditingArticleNote] = useState(false);

  const { highlights } = useHighlightOverlay();
  const actionsRef = useRef({ onLocate, onOpen, onDelete });
  useLayoutEffect(() => {
    actionsRef.current = { onLocate, onOpen, onDelete };
  });

  // Reading order: placed highlights by start offset; unplaced ones after
  // them (their stored hint can't be trusted for order).
  const sorted = useMemo(
    () =>
      [...highlights].sort((a, b) => {
        const as = startOf(a) ?? Number.MAX_SAFE_INTEGER;
        const bs = startOf(b) ?? Number.MAX_SAFE_INTEGER;
        return as - bs || a.record.id.localeCompare(b.record.id);
      }),
    [highlights],
  );
  const unplacedCount = useMemo(() => sorted.filter(isUnplaced).length, [sorted]);
  const tags = useMemo(
    () =>
      collectTags([
        ...sorted.map((h) => ({ tags: h.record.tags ?? [] })),
        ...articleNotes.map((n) => ({ tags: n.tags ?? [] })),
      ]),
    [sorted, articleNotes],
  );
  const shown = useMemo(
    () =>
      sorted.filter((h) =>
        entryMatches(
          {
            kind: "highlight",
            quote: quoteDisplay(h.record.quote.exact),
            note: h.note?.text ?? "",
            tags: h.record.tags ?? [],
            unplaced: isUnplaced(h),
          },
          filters,
        ),
      ),
    [sorted, filters],
  );
  // A tag that left the reading (its last highlight retagged) stops filtering.
  useEffect(() => {
    if (filters.tag !== null && !tags.some((t) => t.toLowerCase() === filters.tag!.toLowerCase())) {
      setFilters((f) => ({ ...f, tag: null }));
    }
    if (filters.unplacedOnly && unplacedCount === 0) {
      setFilters((f) => ({ ...f, unplacedOnly: false }));
    }
  }, [tags, filters.tag, filters.unplacedOnly, unplacedCount]);

  const place = useReadingPlace(visible, getReadingOffset);
  const searching = filters.query.trim().length > 0;
  const filtering = filtersActive(filters);
  // "You are here" only where the list is the reading in order: not while a
  // search or filter has thinned it out.
  const hereIndex = useMemo(
    () => (filtering ? -1 : youAreHereIndex(shown.map(startOf), place.offset)),
    [filtering, shown, place.offset],
  );
  const total = sorted.length + articleNotes.length;
  const showHighlights = filters.type !== "article-notes";
  const showArticleNotes = filters.type !== "highlights" && !filters.unplacedOnly;

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ── The sheet: native modal <dialog> ─────────────────────────────────────
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const restoreFocusAfterClose = useCallback(() => {
    // Two frames put this restore after macOS WebKit's own late post-close
    // restore; it only RECOVERS focus (dropped to <body> or still inside),
    // never stealing a focus handed to the highlight by a jump.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const dlg = dialogRef.current;
        if (dlg?.open) return;
        const active = document.activeElement;
        const lost = !active || active === document.body || !!dlg?.contains(active);
        if (lost) triggerRef.current?.focus();
      });
    });
  }, []);
  useEffect(() => {
    if (docked) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal();
      // WebKit does not auto-focus a modal dialog's controls.
      dlg.querySelector<HTMLElement>(".hn-search-input, .hn-close")?.focus();
    } else if (!open && dlg.open) {
      dlg.close();
      restoreFocusAfterClose();
    }
  }, [open, docked, restoreFocusAfterClose]);
  useEffect(() => {
    if (docked) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleClose = () => {
      onClose();
      restoreFocusAfterClose();
    };
    const handleScrim = (e: MouseEvent) => {
      if (e.target === dlg && !editingArticleNote) onClose();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("click", handleScrim);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("click", handleScrim);
    };
  }, [docked, onClose, editingArticleNote, restoreFocusAfterClose]);
  useEffect(() => {
    if (docked || !open) return;
    const fit = () => {
      const dlg = dialogRef.current;
      if (!dlg) return;
      const zoom =
        effectiveZoom() * (Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
      dlg.style.maxHeight = `${(window.visualViewport?.height ?? window.innerHeight) / zoom - 16}px`;
      dlg.style.maxWidth = `${Math.min(440, (window.visualViewport?.width ?? window.innerWidth) / zoom - 16)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, [docked, open]);

  // ── Docked geometry ──────────────────────────────────────────────────────
  const panelRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!docked || !band) return;
    const el = panelRef.current;
    if (!el) return;
    const zoom = effectiveZoom();
    el.style.left = `${band.left / zoom}px`;
    el.style.width = `${band.width / zoom}px`;
  }, [docked, band, visible]);

  // ── Clamp detection: "Show all" only where text is actually clipped ─────
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root || !visible) return;
    const measure = () => {
      for (const entry of root.querySelectorAll<HTMLElement>(".hn-entry")) {
        const more = entry.querySelector<HTMLButtonElement>(".hn-more");
        if (!more) continue;
        if (entry.hasAttribute("data-expanded")) {
          more.hidden = false;
          continue;
        }
        const clipped = Array.from(entry.querySelectorAll<HTMLElement>(".hn-clamp")).some(
          (el) => el.scrollHeight > el.clientHeight + 1,
        );
        more.hidden = !clipped;
      }
    };
    measure();
    const resizes = new ResizeObserver(measure);
    resizes.observe(root);
    return () => resizes.disconnect();
  }, [visible, shown, expandedIds, searching]);

  // ── Follow the reading: keep "You are here" (or the page's entries) in
  // view, but never pull the list away from a reader who is using it.
  const interactingRef = useRef(false);
  const lastListScrollRef = useRef(0);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !visible || filtering) return;
    if (interactingRef.current) return;
    if (Date.now() - lastListScrollRef.current < 1500) return;
    const target =
      root.querySelector<HTMLElement>(".hn-entry[aria-current='true']") ??
      root.querySelector<HTMLElement>(".hn-entry[data-on-page]") ??
      root.querySelector<HTMLElement>(".hn-here");
    if (!target) return;
    const rootRect = root.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const margin = 24;
    if (rect.top < rootRect.top + margin || rect.bottom > rootRect.bottom - margin) {
      root.scrollTop += rect.top - rootRect.top - rootRect.height / 3;
    }
  }, [visible, filtering, place, currentId, hereIndex]);

  // ── Keys inside the panel ────────────────────────────────────────────────
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const inField = target.matches("input, textarea, select") || target.isContentEditable;
    if (editingArticleNote) return;
    if (event.key === "Escape") {
      if (target.classList.contains("hn-search-input") && filters.query !== "") {
        event.preventDefault();
        event.stopPropagation();
        setFilters((f) => ({ ...f, query: "" }));
        return;
      }
      if (docked) {
        event.preventDefault();
        onClose();
      }
      return;
    }
    if (inField || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "]" || event.key === "[") {
      event.preventDefault();
      onStep(event.key === "]" ? "next" : "previous");
      return;
    }
    // The panel owns its keys: C copies and D (or Delete) deletes the entry
    // focus is in, by the same rule as the annotation panel's Delete.
    const id = target.closest<HTMLElement>(".hn-entry")?.dataset.highlightId;
    const key = event.key.toLowerCase();
    if (id !== undefined && !event.shiftKey && !event.repeat) {
      if (key === "c") {
        event.preventDefault();
        onCopy(id);
        return;
      }
      if (key === "d" || key === "delete") {
        event.preventDefault();
        onDelete(id);
        return;
      }
    }
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      const stops = Array.from(
        (scrollRef.current ?? event.currentTarget).querySelectorAll<HTMLElement>(
          ".hn-jump:not(:disabled), .article-note-entry",
        ),
      );
      if (stops.length === 0) return;
      const at = stops.indexOf(target);
      let next: number;
      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = stops.length - 1;
      else if (at === -1) next = 0;
      else next = event.key === "ArrowDown" ? at + 1 : at - 1;
      if (next < 0 || next >= stops.length) return;
      event.preventDefault();
      stops[next]!.focus();
    }
  };

  const countFormatter = new Intl.NumberFormat(navigator.language);

  const body = (
    <div
      className="hn-inner"
      onKeyDown={onKeyDown}
      onPointerEnter={() => (interactingRef.current = true)}
      onPointerLeave={() => (interactingRef.current = false)}
      onFocus={() => (interactingRef.current = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          interactingRef.current = false;
        }
      }}
    >
      <div className="hn-head" inert={editingArticleNote}>
        <h2 id={`hn-title-${articleId}`} className="hn-title">
          Highlights and notes
          {total > 0 && (
            <span className="hn-count" aria-hidden="true">
              {countFormatter.format(total)}
            </span>
          )}
        </h2>
        <button
          type="button"
          className="btn btn-icon hn-close annotations-drawer-close"
          aria-label="Close highlights and notes"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      {total > 0 && (
        <div className="hn-tools" inert={editingArticleNote}>
          <div className="hn-search">
            <SearchIcon className="hn-search-glyph" />
            <input
              type="search"
              className="hn-search-input"
              aria-label="Search highlights and notes"
              placeholder="Search quotes, notes, tags"
              value={filters.query}
              onChange={(e) => {
                const query = e.currentTarget.value;
                setFilters((f) => ({ ...f, query }));
              }}
            />
          </div>
          <div className="hn-types" role="radiogroup" aria-label="Show">
            {TYPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                className="hn-type"
                aria-checked={filters.type === option.value}
                tabIndex={filters.type === option.value ? 0 : -1}
                onClick={() => setFilters((f) => ({ ...f, type: option.value }))}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  e.preventDefault();
                  e.stopPropagation();
                  const i = TYPE_OPTIONS.findIndex((o) => o.value === filters.type);
                  const step = e.key === "ArrowRight" ? 1 : -1;
                  const next =
                    TYPE_OPTIONS[(i + step + TYPE_OPTIONS.length) % TYPE_OPTIONS.length]!;
                  setFilters((f) => ({ ...f, type: next.value }));
                  const group = e.currentTarget.parentElement;
                  requestAnimationFrame(() =>
                    group?.querySelector<HTMLElement>("[aria-checked='true']")?.focus(),
                  );
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          {(tags.length > 0 || unplacedCount > 0) && (
            <div className="hn-chips" role="group" aria-label="Filter by tag">
              {tags.map((tag) => {
                const on = filters.tag !== null && filters.tag.toLowerCase() === tag.toLowerCase();
                return (
                  <button
                    key={tag}
                    type="button"
                    className="hn-chip"
                    aria-pressed={on}
                    onClick={() => setFilters((f) => ({ ...f, tag: on ? null : tag }))}
                  >
                    {tag}
                  </button>
                );
              })}
              {unplacedCount > 0 && (
                <button
                  type="button"
                  className="hn-chip hn-chip-unplaced"
                  aria-pressed={filters.unplacedOnly}
                  onClick={() => setFilters((f) => ({ ...f, unplacedOnly: !f.unplacedOnly }))}
                >
                  Couldn't place ({countFormatter.format(unplacedCount)})
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div
        className="hn-scroll"
        ref={scrollRef}
        onScroll={() => (lastListScrollRef.current = Date.now())}
      >
        {visible && showArticleNotes && (
          <ArticleNotes
            key={articleId}
            articleId={articleId}
            onEditingChange={setEditingArticleNote}
            filters={filters}
            onNotesChange={setArticleNotes}
          />
        )}
        <div className="hn-highlights" inert={editingArticleNote}>
          {total === 0 ? (
            <StatusRegion className="drawer-empty hn-empty">
              <h3>No highlights yet</h3>
              <p>
                Select any text in the reading to highlight it. Your highlights and their notes
                gather here, in reading order.
              </p>
            </StatusRegion>
          ) : (
            showHighlights && (
              <>
                {filters.type === "all" && showArticleNotes && shown.length > 0 && (
                  <h3 className="hn-group-title">
                    Highlights
                    <span className="hn-group-count" aria-hidden="true">
                      {countFormatter.format(filtering ? shown.length : sorted.length)}
                    </span>
                  </h3>
                )}
                {shown.length > 0 ? (
                  <ol className="hn-list drawer-list">
                    {shown.map((h, i) => (
                      <Entry
                        key={h.record.id}
                        here={
                          i === hereIndex
                            ? "before"
                            : i === shown.length - 1 && hereIndex === shown.length
                              ? "after"
                              : null
                        }
                        highlight={h}
                        query={filters.query}
                        current={h.record.id === currentId}
                        onPage={place.onPage.has(h.record.id)}
                        notShownOnPrintedPage={notShownOnPrintedPage?.has(h.record.id) ?? false}
                        expanded={expandedIds.has(h.record.id)}
                        forceExpanded={searching}
                        tintBases={tintBases}
                        onToggleExpanded={toggleExpanded}
                        actionsRef={actionsRef}
                      />
                    ))}
                  </ol>
                ) : (
                  filtering && (
                    <p className="hn-no-match">
                      {sorted.length === 0
                        ? "No highlights in this reading yet."
                        : "No highlights match."}{" "}
                      <button
                        type="button"
                        className="hn-clear"
                        onClick={() => setFilters(NO_FILTERS)}
                      >
                        Clear search and filters
                      </button>
                    </p>
                  )
                )}
              </>
            )
          )}
        </div>
      </div>

      <div className="hn-foot" inert={editingArticleNote}>
        {notebookHref !== undefined && total > 0 && (
          <ActionButton
            label="Open in Notebook"
            text="Notebook"
            icon={<ReviewListIcon />}
            className="hn-foot-action annotations-drawer-review"
            href={notebookHref}
          />
        )}
        <ActionButton
          label="Export highlights"
          text="Export"
          icon={<DownloadIcon />}
          align="end"
          className="hn-foot-action article-export-highlights annotations-drawer-export"
          onActivate={onExportHighlights}
          disabled={exportingHighlights}
        />
      </div>
    </div>
  );

  if (docked) {
    if (!visible) return null;
    return (
      <aside
        ref={panelRef}
        className="hn-panel"
        data-placement="docked"
        // Reader shortcuts stand down while focus is in here: the panel owns
        // its keys (arrows, [ ], Escape), like a dialog does.
        data-dialog=""
        aria-labelledby={`hn-title-${articleId}`}
      >
        {body}
      </aside>
    );
  }
  return (
    <dialog
      ref={dialogRef}
      className="hn-panel annotations-drawer"
      data-placement="sheet"
      aria-labelledby={`hn-title-${articleId}`}
      onCancel={(event) => {
        if (editingArticleNote) {
          event.preventDefault();
          return;
        }
        // Layered Escape: a search with text clears first.
        const input = dialogRef.current?.querySelector<HTMLInputElement>(".hn-search-input");
        if (input && document.activeElement === input && input.value !== "") {
          event.preventDefault();
          setFilters((f) => ({ ...f, query: "" }));
        }
      }}
    >
      {open && body}
    </dialog>
  );
}

function HereDivider() {
  return (
    <div className="hn-here" role="separator" aria-label="You are here">
      <span className="hn-here-label" aria-hidden="true">
        You are here
      </span>
    </div>
  );
}
