// src/reader/annotations/HighlightsAndNotes.tsx
// Highlights and notes (CONTEXT.md; ADR 0025): one reading's annotations,
// read alongside the reading.
//
// Two placements, one body:
//   - DOCKED — beside the text: a non-modal, flat labelled region (role
//     complementary) at the window's end, standing in for margin notes. Where
//     the margin is too narrow the text column slides over to make room; it
//     is never narrowed, so nothing repaginates. Whether it sits open is a
//     device setting; when there is no room it leaves quietly and returns.
//   - SHEET — where even sliding can't make the room, the native modal
//     <dialog> over the reading, opened only when the reader asks.
//
// Entries run in reading order, article notes ahead (they have no passage).
// The type buttons, the slot buttons, the tags and search all narrow the
// same list. In a book the list can show another chapter or the whole book:
// that only browses. The reading moves when an entry is chosen.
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
import { quoteText } from "../../annotations/skips";
import type { HighlightSlot } from "../../content/schema";
import {
  highlightSlotIndex,
  slotDisplayName,
  slotMatchesHighlight,
} from "../../annotations/highlightSlots";
import type { HighlightTintBases } from "../../settings/highlightTint";
import { ActionButton } from "../../ui/ActionButton";
import { StatusRegion } from "../../ui/StatusRegion";
import {
  ArticleNoteIcon,
  BookmarkIcon,
  ChevronRightIcon,
  CloseIcon,
  CompactListIcon,
  DownloadIcon,
  HighlighterIcon,
  NoteIcon,
  ReviewListIcon,
  SearchIcon,
} from "../../ui/icons";
import { effectiveZoom } from "./anchorPosition";
import { ArticleNotes } from "./ArticleNotes";
import { BookmarkEntry, type BookmarkEntryActions } from "./BookmarkEntry";
import { bookmarkExcerpt, type ResolvedBookmark } from "./bookmarks";
import {
  HighlightEntry,
  isUnplaced,
  markColor,
  Runs,
  type HighlightEntryActions,
} from "./HighlightEntry";
import { HighlightEntryMenu, type EntryMenuItem } from "./HighlightEntryMenu";
import { useHighlightOverlay } from "./HighlightOverlay";
import { scrolledOutsideReading } from "./MarginNotes";
import { SlotSwatch } from "./SlotSwatch";
import { useBookAnnotations } from "./useBookAnnotations";
import type { ResolvedHighlight } from "./useAnnotationState";
import {
  collectTags,
  entryMatches,
  filtersActive,
  NO_FILTERS,
  quoteDisplay,
  youAreHereIndex,
  type DockBand,
  type EntryFilters,
  type EntryType,
} from "./highlightsAndNotesModel";

export { NOT_SHOWN_ON_PRINTED_PAGE } from "./HighlightEntry";

const NO_SLOTS: readonly HighlightSlot[] = [];
const NO_CHAPTERS: readonly string[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_BOOKMARKS: readonly ResolvedBookmark[] = [];
/** How long an entry says what came of a copy. */
const COPY_RESULT_MS = 2500;

const DOCKED_SELECTOR = ".hn-panel[data-placement='docked']";

/** ADR 0025 — where the docked panel starts (visual px), so the annotation
 *  panel can stay clear of it; null when it isn't docked. */
export function dockedPanelLeft(): number | null {
  return document.querySelector<HTMLElement>(DOCKED_SELECTOR)?.getBoundingClientRect().left ?? null;
}

/** The top of the highlight's entry in the docked panel (visual px), scrolled
 *  into the list's view first. Null when it isn't docked or lists no such
 *  entry. */
export function dockedEntryTopFor(highlightId: string): number | null {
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
  return entry.getBoundingClientRect().top;
}

/** Whether focus is inside the docked panel. */
export function focusInDockedPanel(): boolean {
  return document.activeElement?.closest(DOCKED_SELECTOR) != null;
}

/** Move focus into the docked panel: the current entry, else the first on
 *  the reader's page, else the first of all. False when not docked. */
export function focusDockedPanel(): boolean {
  const panel = document.querySelector<HTMLElement>(DOCKED_SELECTOR);
  const target = panel ? firstFocus(panel) : null;
  target?.focus({ preventScroll: false });
  return target != null;
}

/** Where focus lands in the panel. */
function firstFocus(panel: HTMLElement): HTMLElement | null {
  return (
    panel.querySelector<HTMLElement>(".hn-entry[aria-current='true'] .hn-jump:not(:disabled)") ??
    panel.querySelector<HTMLElement>(".hn-entry[data-on-page] .hn-jump:not(:disabled)") ??
    panel.querySelector<HTMLElement>(".hn-jump:not(:disabled)") ??
    panel.querySelector<HTMLElement>(".hn-close")
  );
}

/** A book open at one of its chapters. */
export interface HighlightsAndNotesBook {
  openId: string;
  chapters: readonly { id: string; title: string }[];
  /** Go to a passage in another chapter. */
  onOpenHighlight: (chapterId: string, highlightId: string) => void;
  /** Go to a bookmark in another chapter. */
  onOpenBookmark: (chapterId: string, bookmarkId: string) => void;
  /** Go to another chapter's start (its article notes have no passage). */
  onOpenChapter: (chapterId: string) => void;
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
  /** Copy a highlight: its passage as plain text (C), or as a Markdown
   *  quotation with its source and note (Shift+C). Resolves whether the
   *  clipboard took it; the host announces the outcome. */
  onCopy: (highlight: ResolvedHighlight, format: "plain" | "markdown") => Promise<boolean>;
  /** Delete a highlight with the proportional rule: the button on one that
   *  couldn't be placed (the annotation panel can't open on it), and D or
   *  Delete on any focused entry. */
  onDelete: (highlightId: string) => void;
  /** Highlight stepping from inside the panel ([ and ]). */
  onStep: (direction: "next" | "previous") => void;
  /** This reading's bookmarks, in reading order. */
  bookmarks?: readonly ResolvedBookmark[];
  /** Bookmark the reader's place, or open the bookmark already there. */
  onBookmarkHere?: () => void;
  onGoToBookmark?: (bookmarkId: string) => void;
  onEditBookmark?: (bookmarkId: string) => void;
  onDeleteBookmark?: (bookmarkId: string) => void;
  onExportHighlights: () => void;
  exportingHighlights: boolean;
  /** This reading in the Notebook. */
  notebookHref?: string;
  /** Issue #234 (ADR 0027) — while Printed pages are up: the highlights
   * that can't be drawn on the printed page, each listed as not shown
   * there (null otherwise, or until every page has been read). */
  notShownOnPrintedPage?: ReadonlySet<string> | null;
  /** The reader's highlight slots, for the slot buttons and markers. */
  slots?: readonly HighlightSlot[];
  /** Whether entries are shortened (a device setting). */
  compact?: boolean;
  onCompactChange?: (compact: boolean) => void;
  /** Present when the reading is a chapter of a book. */
  book?: HighlightsAndNotesBook;
}

/** One line of the list: a highlight or a bookmark, in reading order. */
type Row =
  | { kind: "highlight"; start: number | null; highlight: ResolvedHighlight }
  | { kind: "bookmark"; start: number | null; bookmark: ResolvedBookmark };

function rowsOf(group: Pick<Group, "open" | "highlights" | "bookmarks">): Row[] {
  const rows: Row[] = [
    ...group.bookmarks.map((bookmark): Row => ({
      kind: "bookmark",
      // Another chapter's is where it was saved (located when that opens).
      start: group.open ? (bookmark.stop?.start ?? null) : bookmark.record.position.start,
      bookmark,
    })),
    ...group.highlights.map((highlight): Row => ({
      kind: "highlight",
      start: startOf(highlight),
      highlight,
    })),
  ];
  return rows.sort(
    (a, b) => (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER),
  );
}

function startOf(h: ResolvedHighlight): number | null {
  if (h.status === "ambiguous" || h.status === "orphan") return null;
  return h.resolvedPosition?.start ?? h.record.position.start ?? null;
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
      const found = onPageHighlightIds();
      const offset = readRef.current();
      // The same set keeps its identity: the list re-renders on it.
      setPlace((prev) => {
        const onPage = sameSet(prev.onPage, found) ? prev.onPage : found;
        return prev.offset === offset && prev.onPage === onPage ? prev : { onPage, offset };
      });
    };
    const schedule = (event?: Event) => {
      if (event && scrolledOutsideReading(event)) return;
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

/** What the list shows: the open reading (a book's open chapter), another
 *  chapter, or the whole book. */
type Scope = { kind: "open" } | { kind: "chapter"; id: string } | { kind: "book" };

/** One run of entries: the open reading's, or one chapter's. */
interface Group {
  id: string;
  title: string | null;
  open: boolean;
  highlights: readonly ResolvedHighlight[];
  articleNotes: readonly ArticleNote[];
  bookmarks: readonly ResolvedBookmark[];
}

/** A run after the filters, with its lines in reading order. */
interface ShownGroup extends Group {
  rows: readonly Row[];
}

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
    bookmarks = NO_BOOKMARKS,
    onBookmarkHere,
    onGoToBookmark,
    onEditBookmark,
    onDeleteBookmark,
    onExportHighlights,
    exportingHighlights,
    notebookHref,
    notShownOnPrintedPage = null,
    slots = NO_SLOTS,
    compact = false,
    onCompactChange,
    book,
  } = props;
  const docked = placement === "docked";
  const visible = open && (!docked || band !== null);

  // Search and filters last while the reader stays in this reading (the
  // host keys the component by article, so a new reading starts fresh).
  const [filters, setFilters] = useState<EntryFilters>(NO_FILTERS);
  const [articleNotes, setArticleNotes] = useState<readonly ArticleNote[]>([]);
  const [editingArticleNote, setEditingArticleNote] = useState(false);
  const [scope, setScope] = useState<Scope>({ kind: "open" });
  const [choosingChapter, setChoosingChapter] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [copyResult, setCopyResult] = useState<{ id: string; text: string } | null>(null);
  const [menu, setMenu] = useState<{
    highlight: ResolvedHighlight;
    at: { x: number; y: number };
    opener: HTMLElement;
  } | null>(null);

  const { highlights } = useHighlightOverlay();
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
  const chapterIds = useMemo(() => book?.chapters.map((c) => c.id) ?? NO_CHAPTERS, [book]);
  const elsewhere = useBookAnnotations(chapterIds, articleId, visible && book !== undefined);

  // The runs the current scope covers, before any filter.
  const groups = useMemo<readonly Group[]>(() => {
    const own: Group = {
      id: articleId,
      title: null,
      open: true,
      highlights: sorted,
      articleNotes,
      bookmarks,
    };
    if (book === undefined || scope.kind === "open") return [own];
    const other = (chapter: { id: string; title: string }): Group => ({
      ...chapter,
      open: false,
      highlights: elsewhere.byChapter.get(chapter.id)?.highlights ?? [],
      articleNotes: elsewhere.byChapter.get(chapter.id)?.articleNotes ?? [],
      bookmarks: elsewhere.byChapter.get(chapter.id)?.bookmarks ?? [],
    });
    if (scope.kind === "chapter") {
      const chapter = book.chapters.find((c) => c.id === scope.id);
      return chapter ? [{ ...other(chapter), title: null }] : [own];
    }
    return book.chapters.map((c) => (c.id === articleId ? { ...own, title: c.title } : other(c)));
  }, [articleId, book, scope, sorted, articleNotes, bookmarks, elsewhere]);
  const inScope = useMemo(() => groups.flatMap((g) => g.highlights), [groups]);
  const notesInScope = useMemo(() => groups.flatMap((g) => g.articleNotes), [groups]);

  const bookmarkCount = groups.reduce((n, g) => n + g.bookmarks.length, 0);

  const unplacedCount = useMemo(
    () =>
      inScope.filter(isUnplaced).length +
      groups.reduce((n, g) => n + (g.open ? g.bookmarks.filter((b) => !b.stop).length : 0), 0),
    [inScope, groups],
  );
  const withNotesCount = useMemo(
    () => inScope.filter((h) => hasNoteContent(h.note?.text ?? "")).length,
    [inScope],
  );
  const tags = useMemo(
    () =>
      collectTags([
        ...inScope.map((h) => ({ tags: h.record.tags ?? [] })),
        ...notesInScope.map((n) => ({ tags: n.tags ?? [] })),
      ]),
    [inScope, notesInScope],
  );
  // A slot gets a button while something here matches it.
  const slotButtons = useMemo(
    () =>
      slots.flatMap((slot, index) =>
        inScope.some((h) => slotMatchesHighlight(h.record, slot)) ? [{ slot, index }] : [],
      ),
    [slots, inScope],
  );
  // A tag a slot button already stands for isn't offered twice.
  const looseTags = useMemo(
    () =>
      tags.filter(
        (tag) =>
          !slotButtons.some(
            ({ slot }) =>
              slot.tags.length === 1 && slot.tags[0]!.toLowerCase() === tag.toLowerCase(),
          ),
      ),
    [tags, slotButtons],
  );
  const shownGroups = useMemo<readonly ShownGroup[]>(
    () =>
      groups.map((g) => {
        const highlights = g.highlights.filter((h) =>
          entryMatches(
            {
              kind: "highlight",
              quote: quoteDisplay(quoteText(h.record)),
              note: h.note?.text ?? "",
              tags: h.record.tags ?? [],
              slotIds: slots.filter((s) => slotMatchesHighlight(h.record, s)).map((s) => s.id),
              unplaced: isUnplaced(h),
            },
            filters,
          ),
        );
        const articleNotes = g.articleNotes.filter((n) =>
          entryMatches(
            { kind: "article-note", quote: "", note: n.text, tags: n.tags ?? [], unplaced: false },
            filters,
          ),
        );
        const bookmarks = g.bookmarks.filter((b) =>
          entryMatches(
            {
              kind: "bookmark",
              quote: bookmarkExcerpt(b.record),
              note: b.record.note,
              tags: [],
              unplaced: g.open && b.stop === null,
            },
            filters,
          ),
        );
        const rows = rowsOf({ open: g.open, highlights, bookmarks });
        return { ...g, highlights, articleNotes, bookmarks, rows };
      }),
    [groups, filters, slots],
  );
  const shown = useMemo(() => shownGroups.find((g) => g.open)?.rows ?? [], [shownGroups]);
  const shownCount = shownGroups.reduce(
    (n, g) => n + g.highlights.length + g.articleNotes.length + g.bookmarks.length,
    0,
  );
  // A tag that left the reading (its last highlight retagged) stops filtering.
  useEffect(() => {
    if (filters.tag !== null && !tags.some((t) => t.toLowerCase() === filters.tag!.toLowerCase())) {
      setFilters((f) => ({ ...f, tag: null }));
    }
    if (filters.slotId !== null && !slotButtons.some(({ slot }) => slot.id === filters.slotId)) {
      setFilters((f) => ({ ...f, slotId: null }));
    }
    if (filters.unplacedOnly && unplacedCount === 0) {
      setFilters((f) => ({ ...f, unplacedOnly: false }));
    }
    if (
      (filters.type === "with-notes" && withNotesCount === 0) ||
      (filters.type === "article-notes" && notesInScope.length === 0) ||
      (filters.type === "bookmarks" && bookmarkCount === 0)
    ) {
      setFilters((f) => ({ ...f, type: "all" }));
    }
  }, [
    tags,
    slotButtons,
    filters,
    unplacedCount,
    withNotesCount,
    notesInScope.length,
    bookmarkCount,
  ]);

  const place = useReadingPlace(visible, getReadingOffset);
  const searching = filters.query.trim().length > 0;
  const filtering = filtersActive(filters);
  // "You are here" only where the list is the reading in order: not while a
  // search or filter has thinned it out.
  const hereIndex = useMemo(
    () =>
      filtering
        ? -1
        : youAreHereIndex(
            shown.map((row) => row.start),
            place.offset,
          ),
    [filtering, shown, place.offset],
  );
  const total = inScope.length + notesInScope.length + bookmarkCount;

  const copyRunRef = useRef(0);
  const copy = useCallback(
    async (h: ResolvedHighlight, format: "plain" | "markdown") => {
      const run = ++copyRunRef.current;
      const ok = await onCopy(h, format);
      if (run !== copyRunRef.current) return;
      const text = !ok ? "Couldn't copy" : format === "markdown" ? "Copied as Markdown" : "Copied";
      setCopyResult({ id: h.record.id, text });
    },
    [onCopy],
  );
  useEffect(() => {
    if (copyResult === null) return;
    const timer = window.setTimeout(() => setCopyResult(null), COPY_RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [copyResult]);
  const go = (h: ResolvedHighlight) => {
    if (h.record.articleId === undefined || h.record.articleId === articleId || !book) {
      onLocate(h.record.id);
    } else book.onOpenHighlight(h.record.articleId, h.record.id);
  };
  // Entries are memoized on their own data; their actions always reach the
  // latest handlers (issue #103).
  const actions: HighlightEntryActions & BookmarkEntryActions = {
    onGo: go,
    onOpen: (h) => onOpen(h.record.id),
    onDelete: (h) => onDelete(h.record.id),
    onCopy: (h, format) => void copy(h, format),
    onMenu: (highlight, at, opener) => setMenu({ highlight, at, opener }),
    onGoToBookmark: ({ record }) =>
      record.articleId === articleId || !book
        ? onGoToBookmark?.(record.id)
        : book.onOpenBookmark(record.articleId, record.id),
    onEditBookmark: ({ record }) => onEditBookmark?.(record.id),
    onDeleteBookmark: ({ record }) => onDeleteBookmark?.(record.id),
  };
  const actionsRef = useRef(actions);
  useLayoutEffect(() => {
    actionsRef.current = actions;
  });
  const menuItems = (h: ResolvedHighlight): EntryMenuItem[] => {
    const local = !book || h.record.articleId === articleId;
    const placed = !isUnplaced(h);
    return [
      ...(placed ? [{ label: "Go to passage", shortcut: "Enter", run: () => go(h) }] : []),
      { label: "Copy", shortcut: "C", run: () => void copy(h, "plain") },
      { label: "Copy as Markdown", shortcut: "Shift+C", run: () => void copy(h, "markdown") },
      ...(local && placed ? [{ label: "Edit", run: () => onOpen(h.record.id) }] : []),
      ...(local ? [{ label: "Delete", shortcut: "D", run: () => onDelete(h.record.id) }] : []),
    ];
  };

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
      firstFocus(dlg)?.focus();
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

  const scrollRef = useRef<HTMLDivElement | null>(null);

  // A wheel over the panel scrolls its list, or nothing: never the reading
  // behind it. Only the list (and an open tag list) scroll by themselves.
  const innerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || !visible) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return; // zoom
      for (
        let el = event.target as HTMLElement | null;
        el !== null && el !== inner;
        el = el.parentElement
      ) {
        const scrolls = /auto|scroll/.test(getComputedStyle(el).overflowY);
        if (scrolls && el.scrollHeight > el.clientHeight) return;
      }
      event.preventDefault();
    };
    inner.addEventListener("wheel", onWheel, { passive: false });
    return () => inner.removeEventListener("wheel", onWheel);
  }, [visible, docked]);

  // ── Follow the reading: keep "You are here" (or the page's entries) in
  // view, but never pull the list away from a reader who is using it.
  const interactingRef = useRef(false);
  const lastListScrollRef = useRef(0);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !visible || filtering || scope.kind === "chapter") return;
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
  }, [visible, filtering, scope, place, currentId, hereIndex]);

  // ── Keys inside the panel ────────────────────────────────────────────────
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const inField = target.matches("input, textarea, select") || target.isContentEditable;
    if (editingArticleNote) return;
    if (event.key === "Escape") {
      if (choosingChapter) {
        event.preventDefault();
        event.stopPropagation();
        closeChapters();
        return;
      }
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
    const entry = target.closest<HTMLElement>(".hn-entry");
    const h = entry && inScope.find((x) => x.record.id === entry.dataset.highlightId);
    const key = event.key.toLowerCase();
    // The key that opened it closes it.
    if (key === "a" && !event.repeat) {
      event.preventDefault();
      onClose();
      return;
    }
    if (key === "s" && !event.repeat && onBookmarkHere && !choosingChapter) {
      event.preventDefault();
      onBookmarkHere();
      return;
    }
    const bookmarkId = entry?.dataset.bookmarkId;
    if (bookmarkId !== undefined && !event.repeat && (key === "d" || key === "delete")) {
      if (event.shiftKey || !("local" in entry!.dataset)) return;
      event.preventDefault();
      onDeleteBookmark?.(bookmarkId);
      return;
    }
    if (h && !event.repeat) {
      if (key === "c") {
        event.preventDefault();
        void copy(h, event.shiftKey ? "markdown" : "plain");
        return;
      }
      // Another chapter's highlight is deleted in its own chapter.
      if ((key === "d" || key === "delete") && !event.shiftKey && "local" in entry.dataset) {
        event.preventDefault();
        onDelete(h.record.id);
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
          choosingChapter ? ".hn-chapter" : ".hn-jump:not(:disabled), .article-note-entry",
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

  const chapterButtonRef = useRef<HTMLButtonElement>(null);
  const closeChapters = () => {
    setChoosingChapter(false);
    chapterButtonRef.current?.focus();
  };
  const chooseScope = (next: Scope) => {
    setScope(next);
    closeChapters();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };
  useLayoutEffect(() => {
    if (!choosingChapter) return;
    const chosen = scrollRef.current?.querySelector<HTMLElement>(".hn-chapter[aria-current]");
    chosen?.focus({ preventScroll: true });
    chosen?.scrollIntoView({ block: "center" });
  }, [choosingChapter]);
  const chapterCount = (id: string): number => {
    if (id === articleId) return sorted.length + articleNotes.length + bookmarks.length;
    const chapter = elsewhere.byChapter.get(id);
    return chapter
      ? chapter.highlights.length + chapter.articleNotes.length + chapter.bookmarks.length
      : 0;
  };
  const scopeTitle =
    scope.kind === "book"
      ? "Whole book"
      : (book?.chapters.find((c) => c.id === (scope.kind === "chapter" ? scope.id : articleId))
          ?.title ?? "This chapter");

  const toggleType = (type: EntryType) =>
    setFilters((f) => ({ ...f, type: f.type === type ? "all" : type }));
  const typeButtons = [
    { type: "highlights", label: "Highlights", count: inScope.length, icon: <HighlighterIcon /> },
    { type: "with-notes", label: "With notes", count: withNotesCount, icon: <NoteIcon /> },
    {
      type: "article-notes",
      label: "Article notes",
      count: notesInScope.length,
      icon: <ArticleNoteIcon />,
    },
    { type: "bookmarks", label: "Bookmarks", count: bookmarkCount, icon: <BookmarkIcon /> },
  ] as const;
  const searchVisible = searchOpen || filters.query !== "";
  const searchInputRef = useRef<HTMLInputElement>(null);

  const countFormatter = new Intl.NumberFormat(navigator.language);

  // Built only while it shows: closed, the reader's every page turn still
  // renders this component.
  const body = () => (
    <div
      ref={innerRef}
      className="hn-inner"
      data-compact={compact && !searching ? "" : undefined}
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

      {book !== undefined && (
        <button
          ref={chapterButtonRef}
          type="button"
          className="hn-scope"
          aria-expanded={choosingChapter}
          aria-label={`Showing ${scopeTitle}. Choose a chapter`}
          inert={editingArticleNote}
          onClick={() => setChoosingChapter((on) => !on)}
        >
          <span className="hn-scope-title">{scopeTitle}</span>
          <span className="hn-count" aria-hidden="true">
            {countFormatter.format(total)}
          </span>
          <ChevronRightIcon />
        </button>
      )}

      {total > 0 && !choosingChapter && (
        <div className="hn-tools" inert={editingArticleNote}>
          <div className="hn-bar">
            <div className="hn-types" role="group" aria-label="Show only">
              {typeButtons.map(
                ({ type, label, count, icon }) =>
                  count > 0 && (
                    <button
                      key={type}
                      type="button"
                      className="hn-type"
                      aria-pressed={filters.type === type}
                      aria-label={`${label}, ${countFormatter.format(count)}`}
                      title={label}
                      onClick={() => toggleType(type)}
                    >
                      {icon}
                      <span aria-hidden="true">{countFormatter.format(count)}</span>
                    </button>
                  ),
              )}
            </div>
            {onCompactChange && (
              <button
                type="button"
                className="hn-tool"
                aria-pressed={compact}
                aria-label="Shorten entries"
                title="Shorten entries"
                onClick={() => onCompactChange(!compact)}
              >
                <CompactListIcon />
              </button>
            )}
            <button
              type="button"
              className="hn-tool hn-search-toggle"
              aria-expanded={searchVisible}
              aria-label="Search"
              title="Search"
              onClick={() => {
                if (searchVisible) {
                  setSearchOpen(false);
                  setFilters((f) => ({ ...f, query: "" }));
                } else {
                  setSearchOpen(true);
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                }
              }}
            >
              <SearchIcon />
            </button>
          </div>
          {searchVisible && (
            <div className="hn-search">
              <SearchIcon className="hn-search-glyph" />
              <input
                ref={searchInputRef}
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
          )}
          {(slotButtons.length > 0 || looseTags.length > 0 || unplacedCount > 0) && (
            <div className="hn-chips" role="group" aria-label="Filter by slot or tag">
              {slotButtons.map(({ slot, index }) => {
                const name = slotDisplayName(slot, index);
                const on = filters.slotId === slot.id;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    className="hn-chip hn-chip-slot"
                    aria-pressed={on}
                    title={slot.tags.length > 0 ? slot.tags.join(", ") : undefined}
                    onClick={() => setFilters((f) => ({ ...f, slotId: on ? null : slot.id }))}
                  >
                    <span className="hn-chip-swatch" aria-hidden="true">
                      <SlotSwatch slot={slot} bases={tintBases} />
                      <span className="hn-chip-number">{index + 1}</span>
                    </span>
                    {name.startsWith(`Slot ${index + 1} · `) ? name.split(" · ")[1] : name}
                  </button>
                );
              })}
              {looseTags.length > 0 && (
                <button
                  type="button"
                  className="hn-chip hn-chip-tags"
                  aria-expanded={tagsOpen}
                  data-active={filters.tag !== null ? "" : undefined}
                  onClick={() => setTagsOpen((on) => !on)}
                >
                  {filters.tag !== null ? `Tag: ${filters.tag}` : `Tags ${looseTags.length}`}
                </button>
              )}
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
          {tagsOpen && looseTags.length > 0 && (
            <div className="hn-chips hn-tag-list" role="group" aria-label="Filter by tag">
              {looseTags.map((tag) => {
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
            </div>
          )}
        </div>
      )}

      <div className="hn-body">
        <div
          className="hn-scroll"
          ref={scrollRef}
          onScroll={() => (lastListScrollRef.current = Date.now())}
        >
          {choosingChapter && book !== undefined && (
            <ol className="hn-chapters" aria-label="Chapters">
              <li>
                <button
                  type="button"
                  className="hn-chapter"
                  aria-current={scope.kind === "book" ? "true" : undefined}
                  onClick={() => chooseScope({ kind: "book" })}
                >
                  <span>Whole book</span>
                  <span className="hn-count">
                    {countFormatter.format(
                      book.chapters.reduce((n, c) => n + chapterCount(c.id), 0),
                    )}
                  </span>
                </button>
              </li>
              {book.chapters.map((c) => {
                const own = c.id === articleId;
                const chosen =
                  scope.kind === "open" ? own : scope.kind === "chapter" && scope.id === c.id;
                const count = chapterCount(c.id);
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="hn-chapter"
                      data-empty={count === 0 ? "" : undefined}
                      aria-current={chosen ? "true" : undefined}
                      onClick={() =>
                        chooseScope(own ? { kind: "open" } : { kind: "chapter", id: c.id })
                      }
                    >
                      <span>
                        {c.title}
                        {own && <span className="hn-chapter-open"> You are here</span>}
                      </span>
                      <span className="hn-count">{countFormatter.format(count)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {elsewhere.status === "failed" && (choosingChapter || scope.kind !== "open") && (
            <StatusRegion className="hn-no-match">
              Couldn't load the other chapters' highlights. Close this panel and open it again.
            </StatusRegion>
          )}
          <div className="hn-groups" hidden={choosingChapter}>
            {shownGroups.map((g) => {
              // The open reading's group stays while it can take an article
              // note; the rest only while they have something to show.
              const { rows } = g;
              const empty = rows.length + g.articleNotes.length === 0;
              if (!g.open && empty) return null;
              if (g.open && g.title !== null && empty && !editingArticleNote) return null;
              return (
                <section key={g.id} className="hn-group">
                  {g.title !== null && (
                    <h3 className="hn-group-title">
                      <span>{g.title}</span>
                      <span className="hn-count" aria-hidden="true">
                        {countFormatter.format(rows.length + g.articleNotes.length)}
                      </span>
                    </h3>
                  )}
                  {g.open
                    ? visible && (
                        <ArticleNotes
                          key={articleId}
                          articleId={articleId}
                          onEditingChange={setEditingArticleNote}
                          filters={filters}
                          onNotesChange={setArticleNotes}
                        />
                      )
                    : g.articleNotes.length > 0 && (
                        <ol className="article-note-list">
                          {g.articleNotes.map((note) => (
                            <li key={note.id}>
                              <button
                                type="button"
                                className="article-note-entry"
                                aria-label={`Go to the chapter of this article note: ${note.text}`}
                                onClick={() => book?.onOpenChapter(g.id)}
                              >
                                <span className="article-note-text">
                                  <Runs text={note.text} query={filters.query} />
                                </span>
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}
                  {rows.length > 0 && (
                    <EntryList
                      rows={rows}
                      open={g.open}
                      inert={editingArticleNote}
                      hereIndex={g.open ? hereIndex : -1}
                      query={filters.query}
                      currentId={g.open ? currentId : null}
                      onPage={g.open ? place.onPage : NO_IDS}
                      notShownOnPrintedPage={g.open ? notShownOnPrintedPage : null}
                      copyResult={copyResult}
                      slots={slots}
                      tintBases={tintBases}
                      actionsRef={actionsRef}
                    />
                  )}
                </section>
              );
            })}
            {total === 0 && elsewhere.status !== "failed" && (
              <StatusRegion className="drawer-empty hn-empty">
                <h3>
                  {scope.kind === "chapter" ? "Nothing in this chapter" : "No highlights yet"}
                </h3>
                <p>
                  {scope.kind === "chapter"
                    ? "This chapter has no highlights or notes."
                    : "Select any text in the reading to highlight it. Your highlights and their notes gather here, in reading order. Press S to bookmark your place."}
                </p>
              </StatusRegion>
            )}
            {total > 0 && filtering && shownCount === 0 && (
              <p className="hn-no-match">
                {inScope.length === 0
                  ? "No highlights in this reading yet."
                  : "No highlights match."}{" "}
                <button
                  type="button"
                  className="hn-clear"
                  onClick={() => {
                    setFilters(NO_FILTERS);
                    setSearchOpen(false);
                  }}
                >
                  Clear search and filters
                </button>
              </p>
            )}
          </div>
        </div>
        {!choosingChapter && (
          <HighlightTicks
            groups={shownGroups}
            onPage={place.onPage}
            tintBases={tintBases}
            scrollRef={scrollRef}
          />
        )}
      </div>

      <div className="hn-foot" inert={editingArticleNote}>
        {notebookHref !== undefined && sorted.length + articleNotes.length > 0 && (
          <ActionButton
            label="Open in Notebook"
            text="Notebook"
            icon={<ReviewListIcon />}
            className="hn-foot-action annotations-drawer-review"
            href={notebookHref}
          />
        )}
        {onBookmarkHere !== undefined && (
          <ActionButton
            label="Bookmark this place"
            text="Bookmark"
            icon={<BookmarkIcon />}
            // The footer has no room for a third caption at its narrowest.
            compact
            className="hn-foot-action hn-bookmark-here"
            keyshortcuts="S"
            onActivate={onBookmarkHere}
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
      {menu !== null && (
        <HighlightEntryMenu
          at={menu.at}
          items={menuItems(menu.highlight)}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) menu.opener.focus({ preventScroll: true });
          }}
        />
      )}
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
        {body()}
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
        // Layered Escape: the chapter list, then a search with text.
        if (choosingChapter) {
          event.preventDefault();
          closeChapters();
          return;
        }
        const input = dialogRef.current?.querySelector<HTMLInputElement>(".hn-search-input");
        if (input && document.activeElement === input && input.value !== "") {
          event.preventDefault();
          setFilters((f) => ({ ...f, query: "" }));
        }
      }}
    >
      {open && body()}
    </dialog>
  );
}

/** One run's lines. Memoized: the reader renders several times on a page turn,
 *  and a long list must not be rebuilt each time. */
const EntryList = memo(function EntryList({
  rows,
  open,
  inert,
  hereIndex,
  query,
  currentId,
  onPage,
  notShownOnPrintedPage,
  copyResult,
  slots,
  tintBases,
  actionsRef,
}: {
  rows: readonly Row[];
  /** Whether this is the reading that is open. */
  open: boolean;
  inert: boolean;
  /** The line "You are here" sits before (past the last: after it); -1 none. */
  hereIndex: number;
  query: string;
  currentId: string | null;
  onPage: ReadonlySet<string>;
  notShownOnPrintedPage: ReadonlySet<string> | null;
  copyResult: { id: string; text: string } | null;
  slots: readonly HighlightSlot[];
  tintBases?: HighlightTintBases;
  actionsRef: React.RefObject<HighlightEntryActions & BookmarkEntryActions>;
}) {
  return (
    <ol className="hn-list drawer-list" inert={inert}>
      {rows.map((row, i) => {
        const last = i === rows.length - 1;
        const here =
          i === hereIndex ? "before" : last && hereIndex === rows.length ? "after" : null;
        if (row.kind === "bookmark") {
          return (
            <BookmarkEntry
              key={row.bookmark.record.id}
              bookmark={row.bookmark}
              local={open}
              here={here}
              query={query}
              actionsRef={actionsRef}
            />
          );
        }
        const { record } = row.highlight;
        const slotIndex = highlightSlotIndex(record, slots);
        return (
          <HighlightEntry
            key={record.id}
            highlight={row.highlight}
            local={open}
            slotNumber={slotIndex === -1 ? null : slotIndex + 1}
            here={here}
            query={query}
            current={record.id === currentId}
            onPage={onPage.has(record.id)}
            notShownOnPrintedPage={notShownOnPrintedPage?.has(record.id) ?? false}
            copyResult={copyResult?.id === record.id ? copyResult.text : null}
            tintBases={tintBases}
            actionsRef={actionsRef}
          />
        );
      })}
    </ol>
  );
});

/** One tick per listed highlight down the panel's edge, in its color: longer
 *  with a note, outlined while on the reader's page. A map for the pointer;
 *  the list itself is the keyboard's and the screen reader's way through. */
const HighlightTicks = memo(function HighlightTicks({
  groups,
  onPage,
  tintBases,
  scrollRef,
}: {
  groups: readonly Group[];
  onPage: ReadonlySet<string>;
  tintBases?: HighlightTintBases;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const filled = groups.filter((g) => g.highlights.length > 0);
  if (filled.reduce((n, g) => n + g.highlights.length, 0) < 2) return null;
  return (
    <div className="hn-ticks" aria-hidden="true">
      {filled.map((g) => (
        <div key={g.id} className="hn-tick-group">
          {g.highlights.map((h) => {
            const color = markColor(h, tintBases);
            return (
              <button
                key={h.record.id}
                type="button"
                tabIndex={-1}
                className={`hn-tick ${color.className}`}
                style={color.style}
                data-noted={hasNoteContent(h.note?.text ?? "") ? "" : undefined}
                data-on-page={g.open && onPage.has(h.record.id) ? "" : undefined}
                onClick={() => {
                  const entry = Array.from(
                    scrollRef.current?.querySelectorAll<HTMLElement>(".hn-entry") ?? [],
                  ).find((el) => el.dataset.highlightId === h.record.id);
                  entry?.scrollIntoView({ block: "center" });
                  entry?.querySelector<HTMLElement>(".hn-jump")?.focus({ preventScroll: true });
                }}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
});
