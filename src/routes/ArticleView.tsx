// src/routes/ArticleView.tsx
// Article reader route (DOC-03 provenance header). Reads via the repository
// seam (openArticle) and renders the provenance header + ArticleBody. The
// source-URL link opens in a new tab with rel="noopener noreferrer" + a
// visually-hidden new-tab announcement (UI-SPEC §Interaction 2; reverse-
// tabnabbing defense). Inline article links (rendered by InlineRenderer inside
// the body) do NOT carry target="_blank" — they open in the same tab.
// Publish date uses Intl.DateTimeFormat with the user's locale (never
// hand-rolled date strings — UI-SPEC §Copywriting). Never exposes internal
// jargon in user-facing copy.
//
// Phase 2 Plan 02-03 (STATE-01 + READ-05 + A11Y-08): wires four new surfaces
// after the article loads:
//   1. Location-restore effect (mirror of the cancelled-flag load pattern):
//      loadLocation → findScrollTarget → silent scrollIntoView → marker.
//   2. useScrollSave(article, articleRef) — debounced ~1200ms save + dual
//      bfcache-safe flush (visibilitychange-hidden + pagehide); Plan 18-03
//      additionally feeds paginated page-turn offsets through its scheduler.
//   3. ProgressHairline + scroll-progress ratio tracking (READ-05).
//   4. SectionAnnouncer (IntersectionObserver scroll-spy, debounced) +
//      RestorationMarker (Plan 18-03 — the passive transient cue that
//      replaced the retired ResumeBanner, D18-06: reopen-restore only,
//      never blocks or shifts content, auto-clears at 4s).
import { speechSynthesisAvailable, SPEECH_BROWSER_NOTICE } from "../readaloud/webSpeech";
import { RestoreStarterButton } from "../reader/RestoreStarterButton";
import { STARTER_ARTICLE_ID, isStarterRemoved } from "../persistence/starterArticleStore";
import {
  invalidateLibrarySnapshot,
  onLibrarySnapshotInvalidated,
} from "../ingestion/library/librarySnapshotBus";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openArticle } from "../content/repository";
import type { CanonicalArticle } from "../content/types";
import type { Book } from "../content/schema";
import { ArticleBody } from "../content/render/BlockRenderer";
import type { ArticleBodyHighlight } from "../content/render/BlockRenderer";
import { loadLocation } from "../persistence/locationStore";
import {
  computeTopVisibleOffset,
  notesRegionTop,
  queryBlocks,
  readingLinePx,
  visibleGraphemeCount,
} from "../reader/restoreLocation";
import type { ReadingMode } from "../reader/ModeToggle";
import {
  captureCarriedSelection,
  lineTopAt,
  readingLineAt,
  restoreCarriedSelection,
} from "../reader/readingModeSwitch";
import type { CarriedSelection, ReadingLine } from "../reader/readingModeSwitch";
// Issue #98 (decision #96) — the ONE polite status-region primitive: this
// route's load/error card and its three visually-hidden announcers render
// through it (no raw aria-live trio outside the primitive). One disclosed
// exception, issue #98 review: the paginated placeholder's <p
// role="status" aria-live="polite"> at the .page-viewport below — it rides
// the PINNED first-paint pagination geometry (Plan 13-09: zero new CSS,
// "pinned by tag"), and a single-line placeholder is not the atomic card
// register; moving it under the primitive would perturb the measured
// surface the repagination budget protects.
import { StatusRegion } from "../ui/StatusRegion";
import { loadingLabel, type LoadingLabel } from "../reader/loading/loadingLabel";
import { useLoadingCard } from "../ui/loading/useLoadingCard";
import { LoadingCard } from "../ui/loading/LoadingCard";
import { createNavigationScrollGate } from "../reader/navigationScrollGate";
// Issue #5 — the ONE mode-aware passage-jump tail (deep-link, restore,
// back-nav, TOC — its Top entry included (#181) — and the D4-10 mode-swap
// re-anchor all call it).
import { jumpToOffset } from "../reader/jumpToOffset";
import type { JumpToOffsetInput } from "../reader/jumpToOffset";
import { useScrollSave } from "../reader/useScrollSave";
import {
  routeFootnoteLink,
  type FootnoteExcursion,
  type FootnoteLinkRoute,
} from "../reader/footnoteExcursion";
// Issue #34 (reading-history milestone): one append-only reading-session row
// per visit (decision #24). The hook owns the accumulator lifecycle + flush
// discipline; this route supplies the pulse sources it owns (page turns via
// handleAnchorChange, the mark-read end-pin) on top of the hook's own
// scroll/presence/visibility listeners.
import { useReadingSession } from "../reader/useReadingSession";
import { useMeasurement } from "../measurement/useMeasurement";
import { useSettings } from "../settings/SettingsContext";
import { PaginatedSurface } from "../reader/PaginatedSurface";
import type {
  AnchorChangeCause,
  PaginatedSurfaceHandle,
  PageIndicatorMeasure,
  PageState,
} from "../reader/PaginatedSurface";
import { WindowedPaginatedSurface } from "../reader/WindowedPaginatedSurface";
import { useProgressMeasureChoice } from "../reader/useProgressMeasureChoice";
import { useWorkStructure, orientationLabelFor } from "../reader/useWorkStructure";
import { canUseBlockWindows } from "../pagination/blockWindow";
// Issue #244 — the chapter assignment: the route scope → reading bounds
// (the ONE resolution), the clamped source windows for the paginated
// adapter, and the continue-the-work landing helper.
import {
  resolveChapterAssignment,
  assignmentContainsOffset,
  leafAtOrAfter,
  type ChapterAssignment,
} from "../content/chapterTargets";
import { assignmentWindows } from "../pagination/assignmentWindows";
import { PageTurnControls } from "../reader/PageTurnControls";
import { COPY_FAILED_COPY, COPY_OK_COPY } from "../reader/annotations/NotePopover";
import { holdReadingInView } from "../reader/modeSwitchHold";
import { keyIsTaken, shortcutIsTaken } from "../reader/readerKeys";
import { passagePlainText } from "../annotations/excerpt";
import type { PageTurnResult } from "../reader/PaginatedSurface";
// Issue #211 — Block stepping (CONTEXT.md "Block stepping").
import { useBlockStepping } from "../reader/useBlockStepping";
import { blockStepScroll } from "../reader/blockStepScroll";
import { renderedStops, stopAtOffset, stopModel } from "../reader/blockStepping";
import type { BlockStepTarget } from "../reader/blockStepping";
// Issue #238 — the cancellation-safe whole-book chapter handoff (intent,
// deferred route assignment, supersession, once-per-generation arrival).
import { useBookHandoff, type ReadAloudStopScope } from "../reader/useBookHandoff";
import {
  navigateToBookmark,
  navigateToChapter,
  navigateToHighlight,
  type CollectionRouteContext,
} from "../reader/readerHistory";
// Issue #247 — the collection reading context (the /col/ route params →
// orientation + the explicit Next reading action) and its end-of-entry
// card. The active-entry write is NAVIGATION CONTEXT (ADR 0011 — never a
// second saved position); a failed write degrades to Continue's safe
// fallback, so navigation proceeds regardless.
import { useCollectionReadingContext } from "./collections/useCollectionReadingContext";
import { entryLookupFromSnapshot } from "./collections/collectionEntries";
import { CollectionEndNav } from "./collections/CollectionEndNav";
import { useNavigationIntent } from "../reader/useNavigationIntent";
import { collectionContextSuffix } from "../reader/readerHistory";
import { setCollectionActiveEntry } from "../persistence/collectionActiveEntriesStore";
import { ProgressHairline } from "../reader/ProgressHairline";
import { SectionAnnouncer } from "../reader/SectionAnnouncer";
import { blockGraphemeLength } from "../pagination/anchor";
// The transport state feeds the latest-ref gate on the anchor-save path
// (ADR 0001 — see handleAnchorChange).
import type { TransportState } from "../readaloud/types";
import { transportIsActive } from "../readaloud/types";
// Issue #2 — the end-pin policy stays imported for the mark-read gesture;
// the restore/mode-swap end-LANDING decision moved behind jumpToOffset.
import { fragmentContainingOffset } from "../pagination/anchor";
import { endPinOffset, atScrollBottom, mainTextEndInView } from "../reader/readingPosition";
// Issue #246 — the shared-completion seam (records + transition writer) and
// the crossing algebra (which forward reading move completes which chapter).
import { useChapterCompletion } from "../reader/useChapterCompletion";
import { swallowGesture } from "../reader/swallowGesture";
import { chapterCompletedByMove } from "../content/completion";
import { BLOCK_SEPARATOR } from "../content/normalizeText";
import { offsetProgressRatio } from "../pagination/progress";
// Phase 18 Plan 18-03 (ORNT-06, D18-05/06): the passive transient
// restoration marker replaces the retired ResumeBanner — the banner's
// announce discipline survives verbatim INSIDE the marker.
import { RestorationMarker } from "../reader/RestorationMarker";
import { PaginationFallbackBanner } from "../reader/PaginationFallbackBanner";
// Issue #240 — the ONE validated classifier from pagination diagnostics to
// reader-facing failure explanations. The subscription below never infers a
// cause from a generic banner: each dom-fallback / measurement-error event
// is classified (unpageable content vs processing failure) and the banner
// renders the classifier's static copy + class-appropriate escape routes.
import { classifyPaginationFailure, type PaginationFailure } from "../reader/paginationFailure";
// Phase 5 Plan 05-02: annotation state seam (ANNO-01/05/06). The provider
// wraps the article body; the apiRef bridge lets this component's H/N handler
// call createHighlightFromSelection without consuming the context (a parent
// cannot useContext its own child's provider). The SelectionToolbar (Task 2)
// + NotePopover (Plan 05-03) consume useHighlightOverlay() directly as
// provider children.
import { HighlightOverlayProvider } from "../reader/annotations/HighlightOverlay";
import type { HighlightOverlayValue } from "../reader/annotations/HighlightOverlay";
// Issue #9 — the selection lifecycle (selection tracking, toolbar state,
// Gecko/WebKit saved-range restore, the keyboard routing matrix, focus-exit
// dismissal) lives behind the useSelectionToolbar hook; this route renders
// the toolbar purely from the returned controller state.
import { useSelectionToolbar } from "../reader/annotations/useSelectionToolbar";
import { useSlotEditing } from "../reader/annotations/useSlotEditing";
// Issue #196 — the active-theme base pair for the custom highlight tints
// (one resolver; the provider + toolbar + editor preview all share it).
import { highlightBases } from "../settings/highlightTint";
import { flippedAppearance } from "../settings/themeResolution";
// Phase 20 Plan 20-04 (IMG-03/IMG-06): per-article figure-asset resolution.
// The provider wraps the <article> element so BOTH the visible body
// (scrolling ArticleBody / paginated page fragments) and the hidden
// measurement body render from the ONE stable object-URL map — per-article
// resolution means deterministic geometry with no per-turn create/revoke
// churn, and measurement sees the same reserved figure boxes the visible
// pages will (decode is paint, never layout — D20-13).
import { AssetProvider } from "../content/assets/AssetProvider";
import { applyCorrections } from "../content/corrections/engine";
import { useChapterPrefetch } from "../reader/prefetch/useChapterPrefetch";
import { nearChapterEnd } from "../reader/prefetch/preparedChapters";
import { storedOffsetInShown } from "../content/corrections/positions";
import type { Correction } from "../content/schema";
import { loadCorrections } from "../persistence/correctionsStore";
import { CorrectionConsequencesDialog } from "../reader/CorrectionConsequencesDialog";
import { CorrectionsList } from "../reader/CorrectionsList";
import { useCorrectionCommands } from "../reader/useCorrectionCommands";
import { CorrectionView, type CorrectionViewHandle } from "../reader/CorrectionView";
import { SelectionToolbarHost } from "../reader/annotations/SelectionToolbarHost";
// Shared annotation panel for passage and drawer entry.
import { HighlightControls } from "../reader/annotations/HighlightControls";
// Issue #258 — Highlight adjusting's handles + bar.
import { AdjustHandles } from "../reader/annotations/AdjustHandles";
// ADR 0025 — Highlights and notes: docked in the margin band where there is
// room (a device setting), the modal sheet otherwise.
import {
  HighlightsAndNotes,
  NOT_SHOWN_ON_PRINTED_PAGE,
  focusDockedPanel,
  focusInDockedPanel,
} from "../reader/annotations/HighlightsAndNotes";
import type { ResolvedHighlight } from "../reader/annotations/useAnnotationState";
import { useDockBand } from "../reader/annotations/useDockBand";
import { stepHighlight } from "../reader/annotations/highlightsAndNotesModel";
import { visibleHighlightRect } from "../reader/annotations/notePlacement";
import { MarginNotes } from "../reader/annotations/MarginNotes";
import { BookmarkEditor } from "../reader/annotations/BookmarkEditor";
import { BookmarkMarks, bookmarkMarkFor } from "../reader/annotations/BookmarkMarks";
import { useBookmarks } from "../reader/annotations/useBookmarks";
// Issue #175 — the proportional drawer delete (issue #174 rules at the
// drawer's Delete button) reads note presence + resolves the post-delete
// focus target through the ONE shared helpers.
import { hasNoteContent } from "../annotations/noteText";
import { defaultSlotIndex } from "../annotations/highlightSlots";
import { deleteHighlightNearPassage, visibleMarkForId } from "../reader/annotations/highlightMarks";
// Reading details — tags and display details edited WHILE reading, in the
// same dialog the library row opens.
import { ReadingDetailsDialog } from "../ingestion/library/ReadingDetailsDialog";
import { ReaderBar } from "../reader/ReaderBar";
import { JUMP_DESTINATION_ATTRIBUTE } from "../reader/sectionSpy";
import { MarkReadAndClose } from "../reader/MarkReadAndClose";
// Phase 18 Plan 18-02 (ORNT-01/03/04/05): the non-modal TOC panel + the
// derived-entry type consumed by the mode-aware jump handler (the D5-11
// tail — canonical D-05 offsets, never page numbers or DOM identity).
import { TocPanel } from "../reader/TocPanel";
import type { TocEntry } from "../content/toc";
// Plan 09-05 (D9-06, PORT-03) — per-article "Export highlights": the fixed
// markdown template over this article's highlights+notes (collectHighlight
// Entries re-resolves the honest tri-state through the SHIPPED resolver —
// no forked resolution logic), a sanitizeFilename-derived download name, and
// a calm visually-hidden live-region announcement.
import {
  collectHighlightEntries,
  quoteMarkdown,
  renderArticleHighlights,
} from "../portability/markdown";
import { sanitizeFilename } from "../portability/zipSlip";
import { downloadBlob } from "../portability/download";
import { loadAllHighlights } from "../persistence/highlightsStore";
import { loadAllNotes } from "../persistence/notesStore";
// Plan 12-06 (ING-05 — D12-08 + D12-05): the epub-chapter context line +
// end-of-chapter navigation. Issue #8 — the Book record and the neighbor
// chapter context derive from the ONE LibrarySnapshot (snapshot.books +
// snapshot.chaptersByBook) instead of a per-open getBook + per-neighbor
// openArticle reads; a missing/corrupt book row still renders neither the
// line nor the nav (calm no-chrome read, never an error state). The
// "Chapter N" ordinal derives from the book's own TOC via chapterOrdinal
// (D12-06 — publisher intent is the unit of truth). Ordinary articles never
// reach the derivation (it gates on a book id: EPUB and, since #208, PDF
// book chapters).
import { bookTextProgress, chapterOrdinal } from "../ingestion/library/bookProgress";
// Issue #8 — the ONE library read model (book/neighbor context) + its ONE
// loading/status machine.
import { useLibrarySnapshot } from "../ingestion/library/useLibrarySnapshot";
// Plan 14-03 Task 2 (D14-02) — the per-destination document.title via the
// ONE shared helper (pageMeta owns the suffix, separator, and 64-char
// truncation; ArticleView never string-builds its own title tail).
import { setDocumentTitle } from "../ingestion/library/pageMeta";
// Plan 17-03 (META-02 downstream / D17-09) — the ONE effective-value
// derivation feeds every article-owned reader display site: document.title
// (standalone + the ARTICLE half of the chapter combo), byline, h1, and the
// per-article export filename (OQ5 pinned effective). The chapter-nav
// NEIGHBOR titles stay canonical (D17-06); the BOOK name (the chapter
// combo's book half, the book line, the assignment work name) reads the
// book's own derivation (issue #220).
import {
  effectiveBookTitle,
  effectiveTitle,
  effectiveAuthor,
  effectivePublishedAt,
  effectiveSourceUrl,
} from "../ingestion/library/effectiveMetadata";
import {
  annotationsNote,
  extractionNote,
  partialContentWarnings,
  PARTIAL_CONTENT_NOTE,
  readingOrderNote,
} from "./extractionNote";
// Issue #40 — the minimal speakable read-aloud path: the transport bar
// (Play/Pause/Stop, fixed bottom) + the engine hook. Listening is reading
// (ADR 0001): the listened canonical position drives the SAME shared
// location-save discipline as scroll/page turns, persists, restores, and
// marks the article finished when the last chunk completes by ear.
// Issue #42 — the spoken-word follower lives in ONE hook (useReadAloudFollow):
// marker state, the "never fight the reader" suspension, the follow effects,
// and the jump affordance + its notice. The route only wires the hook's
// outputs to the surface, the body, and the transport bar.
import { useReadAloud } from "../reader/useReadAloud";
import { useReadAloudFollow } from "../reader/useReadAloudFollow";
import { ReadAloudBar } from "../reader/ReadAloudBar";
import { formatIsoDate } from "../ingestion/library/formatDate";
import type { GraphemeRange } from "../annotations/unifiedHighlightSlicer";
import { isSameText, textStamp } from "../content/sameText";
import { ReadingActionsProvider } from "../content/render/ReadingActionsProvider";
import { useNoticeHide } from "../reader/useNoticeHide";
import { EmbedTranscriptNotice, useEmbedTranscriptAction } from "../reader/EmbedTranscriptNotice";
import { useFullPageReading } from "../reader/useFullPageReading";
import { FullPageExit } from "../reader/FullPageExit";
import { KeyboardShortcutsDialog } from "../reader/KeyboardShortcutsDialog";
import { SHORTCUTS_KEY, type ShortcutContext } from "../reader/readerShortcuts";
import { registerShortcutsOpener } from "../reader/shortcutsLauncher";
// Issue #246 — Add to list from the reader bar.
import { AddToListDialog, type AddToListReading } from "./collections/AddToListDialog";
import { PrintedPagesView, type PrintedPagesHandle } from "../reader/printedPages/PrintedPagesView";
import { shownBlockPages } from "../reader/printedPages/placement";
import { saveLastView, type PrintedPagesOwner } from "../persistence/printedPagesStore";

/**
 * 260820 giant-article freeze: the referentially-stable empty highlights
 * array for ArticleBody's memoized measurement-body call sites. An inline
 * `highlights={[]}` literal would defeat React.memo's identity comparator
 * (new array per render → full block-tree re-render on every progress /
 * pageState update in the owner). Module-level const: zero allocations,
 * stable identity across renders, semantically read-only.
 */
const EMPTY_HIGHLIGHTS: readonly ArticleBodyHighlight[] = [];

/**
 * Issue #98 (decision #96) — the corrupt-location honesty copy (ERROR kind
 * in the StatusRegion state-kind table): the restore did not land, named
 * calmly, with the truthful consequence (the article opens at the
 * beginning) and the next step (keep reading or scroll to find your place —
 * issue #98 review: an ERROR names a next step). Rendered as the
 * article-top .meta note AND announced through the dedicated
 * visually-hidden status region. Static — never interpolates storage error
 * detail (calm voice, no jargon).
 */
const CORRUPT_LOCATION_COPY =
  "Couldn't return to where you were. The saved reading position couldn't be read, so the article opened at the beginning. You can keep reading, or scroll to find your place.";

export interface ArticleViewProps {
  articleId: string;
  /**
   * Plan 10-03 (D10-03 / RECV-01.c): the /h/<highlightId> deep-link param
   * captured by parseHash (Plan 10-02). When present, a dedicated on-mount
   * jump effect waits out the three async settles (article load, highlight
   * resolution, first pagination commit), jumps to the highlight using the
   * existing D5-11 machinery, focuses the <mark>, and silently strips the
   * suffix via history.replaceState (never a location.hash assignment —
   * that would re-fire the router mid-view). Unresolvable ids are a calm
   * no-op (Pitfall 4). Undefined for normal opens — the effect does not
   * run and behavior is byte-identical to pre-10-03.
   */
  jumpHighlightId?: string;
  /** The same for a bookmark (the /b/<bookmarkId> route). */
  jumpBookmarkId?: string;
  /**
   * Issue #244 — the /c/<scope> chapter-assignment param captured by
   * parseHash: the literal "chapter" (a whole-article EPUB book chapter)
   * or a work structure's chapter destination id (ch-*). The assignment
   * scopes where reading starts and stops — paginated turns clamp at its
   * edges, read-aloud stops at its end — WITHOUT a substitute article or a
   * second saved position (ADR 0011). An unresolvable scope (unknown id, a
   * stale destination after a re-ingest) degrades calmly to ordinary
   * whole-work reading. Undefined for normal opens — byte-identical
   * behavior.
   */
  chapterScope?: string;
  /**
   * Issue #247 — the /col/<collectionId>/<entryId> collection-context
   * params captured by parseHash: WHICH collection entry this open serves.
   * NAVIGATION CONTEXT ONLY (ADR 0011 — never a second saved position): the
   * ids anchor the end-of-entry card's orientation line ("Reading k of n")
   * and the explicit Next-reading action, both re-derived from the CURRENT
   * collection row + snapshot on every change, so edits and reading
   * elsewhere cannot strand them. A missing collection, a vanished entry,
   * or an unloaded library degrades calmly to plain reading (no collection
   * chrome). Undefined for normal opens — byte-identical behavior.
   */
  collectionId?: string;
  collectionEntryId?: string;
  /**
   * Phase 5 Plan 05-03 (D5-09): annotations drawer open state — owned by App
   * (same lifting pattern as settingsOpen) so Header (the trigger) and this
   * component (which mounts the drawer + handles navigate-back close) share
   * one source of truth.
   */
  drawerOpen: boolean;
  /** Issue #212 — the reader bar's Highlights and notes trigger (App's toggle). */
  onToggleDrawer: () => void;
  /** Phase 5 Plan 05-03: close the drawer (App's setter). */
  onCloseDrawer: () => void;
  /**
   * Reading details open state, owned by App so Header (the details
   * trigger) and this component (which mounts the dialog) share one source
   * of truth. Save, Cancel, and Esc route back through onCloseDetails.
   */
  detailsOpen: boolean;
  /** Issue #212 — the reader bar's pencil (App's toggle). */
  onToggleDetails: () => void;
  /** Close Reading details (App's setter). */
  onCloseDetails: () => void;
  /**
   * Phase 18 Plan 18-02 (D18-02 — the detailsOpen pattern): TOC panel open
   * state, owned by App so Header (the toc-trigger) and this component
   * (which mounts the TocPanel + owns the controlled popover seam) share one
   * source of truth. Every close path routes through the ONE toggle-event
   * seam below → onCloseToc (rule 18: view swaps close the panel through
   * the same seam via App's [view] reset).
   */
  tocOpen: boolean;
  /** Issue #212 — the reader bar's Contents trigger (App's toggle). */
  onToggleToc: () => void;
  /** Plan 18-02: close the TOC panel (App's setter). */
  onCloseToc: () => void;
  /** Issue #212 — Settings is App's panel; the reader bar's gear opens it. */
  settingsOpen: boolean;
  onOpenSettings: () => void;
  /**
   * Plan 13-04 (D13-15): App's in-app navigation flag — true once an in-app
   * hashchange routed AFTER initial mount. Drives the BackToLibrary
   * affordance's history.back() vs "#/" fallback choice (Pitfall 7 — a
   * fresh deep-link tab must never exit the app on back).
   */
  hasAppHistory: boolean;
}

/** The article with `saved`'s reader-owned details (display overrides and
 * tags) in place of its own — absent keys stay absent (a cleared override
 * shows the canonical value). Blocks and everything else come from `base`. */
function withReaderDetails(base: CanonicalArticle, saved: CanonicalArticle): CanonicalArticle {
  const {
    readerTitle: _title,
    readerAuthor: _author,
    readerPublishedAt: _published,
    readerSourceUrl: _source,
    tags: _tags,
    ...rest
  } = base;
  return {
    ...rest,
    ...(saved.readerTitle !== undefined ? { readerTitle: saved.readerTitle } : {}),
    ...(saved.readerAuthor !== undefined ? { readerAuthor: saved.readerAuthor } : {}),
    ...(saved.readerPublishedAt !== undefined
      ? { readerPublishedAt: saved.readerPublishedAt }
      : {}),
    ...(saved.readerSourceUrl !== undefined ? { readerSourceUrl: saved.readerSourceUrl } : {}),
    ...(saved.tags !== undefined ? { tags: saved.tags } : {}),
  };
}

/**
 * Return focus to a reader bar control. On narrow bars the folding tools sit
 * in the "More reading tools" panel; when the control is folded away (no
 * layout box), focus the disclosure that holds it instead — never <body>.
 */
function focusBandControl(selector: string): void {
  const target = document.querySelector<HTMLElement>(selector);
  if (target && target.getClientRects().length > 0) {
    target.focus({ preventScroll: true });
    return;
  }
  document
    .querySelector<HTMLElement>(".reader-bar-overflow-toggle")
    ?.focus({ preventScroll: true });
}

/**
 * Issue #215 — the destination mark (CONTEXT.md **Contents entry**): a
 * Contents heading jump marks its heading so, in pages, the reader sees which
 * heading on the page they jumped to (app.css paints it on the paginated
 * surface only). The mark lasts while the heading holds the jump's focus and
 * leaves with it. Idempotent across the settle guard's double call: a marked
 * heading already has its blur listener.
 */
function markDestination(el: HTMLElement): void {
  if (el.classList.contains("destination-mark")) return;
  el.classList.add("destination-mark");
  el.addEventListener("blur", () => el.classList.remove("destination-mark"), { once: true });
}

function formatDate(iso: string): string {
  // The ONE date voice (formatIsoDate) — medium style.
  return formatIsoDate(iso, "medium");
}

// queryBlocks moved to reader/restoreLocation.ts (issue #42 review): every
// offset↔DOM consumer — this route, useScrollSave, the read-aloud follower —
// shares ONE selector with ONE history note (the PAGE-01 double-count fix).

/** A pending Reading mode switch (D4-10 + issue #257): the passage offset
 * the other surface opens at, plus the reader's line and selection when the
 * toggle could read them. */
interface ModeSwap {
  readonly from: ReadingMode;
  readonly offset: number;
  readonly line?: ReadingLine | null;
  readonly selection?: CarriedSelection | null;
}

/** Whether the page on screen holds `offset` (issue #310). */
function surfaceShows(
  surface: PaginatedSurfaceHandle | null,
  offset: number,
  article: CanonicalArticle,
): boolean {
  const pages = surface?.getPages() ?? null;
  const page = surface?.getState()?.page;
  if (!surface || !pages || page === undefined) return false;
  if (surface.containsOffset?.(offset) === false) return false; // another window
  return fragmentContainingOffset(pages, offset, article) === page - 1;
}

/** A switch waiting for the other surface, and what its scrolling landing
 * recorded. `landedLine` is where the passage landed when no line came along
 * (issue #310), so switching back returns to it. */
interface SwapArrival extends ModeSwap {
  readonly to: ReadingMode;
  landedScrollY?: number;
  landedLine?: ReadingLine;
}

/**
 * Plan 04-09 (PAGE-01 round-trip fix): check if two article-global grapheme
 * offsets fall within the SAME article block. Used by handleToggleMode to
 * decide whether to prefer the precise paginated-mode anchor over the
 * block-level scrolling-mode anchor when returning scrolling→paginated.
 * Walks article.blocks accumulating per-block grapheme lengths + BLOCK_SEPARATOR
 * (same accumulation as pageStartGlobalOffset / computeTopVisibleOffset).
 */
function sameBlock(article: CanonicalArticle, offsetA: number, offsetB: number): boolean {
  let blockStart = 0;
  for (const block of article.blocks) {
    const blockLen = blockGraphemeLength(block, article.lang);
    const blockEnd = blockStart + blockLen;
    const aInBlock = offsetA >= blockStart && offsetA <= blockEnd;
    const bInBlock = offsetB >= blockStart && offsetB <= blockEnd;
    if (aInBlock && bInBlock) return true;
    if (aInBlock || bInBlock) return false; // different blocks
    blockStart = blockEnd + BLOCK_SEPARATOR.length;
  }
  return false;
}

/** Issue #244 — the ONE assignment-end card (the review-promoted third
 * render copy): the chapter's honest end line + the explicit
 * continue-the-underlying-work action (never an automatic advancement into
 * the work's next chapter, never the next collection entry). `pagePlacement`
 * opts into the paginated fixed chrome band (`chapter-nav-page`); the
 * default is in-flow (the scrolling boundary slot / the chapter-nav
 * position). The work name falls back to "the work" once, HERE — the three
 * call sites can never drift apart again. */
function AssignmentEndNav({
  chapterTitle,
  workTitle,
  onContinue,
  pagePlacement = false,
}: {
  chapterTitle: string;
  workTitle: string | null;
  onContinue: () => void;
  pagePlacement?: boolean;
}) {
  return (
    <nav
      className={`chapter-nav chapter-nav-next assignment-end-nav${pagePlacement ? " chapter-nav-page" : ""}`}
      aria-label="End of this chapter"
    >
      <p className="assignment-end-line">End of “{chapterTitle}”.</p>
      <button type="button" className="btn btn-quiet chapter-next" onClick={onContinue}>
        Continue reading {workTitle ?? "the work"}
      </button>
    </nav>
  );
}

/** Issue #57 — keys that scroll the page (reading on from the notes). */
/** What a bookmark's editor opens beside: the entry it was opened from, else
 *  the mark by the text. */
function bookmarkAnchorRect(bookmarkId: string): DOMRect | null {
  const entry = document.activeElement?.closest<HTMLElement>(".hn-entry");
  const el = entry?.dataset.bookmarkId === bookmarkId ? entry : bookmarkMarkFor(bookmarkId);
  return el?.getBoundingClientRect() ?? null;
}

const SCROLL_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", " ", "Home", "End"]);

/** Spec #68 / #71 — a stable empty corrections list (the pass-through). */
const NO_CORRECTIONS: readonly Correction[] = Object.freeze([]);

/** Issue #257 — how long a Reading mode switch holds scroll saves while the
 * other surface mounts and lands (the landing then holds them while the
 * window stays where it put it). A bound, so a switch that never arrives
 * cannot silence saving. */
const SWAP_SAVE_HOLD_MS = 2000;
/** Issue #257 — how far the window may sit from a scrolling landing and
 * still count as "where the switch put it" (WebKit settles a fractional
 * landing up to a pixel off a frame later). Any reader scroll moves further. */
const SWAP_LANDING_SLACK_PX = 2;

export function ArticleView({
  articleId,
  jumpHighlightId,
  jumpBookmarkId,
  chapterScope,
  collectionId,
  collectionEntryId,
  drawerOpen,
  onToggleDrawer,
  onCloseDrawer,
  detailsOpen,
  onToggleDetails,
  onCloseDetails,
  tocOpen,
  onToggleToc,
  onCloseToc,
  settingsOpen,
  onOpenSettings,
  hasAppHistory,
}: ArticleViewProps) {
  const [starterRemoved, setStarterRemoved] = useState(false);
  const [articleReload, setArticleReload] = useState(0);
  useEffect(() => {
    if (articleId !== STARTER_ARTICLE_ID || !starterRemoved) return;
    return onLibrarySnapshotInvalidated(() => setArticleReload((value) => value + 1));
  }, [articleId, starterRemoved]);
  // Spec #68 / issue #71 — the original as stored, plus its ordered
  // corrections; `article` (what every reading surface reads) is the
  // correction engine's corrected article — the original object itself
  // when there are no corrections. Memoized on the corrections change, so
  // measurement/pagination key on a stable identity.
  const [originalArticle, setArticle] = useState<CanonicalArticle | null>(null);
  const [corrections, setCorrections] = useState<readonly Correction[]>(NO_CORRECTIONS);
  const correctionsResult = useMemo(
    () => (originalArticle ? applyCorrections(originalArticle, corrections) : null),
    [originalArticle, corrections],
  );
  const article = correctionsResult?.article ?? null;
  // Reading details saved while reading: the reader-owned display fields
  // and tags, layered over the article for DISPLAY only. The loaded
  // original keeps its identity — every arrival-keyed effect (the restore
  // above all) keys on it, and a details save is not a new arrival — so the
  // title, byline, and source link update in place without moving the
  // reader or their focus. A fresh load reads the saved row itself.
  const [savedDetails, setSavedDetails] = useState<CanonicalArticle | null>(null);
  const shown = useMemo(
    () =>
      article && savedDetails?.id === article.id
        ? withReaderDetails(article, savedDetails)
        : article,
    [article, savedDetails],
  );
  const detailsArticle = useMemo(
    () =>
      originalArticle && savedDetails?.id === originalArticle.id
        ? withReaderDetails(originalArticle, savedDetails)
        : originalArticle,
    [originalArticle, savedDetails],
  );
  const correctionsResultRef = useRef(correctionsResult);
  correctionsResultRef.current = correctionsResult;
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  // Phase 18 Plan 18-03 (ORNT-06, D18-05/08): the restoration marker mount
  // state — replaces the retired ResumeBanner's showResumeBanner flag. The
  // marker mounts ONLY when a reopen-restore genuinely landed (a saved
  // LocationRecord existed AND the restore resolved this mount); the offset
  // is the saved record's value and the mode is the mode the restore landed
  // in. Never on first open with no location, never on TOC jumps (their cue
  // is focus-on-heading), never on Highlights deep-links (jumpPendingRef
  // suppresses the restore effect entirely).
  const [restorationMarker, setRestorationMarker] = useState<{
    offset: number;
    mode: "scrolling" | "paginated";
  } | null>(null);
  // One-shot guard (the shipped previous-value comparison pattern): the
  // restore effect may re-run (StrictMode twin-mount, effect re-entry) —
  // only the FIRST resolution per article mounts the marker, keeping twin
  // runs idempotent (rule 17).
  const restorationMarkerArticleRef = useRef<CanonicalArticle | null>(null);
  const [progress, setProgress] = useState(0);

  // Plan 12-06 (D12-08 + D12-05) + Issue #8 — the epub-chapter context,
  // derived from the ONE LibrarySnapshot in the render body. chapterContext
  // holds the resolved Book, the derived neighbor chapter ids (next/prev
  // within the book's ordered TOC), and the neighbor titles for the nav's
  // lighter span (null → the bare "Next chapter" / "Previous chapter"
  // text); null renders NEITHER the context line NOR the chapter nav
  // (tolerant lookup — a missing/corrupt book record is a calm no-chrome
  // read, never an error state). The snapshot hook owns the load + status:
  // while the snapshot is unsettled the context is null (no stale flash —
  // the old per-open state resets are structurally impossible now).
  const { status: libraryStatus, snapshot } = useLibrarySnapshot();
  // Issue #88 — "Add transcript to library" on a YouTube embed card: the
  // library snapshot answers "already in your library" before any request.
  const embedTranscript = useEmbedTranscriptAction(
    libraryStatus === "ready" ? snapshot.articles : undefined,
    articleId,
  );
  // Issue #238 — the whole-book chapter-handoff state machine (see the hook
  // header). Ref-backed: safe to call from event handlers and effects
  // across the article swaps this component survives.
  const cancelReadAloudContinuationRef = useRef<() => void>(() => {});
  const handoff = useBookHandoff(() => cancelReadAloudContinuationRef.current());
  const chapterContext = useMemo<{
    book: Book;
    prevId: string | undefined;
    nextId: string | undefined;
    prevTitle: string | null;
    nextTitle: string | null;
    /** The book's existing chapters in book order — Contents' chapter rows. */
    chapters: { id: string; title: string }[];
  } | null>(() => {
    if (libraryStatus !== "ready") return null;
    const meta = article?.ingestionMeta;
    if (!article || !meta?.bookId) return null;
    // Tolerant book lookup over the snapshot's fail-quiet books list: a
    // missing/corrupt row is simply absent → no line, no nav.
    const book = snapshot.books.find((b) => b.id === meta.bookId);
    if (!book) return null;
    // Issue #238 — neighbors are the neighboring EXISTING chapters in book
    // order (the acceptance's "next/previous existing chapter"): the
    // declared TOC provides the order, the snapshot's chapter partition
    // (chaptersByBook — load-order, re-sorted here) provides existence. A
    // partial import (a declared chapter with no article row) is skipped
    // rather than linked into a couldn't-open surface, and the whole-book
    // turn seam never targets a chapter the reader cannot open. A chapter
    // outside the record still gets no links (never a self-reference); the
    // context line's ordinal stays the declared-TOC chapterOrdinal (D12-06).
    const chapters = snapshot.chaptersByBook.get(meta.bookId) ?? [];
    const existingIds = book.chapterArticleIds.filter((id) => chapters.some((c) => c.id === id));
    const pos = existingIds.indexOf(article.id);
    const prevId = pos > 0 ? existingIds[pos - 1] : undefined;
    const nextId = pos >= 0 && pos < existingIds.length - 1 ? existingIds[pos + 1] : undefined;
    // Neighbor titles from the snapshot's chapter partition (the composite
    // library) — a row missing from the library (partial import) renders
    // the bare "Next chapter" / "Previous chapter" text, the old tolerant
    // loadTitle discipline without the per-neighbor reads.
    const titleOf = (id: string | undefined): string | null =>
      id ? (chapters.find((c) => c.id === id)?.provenance.title ?? null) : null;
    return {
      book,
      prevId,
      nextId,
      prevTitle: titleOf(prevId),
      nextTitle: titleOf(nextId),
      chapters: existingIds.map((id) => ({ id, title: titleOf(id) ?? "Untitled chapter" })),
    };
  }, [article, libraryStatus, snapshot]);

  // Issue #247 — the collection reading context (the /col/ route params →
  // the end-of-entry card's input). NAVIGATION CONTEXT ONLY (ADR 0011): the
  // derivation re-reads the CURRENT collection row on every snapshot
  // invalidation and resolves entries through the ONE shared algebra, so
  // order edits, membership changes, and completion corrections (from this
  // session or elsewhere) refresh the orientation and the Next-reading
  // target live. A missing collection, a vanished anchor entry, or an
  // unsettled library is null — plain reading, no collection chrome.
  const collectionLookup = useMemo(() => entryLookupFromSnapshot(snapshot), [snapshot]);
  const collectionContext = useCollectionReadingContext({
    collectionId,
    collectionEntryId,
    libraryReady: libraryStatus === "ready",
    lookup: collectionLookup,
  });
  // The context the whole-book crossings carry (a page turn, a chapter
  // link, a read-aloud handoff stay WITHIN the same entry — the entry is
  // the WHOLE book). Explicit continue-the-work navigations omit it.
  const collectionRouteContext = useMemo<CollectionRouteContext | null>(
    () =>
      collectionContext !== null && collectionId !== undefined && collectionEntryId !== undefined
        ? { collectionId, entryId: collectionEntryId }
        : null,
    [collectionContext, collectionId, collectionEntryId],
  );

  // Plan 12-06 (D12-05): the paginated surface's current {page, total},
  // mirrored from onAnchorChange (which fires on every page/pages commit) so
  // the chapter nav can mount the Next link ONLY on the final page and the
  // Previous link ONLY on the first page — never permanent chrome.
  const [pageState, setPageState] = useState<PageState | null>(null);
  // Issue #236 — the work's stable chapter/reading-part structure: a saved
  // snapshot is frozen (validated against canonical content); a legacy
  // record derives immediately and persists lazily in the background (never
  // blocking, failures disclosed by the hook). Orientation derives from the
  // committed page's canonical anchor offset — content positions, never
  // page numbers — so typography changes repaginate without moving it.
  const workStructure = useWorkStructure(article);
  // Issue #244 — the chapter assignment: the route's /c/<scope> resolved
  // against THIS article (the same structure resolution the collection
  // surfaces validated the target against). Null (or a null-resolving
  // scope — a stale destination after a re-ingest, a hand-typed garbage
  // scope) is ordinary whole-work reading: calm degradation, never a dead
  // end. The memo re-derives when the structure settles — a first open
  // derives synchronously, so the assignment exists from the same commit
  // the article does.
  const assignment: ChapterAssignment | null = useMemo(() => {
    if (article === null || chapterScope === undefined) return null;
    return resolveChapterAssignment(article, workStructure.structure, chapterScope);
  }, [article, workStructure.structure, chapterScope]);
  // Issue #246 — Add to list (the reader bar's button): the reading being
  // read is what joins the list — the chapter, when one is being read (an
  // EPUB chapter, or a work chapter the route assigns), else the whole
  // article (ADR 0011: the entry references it, nothing is copied).
  const [addToListOpen, setAddToListOpen] = useState(false);
  const addToListReading: AddToListReading | null = useMemo(() => {
    if (article === null) return null;
    const bookId = article.ingestionMeta?.bookId;
    if (bookId !== undefined) {
      return {
        target: { kind: "book-chapter", bookId, articleId: article.id },
        title: effectiveTitle(article),
      };
    }
    if (assignment?.kind === "destination" && assignment.destination !== undefined) {
      return {
        target: {
          kind: "work-chapter",
          articleId: article.id,
          destinationId: assignment.destination.id,
        },
        title: assignment.title,
      };
    }
    return { target: { kind: "article", articleId: article.id }, title: effectiveTitle(article) };
  }, [article, assignment]);
  // Issue #246 — the shared-completion seam: the chapter-transition
  // writer (issue #17 — the reader shows no chapter status). The ALGEBRA —
  // which reading move completes which chapter — is noteReadingMove below;
  // the hook owns persistence, once-per-mount dedupe, and failure honesty.
  const chapterCompletion = useChapterCompletion(article, workStructure.structure);
  /** Issue #246 — the ONE reading-move classifier: a FORWARD move under a
   * reading cause (manual page turn, reader scroll, the voice) crossing a
   * chapter's canonical END completes that chapter. A destination
   * assignment completes its own chapter when its end is crossed. Whole-
   * article assignment scopes complete via the article's own location
   * contract — no record write here. Jumps/restores/landings never call
   * this (their callers gate on the reading cause); layout reflows report
   * cause "layout" and never reach it. */
  const noteReadingMove = useCallback(
    (prevOffset: number, nextOffset: number) => {
      if (article === null || nextOffset <= prevOffset) return;
      if (assignment !== null) {
        const destination = assignment.kind === "destination" ? assignment.destination : undefined;
        if (
          destination !== undefined &&
          assignment.endOffset > prevOffset &&
          assignment.endOffset <= nextOffset
        ) {
          chapterCompletion.completeChapter(destination.id);
        }
        return;
      }
      const structure = workStructure.structure;
      if (structure === null) return;
      // ONE chapter per move (content/completion.ts — a leap credits only
      // the chapter the reader was in; streams accumulate the rest).
      const completed = chapterCompletedByMove(prevOffset, nextOffset, structure.destinations);
      if (completed !== null) chapterCompletion.completeChapter(completed);
    },
    [article, assignment, workStructure.structure, chapterCompletion],
  );
  // Issue #246 — the paginated surface's manual-turn signal (onUserTurn —
  // chevrons, keyboard, swipe; programmatic turnToPage paths never fire it).
  // Consumed by the next "navigation"-cause anchor report: that pairing is
  // a genuine reading move. Restores and jumps report navigation WITHOUT
  // this flag and complete nothing.
  const manualTurnRef = useRef(false);
  // Latest-ref mirrors (the route's standard pattern): the scrolling capture
  // reads the classifier through refs so a completion write's re-render
  // never re-registers the scroll listener.
  const noteReadingMoveRef = useRef(noteReadingMove);
  noteReadingMoveRef.current = noteReadingMove;
  const completeChapterRef = useRef(chapterCompletion.completeChapter);
  completeChapterRef.current = chapterCompletion.completeChapter;
  const assignmentRef = useRef(assignment);
  assignmentRef.current = assignment;
  // Issue #246 — programmatic-scroll suppression for the SCROLLING capture:
  // jumpToOffset's instant scrollIntoView/scrollTo fires one scroll event
  // whose prev→next leap is a JUMP, not reading. Every programmatic scroll
  // arms this gate; suppressed scrolls extend it until 250ms of drawn
  // quiet (issue #296 — a stalled page is not a quiet one). A fresh wheel,
  // touch, pointer or step-key input releases the gate immediately, so a
  // long native navigation glide cannot fabricate completion and a reader
  // can interrupt it with real reading.
  const [navigationScrollGate] = useState(createNavigationScrollGate);
  const markProgrammaticScroll = navigationScrollGate.arm;
  useEffect(() => () => navigationScrollGate.release(), [navigationScrollGate]);
  /** Issue #246 — the ONE programmatic-jump seam: EVERY reader jump routes
   * through here so the scrolling capture's suppression is armed by
   * construction — a future jump caller cannot forget the gate (a bare
   * jumpToOffset call is for reading-cause paths only). */
  const jumpProgrammatically = useCallback(
    (jumpArticle: CanonicalArticle, offset: number, input: JumpToOffsetInput) => {
      markProgrammaticScroll();
      jumpToOffset(jumpArticle, offset, input);
    },
    [markProgrammaticScroll],
  );
  // The paginated adapter's source windows: the assignment clamps the
  // whole-article tiling to the chapter's canonical range (empty → undefined
  // keeps the ordinary derivation; assignment opens always have windows —
  // the destination validated against the article). Memoized so the
  // adapter's identity-keyed re-bind effect stays quiet.
  const assignmentWindowList = useMemo(() => {
    if (article === null || assignment === null) return undefined;
    const windows = assignmentWindows(article, assignment.startOffset, assignment.endOffset);
    return windows.length > 0 ? windows : undefined;
  }, [article, assignment]);
  const structureOrientationLabel = useMemo(
    () =>
      article === null
        ? ""
        : orientationLabelFor(article, workStructure.structure, pageState?.anchorOffset),
    [article, workStructure.structure, pageState?.anchorOffset],
  );
  // Issue #238 — book-chapter orientation: for an epub chapter the honest
  // "chapter" unit is the book's own TOC (D12-06 — publisher intent), so
  // the label reads "Chapter N of M" over the whole book. The article-
  // internal structure label is suppressed for chapters: its heading-
  // derived "Chapter" pieces would collide with the book ordinal (a
  // chapter's h2 sections are not chapters of the book). Standalone works
  // keep the issue #236 label unchanged; a single-chapter book stays
  // silent (spare-chrome silence — the ordinal says nothing the h1 and
  // the context line don't already say).
  const bookOrientationLabel = useMemo(() => {
    if (chapterContext === null || article === null) return "";
    const total = chapterContext.book.chapterArticleIds.length;
    const ordinal = chapterOrdinal(chapterContext.book, article.id);
    return total > 1 && ordinal > 0 ? `Chapter ${ordinal} of ${total}` : "";
  }, [chapterContext, article]);
  const orientationLabel =
    chapterContext !== null ? bookOrientationLabel : structureOrientationLabel;
  // Overall positional progress (0–100) from canonical offsets — the same
  // currency the progress hairline paints — carried on turn announcements
  // for screen-reader readers (the hairline is aria-hidden).
  const orientationPercent = useMemo(() => {
    const anchor = pageState?.anchorOffset;
    if (article === null || anchor === undefined) return undefined;
    // The shipped offset→ratio shape (REUSE-DO-NOT-FORK — progress.ts owns
    // the offset-drift class); 0-100 for the announce sentence.
    return Math.round(offsetProgressRatio(article, anchor) * 100);
  }, [article, pageState?.anchorOffset]);

  // Phase 5 Plan 05-02 (ANNO-01/05/06): annotation state seam. The apiRef
  // bridge lets this component's H/N keydown handler call
  // createHighlightFromSelection. The provider populates apiRef.current
  // synchronously during render; the handler reads the latest value via the
  // mutable ref. SelectionToolbar (Task 2) consumes via useHighlightOverlay().
  const highlightApiRef = useRef<HighlightOverlayValue | null>(null);
  // Polite live region for annotation announces (D5-12, A11Y-08). Concise
  // copy: "Highlight saved." / "Highlight deleted." Rendered as a visually-
  // hidden role=status region so it announces to AT without visual clutter.
  const [annotationAnnouncement, setAnnotationAnnouncement] = useState<string | null>(null);
  const bookmarksApi = useBookmarks(article);
  const bookmarksRef = useRef(bookmarksApi);
  bookmarksRef.current = bookmarksApi;
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [locatedBookmarkId, setLocatedBookmarkId] = useState<string | null>(null);
  const locatedTimerRef = useRef<number | undefined>(undefined);
  const addingBookmarkRef = useRef(false);
  const arriveAtBookmarkRef = useRef<(bookmarkId: string, focusBlock: boolean) => void>(() => {});

  // Plan 09-05 (D9-06, PORT-03): per-article highlights export state. The
  // busy flag disables the header button while a download is in flight; the
  // announcement carries the result through a SECOND visually-hidden
  // role=status region (below) so export messages never clobber in-flight
  // annotation announces (mirrors the annotationAnnouncement pattern).
  const [exportingHighlights, setExportingHighlights] = useState(false);
  const [exportAnnouncement, setExportAnnouncement] = useState<string | null>(null);

  // Issue #98 (decision #96) — corrupt-location honesty. When the saved
  // location row for this [articleId+revision] fails its Zod parse at
  // restore time, the reader hears AND sees one calm sentence: the restore
  // did not land, reading proceeds from the top. `restoreNote` renders the
  // visible quiet line in the article-top meta; `restoreAnnouncement`
  // rides its own visually-hidden status region so the two never clobber
  // the annotation/export announces. Reset per article in the restore
  // effect below (the only writer).
  const [restoreNote, setRestoreNote] = useState<string | null>(null);
  const [restoreAnnouncement, setRestoreAnnouncement] = useState<string | null>(null);

  // Issue #236 — structural-snapshot persistence honesty (the issue #98
  // shape). The lazy lazy-save of a derived structure is auxiliary — reading
  // NEVER blocks on it — but a genuine storage failure is not silent: one
  // calm visible line in the article-top meta plus its own polite status
  // region announce (never clobbering the annotation/export/restore
  // regions). A revision-stale refusal is NOT a failure — the next open
  // derives for the new revision and saves — so it stays console-level.
  // Reset per article (the hook re-attempts once per revision).
  const structureSaveFailed = workStructure.saveOutcome === "write-failed";
  const structureSaveNote: string | null = structureSaveFailed
    ? "Saving the reading structure for this article didn't work. Reading still works the same."
    : null;
  const structureSaveAnnouncement: string | null = structureSaveFailed
    ? "Saving the reading structure didn't work. Reading still works the same."
    : null;

  // Issue #246 — a failed transition write is disclosed, never silent and
  // never blocking (the structure-note register): reading continues, and
  // the completion can be corrected explicitly from the collection. ONE
  // string — the visible note and the polite announce say the same thing.
  const COMPLETION_SAVE_FAILURE =
    "Saving your chapter reading progress didn't work. Reading still works the same.";
  const completionSaveNote: string | null = chapterCompletion.saveFailed
    ? COMPLETION_SAVE_FAILURE
    : null;
  const completionSaveAnnouncement: string | null = chapterCompletion.saveFailed
    ? COMPLETION_SAVE_FAILURE
    : null;

  // ── Phase 18 Plan 18-02: the TOC controlled seam (Pattern 1, adapted
  // from the tag popover above for popover="manual" — the first non-dialog
  // overlay; D18-01). Three coordinated pieces, and only these:
  //   (a) prop ↔ shown-state sync (captures the trigger BEFORE showPopover),
  //   (b) the ONE toggle-event close seam (state reset + focus restore),
  //   (c) the outside-pointerdown dismissal (every width).
  // TocPanel owns its own manual-Esc keydown (routes into hidePopover, so
  // Esc lands in the same seam) and the entry-activation onActivate below.
  const tocPanelRef = useRef<HTMLDivElement>(null);
  const tocTriggerRef = useRef<HTMLElement | null>(null);

  // (a) Sync the tocOpen prop with the popover's shown state. When opening,
  // capture document.activeElement as the trigger BEFORE showPopover() so
  // the close seam can restore it (Pitfall 1). StrictMode-safe via the
  // :popover-open checks (rule 17 — twin-mount runs are idempotent).
  useEffect(() => {
    const el = tocPanelRef.current;
    if (!el) return;
    if (tocOpen && !el.matches(":popover-open")) {
      // WebKit does not focus a clicked button, so a pointer open leaves
      // focus on <body>: fall back to the header trigger itself.
      const active = document.activeElement as HTMLElement | null;
      tocTriggerRef.current =
        active && active !== document.body
          ? active
          : document.querySelector<HTMLElement>(".toc-trigger");
      el.showPopover();
    } else if (!tocOpen && el.matches(":popover-open")) {
      el.hidePopover(); // fires the same toggle event as every other path
    }
  }, [tocOpen]);

  // (b) The ONE close seam: trigger toggle, Esc (via TocPanel's keydown),
  // entry activation (handleTocJump), the outside pointerdown
  // below, and view swaps (App's [view] reset → prop false → (a)'s
  // hidePopover) ALL funnel through this single toggle listener — state
  // reset + focus-restore-to-trigger fire exactly once per close. There is
  // deliberately NO second focus-restore path (the Pattern 1 anti-pattern).
  useEffect(() => {
    const el = tocPanelRef.current;
    if (!el) return;
    const handleToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") {
        onCloseToc();
        tocTriggerRef.current?.focus();
      }
    };
    el.addEventListener("toggle", handleToggle);
    return () => el.removeEventListener("toggle", handleToggle);
  }, [onCloseToc]);

  // (c) Outside dismissal at every width: the panel is a dropdown, not a
  // persistent rail. A pointerdown outside the panel (and outside the
  // trigger) closes it through the seam. On the page, that gesture ONLY
  // closes — swallowGesture eats it, so it never turns a page, follows a
  // link, starts a selection, or moves focus. In the app header or the
  // reader bar the gesture closes AND reaches its control: the reader asked
  // for another tool, not merely to put this one away. Capture phase on window, so the
  // page's own pointer handlers never see a swallowed gesture.
  useEffect(() => {
    if (!tocOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const el = tocPanelRef.current;
      const target = event.target;
      if (!el || !(target instanceof Element)) return;
      if (el.contains(target)) return;
      // The trigger toggles the panel itself. Match it by element, never by
      // the captured focus target (in WebKit that can be <body>, which
      // would contain every click).
      if (target.closest(".toc-trigger")) return;
      if (!target.closest(".app-header, .reader-bar")) swallowGesture(event);
      el.hidePopover(); // routes through the one toggle seam
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [tocOpen]);

  // (d) Manual Esc, the trigger half (UI-SPEC rule 3: "a keydown handler on
  // the open panel (and the trigger) routes Esc through hidePopover()").
  // TocPanel's own onKeyDown covers focus-inside-the-panel; this seam covers
  // focus on the TRIGGER — which is exactly where focus rests when Esc
  // arrives before the panel's open-focus rAF lands (the click that opened
  // the panel focused the trigger first). Scoped to those two targets only:
  // never a page-wide Esc hijack. preventDefault + hidePopover route into
  // the ONE close seam like every other path.
  useEffect(() => {
    if (!tocOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const el = tocPanelRef.current;
      const target = event.target;
      if (!el || !(target instanceof Node)) return;
      const inPanel = el.contains(target);
      const onTrigger = tocTriggerRef.current?.contains(target) ?? false;
      if (!inPanel && !onTrigger) return;
      event.preventDefault();
      el.hidePopover(); // routes through the one toggle seam
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [tocOpen]);

  // The highlight counts behind the reader bar's Highlights and notes badge
  // and the open-announce below. The provider reports them (onHighlightCounts)
  // because highlights resolve asynchronously, after this route may have
  // rendered for the last time.
  const [annotationCount, setAnnotationCount] = useState(0);
  const [unresolvedHighlightsCount, setUnresolvedHighlightsCount] = useState(0);
  const handleHighlightCounts = useCallback((total: number, unresolved: number) => {
    setAnnotationCount(total);
    setUnresolvedHighlightsCount(unresolved);
  }, []);

  // Phase 5 Plan 05-04 (D5-04 / ANNO-07 — one-time open-announce): after the
  // eager batch-resolve completes on article open, count highlights that
  // resolved to "ambiguous" or "orphan" (the reader's anchor engine could
  // not confidently relocate them). If N ≥ 1, fire a ONE-TIME polite
  // `.status` announce: "{N} highlight(s) couldn't be relocated." The guard
  // ref prevents re-announcing on every provider re-render (CRUD, debounced
  // note save, etc.) — the announce fires ONCE per article-open and is reset
  // on article swap (by the load effect below).
  // The reader is NOT interrupted (the drawer does not auto-open); the
  // announce directs them to it (UI-SPEC §Interaction 30 / §Copywriting).
  const unresolvedAnnouncedRef = useRef(false);
  useEffect(() => {
    if (unresolvedAnnouncedRef.current) return;
    // Zero while loading and after an article swap (the load effect resets
    // it); the eager batch-resolve then reports the resolved set.
    if (unresolvedHighlightsCount < 1) return;
    unresolvedAnnouncedRef.current = true;
    const formatter = new Intl.NumberFormat(navigator.language);
    const noun = unresolvedHighlightsCount === 1 ? "highlight" : "highlights";
    setAnnotationAnnouncement(
      `${formatter.format(unresolvedHighlightsCount)} ${noun} couldn't be relocated.`,
    );
  }, [unresolvedHighlightsCount]);

  // Phase 4 Plan 04-05 (PAGE-04 + PAGE-09) + issue #240: the classified
  // fallback failure + a SESSION-scoped mode override. On an UNPAGEABLE-CONTENT
  // failure the override flips the effective mode to scrolling at the same
  // D-05 passage WITHOUT overwriting the persisted readingMode preference
  // (T-04-15 — only the user-initiated toggle path persists). The flip is
  // DISCLOSED by the banner copy and REVERSIBLE via Switch to pages / M / the
  // header toggle. A PROCESSING failure never flips — the reader keeps their
  // selected mode and gets retry + explicit scrolling escape routes. Cleared
  // by the reader's actions or by an article swap.
  const [fallbackFailure, setFallbackFailure] = useState<PaginationFailure | null>(null);
  // Issue #240 — bumped by the banner's "Try pages again": re-runs pagination
  // (in PaginatedSurface's effect) at the SAME anchor — the affected passage.
  const [paginationRetryEpoch, setPaginationRetryEpoch] = useState(0);
  const [sessionModeOverride, setSessionModeOverride] = useState<"paginated" | "scrolling" | null>(
    null,
  );

  // Ref + state for the rendered <article> element. The ref lets
  // useScrollSave/restoreLocation read the DOM imperatively; the state
  // (articleEl) triggers a re-render when the element mounts so
  // SectionAnnouncer receives the actual DOM node (refs alone don't trigger
  // re-renders — React's callback-ref pattern bridges the gap).
  const articleRef = useRef<HTMLElement>(null);
  const [articleEl, setArticleEl] = useState<HTMLElement | null>(null);

  /**
   * Callback ref: React calls this with the DOM node when the <article>
   * mounts/unmounts. We sync both the ref (for imperative useScrollSave /
   * restoreLocation reads) AND the state (so SectionAnnouncer re-renders
   * with the actual element).
   */
  const articleCallbackRef = useCallback((el: HTMLElement | null) => {
    articleRef.current = el;
    setArticleEl(el);
  }, []);

  // Issue #195 — the highlight slots + explicit default-slot choice ride the
  // settings record; the selection toolbar reads them per creation/activation
  // event, so ordinary routes follow the saved default and the visible slot
  // row offers the numbered presets. (Hoisted above the selection-
  // toolbar controller so the hook args can read them.)
  const { settings, resolvedAppearance, update } = useSettings();

  // Issue #196 — the active theme's surface + ink pair (the ONE
  // highlightBases resolver), fed to the overlay provider + the selection
  // toolbar so every custom-color paint site derives against the SAME bases
  // the settings editor's preview derives against (preview = render).
  const highlightBasesMemo = useMemo(
    () => highlightBases(settings, resolvedAppearance),
    [settings, resolvedAppearance],
  );
  // Issue #41 — the default slot is stored as an IDENTITY; the toolbar and
  // the creation routes speak positions, resolved here per render.
  const defaultSlotPosition = defaultSlotIndex(
    settings.highlightSlots,
    settings.defaultHighlightSlotId,
  );

  // Issue #9 — the selection-toolbar controller. The hook owns the entire
  // selection lifecycle (selectionchange tracking, focus-containment hold,
  // saved-range restore, keyboard routing, focus-exit dismissal, article-
  // swap reset); its return values are the ONLY surface this route needs.
  // Issue #177: the toolbar's render state rides `toolbarView`, an external
  // store only SelectionToolbarHost subscribes to — a toolbar mounting or
  // unmounting (every new selection while one is up) and the armed hold's
  // paint never re-render this route.
  // Issue #211 — Block stepping's current block, for the nothing-selected
  // highlight keys (populated by useBlockStepping below; read at event
  // time), and PageTurnControls' announced turn the page-edge step drives.
  const blockTargetRef = useRef<BlockStepTarget | null>(null);
  const blockStepTurnRef = useRef<
    ((direction: "next" | "previous") => Promise<PageTurnResult | null>) | null
  >(null);
  const blockStepPlayStartRef = useRef<() => number | null>(() => null);
  const {
    view: toolbarView,
    handleActivateSlot,
    retireGraceFor,
    handleHighlightAndNote,
    createWithNewSlot,
    dismissFromFocusExit: dismissToolbarFromFocusExit,
    setCurrentHighlight,
    endCurrentHighlight,
  } = useSelectionToolbar({
    article,
    readingRootRef: articleRef,
    articleEl,
    highlightApiRef,
    surfaceKey: pageState ? `${pageState.windowStart ?? 0}:${pageState.page}` : "scrolling",
    highlightSlots: settings.highlightSlots,
    defaultHighlightSlotIndex: defaultSlotPosition,
    blockTargetRef,
    announce: setAnnotationAnnouncement,
  });
  // Issue #198 — the toolbar's New slot ("+"): the highlight is saved first
  // (with the new slot, no undo grace), then Settings opens on the slot; the
  // edited slot applies once to that highlight when Settings closes.
  const slotEditing = useSlotEditing();
  const handleToolbarNewSlot = useMemo(
    () =>
      slotEditing
        ? () =>
            void slotEditing.newSlot(createWithNewSlot, async (id, slot) => {
              await highlightApiRef.current?.applyHighlightSlot(id, slot);
            })
        : undefined,
    [slotEditing, createWithNewSlot],
  );

  // useScrollSave must be called unconditionally (rules of hooks). It no-ops
  // while article is null (the hook early-returns its scroll listener when
  // article is null). The dual-flush listeners stay registered across the
  // loading → ready transition. Phase 18 Plan 18-03 (Pitfall 2 closure):
  // the returned scheduler feeds paginated per-turn offsets
  // (handleAnchorChange) through the SAME debounced save + dual flush —
  // page turns fire no window scroll, so without this a pure-paginated
  // reader never persists a location at all. 260908-oht: saveLocationNow is
  // the synchronous flush-now seam for handleMarkRead (unmount cancels
  // pending debounces — the explicit button must flush, not schedule).
  // Spec #66 / issue #57 — the Footnote excursion (reader state, never
  // persisted; see src/reader/footnoteExcursion.ts). While it is set, every
  // scheduled save holds the followed reference's offset.
  const excursionRef = useRef<FootnoteExcursion | null>(null);
  // Spec #68 / issue #70 — the Correction view: a VIEW STATE, never a
  // reading-mode setting. Non-null while the view is up; `from` is the
  // effective reading mode to return to, `offset` the reading position
  // carried in (reading coordinates). The persisted readingMode is never
  // written by entering or leaving. While it is up the reading <article> is
  // unmounted, so every reading-surface listener (scroll save, anchor
  // capture, selection toolbar, mark activation, page turns, M) goes inert.
  // Issue #234 (ADR 0027) — Printed pages: a PDF's own pages beside its
  // text. Like the Correction view it replaces the reading surface while it
  // is up and is not a reading mode; `from` is the mode to return to and
  // `offset` the reading position carried in.
  const [printedEntry, setPrintedEntry] = useState<{
    from: "paginated" | "scrolling";
    offset: number;
  } | null>(null);
  const printedActiveRef = useRef(false);
  printedActiveRef.current = printedEntry !== null;
  const printedViewRef = useRef<PrintedPagesHandle | null>(null);
  const [printedNotShown, setPrintedNotShown] = useState<ReadonlySet<string> | null>(null);
  const [printedAnnouncement, setPrintedAnnouncement] = useState("");
  const [correctionEntry, setCorrectionEntry] = useState<{
    from: "paginated" | "scrolling";
    offset: number;
    /** The entry position in VIEW coordinates (stable while corrections
     * change underneath the view — hide/unhide never move view offsets). */
    viewOffset: number;
  } | null>(null);
  const correctionActiveRef = useRef(false);
  correctionActiveRef.current = correctionEntry !== null;
  const correctionViewRef = useRef<CorrectionViewHandle | null>(null);
  // The leave landing for scrolling reading (paged reading lands through
  // PaginatedSurface's initialAnchorOffset), consumed once the reading
  // <article> is mounted again.
  // The landing after a correction changes the article: leaving the
  // Correction view, or (issue #124) a change made while reading — "Hide
  // this notice" and its Undo.
  const pendingCorrectionExitRef = useRef<{
    offset: number;
    refocus: boolean;
    /** The control focus returns to (default: the Correction toggle). */
    focus?: string;
  } | null>(null);
  // Issue #257 — the Reading mode switch's own scrolls (the surface change,
  // then the landing) are not the reader's: while `until` runs, and while
  // the window still sits where the landing put it, no scroll saves a
  // position. The reader's place was saved before the switch. "Where it
  // landed" allows SWAP_LANDING_SLACK_PX: WebKit can settle a fractional
  // landing a pixel off on the next frame, and that is not the reader.
  const swapSaveHoldRef = useRef<{ until: number; landedScrollY: number | null }>({
    until: 0,
    landedScrollY: null,
  });
  const holdSwapScrollSave = useCallback(() => {
    const hold = swapSaveHoldRef.current;
    if (performance.now() < hold.until) return true;
    if (hold.landedScrollY === null) return false;
    if (Math.abs(window.scrollY - hold.landedScrollY) <= SWAP_LANDING_SLACK_PX) return true;
    hold.landedScrollY = null; // the reader moved on: saves resume
    return false;
  }, []);
  const { scheduleLocationSave, saveLocationNow } = useScrollSave(article, articleRef, {
    readingEndOffset: assignment?.endOffset,
    heldOffset: () => excursionRef.current?.offset ?? null,
    holdScrollSave: holdSwapScrollSave,
  });

  // Phase 3 (PAGE-06 + PAGE-07): mount the staleness-safe measurement
  // pipeline. The hook no-ops during article loading (rules of hooks). The
  // returned trustedView is the "last valid view" — replaced only by a
  // result that survived the font gate (D3-06) + the epoch commit guard
  // (PAGE-07). In scrolling mode the engine runs but its visible effect is
  // the reflow applyTheme already produces; the paginated payoff lands in
  // Phase 4. D3-04: measurement is invisible by default — the hook writes
  // NOTHING to the `.status` live region (reserved for consequential
  // fallback, a Phase 4 concern).
  //
  // Phase 4 Plan 04-03: destructure BOTH fields. `trustedView` feeds
  // PaginatedSurface; `diagnostics` is the SAME DiagnosticBus instance owned
  // by the hook (T-04 threading contract — never construct a second
  // `new DiagnosticBus()` here; Plan 04-05's fallback banner subscribes to
  // this same instance).
  // Issue #244 — a chapter assignment open ALWAYS takes the windowed path:
  // the adapter reads the clamped assignment windows (a bounded work), so
  // turns clamp at the assignment's edges exactly the way whole-work turns
  // clamp at the article's. The legacy whole-article paginator would run
  // its pages straight through the chapter boundary — the accidental
  // continuation the AC refuses. (Destination targets only exist on
  // articles with a validated chaptered structure, so the windows are
  // non-empty; the footnote-degenerate never derives chapter destinations.)
  // This selects the continuation-capable HOST, not reader-facing chunks.
  // Its readingWindows policy admits bounded ordinary works as one complete
  // measurement/publication (exact whole-article pages), retaining small
  // source tiles only for huge work and capacity refinement. Assignments
  // keep their saved canonical boundaries independently of presentation.
  const windowedPagination =
    article !== null && (canUseBlockWindows(article) || assignment !== null);
  const measuringWholeArticle =
    !windowedPagination || (sessionModeOverride ?? settings.readingMode) !== "paginated";
  const { trustedView, diagnostics } = useMeasurement(
    measuringWholeArticle ? article : null,
    articleRef,
    undefined,
    undefined,
    paginationRetryEpoch,
  );

  // Phase 4 Plan 04-03: mode-aware render branch. settings.readingMode comes
  // from the Plan 04-02 Zod value-shape evolution (default "paginated"). The
  // branch is additive — scrolling mode stays byte-unchanged so existing
  // tests regress nothing. (The useSettings() read itself lives above the
  // selection-toolbar controller — issue #195 moved it there.)
  // Phase 4 Plan 04-05: effectiveMode honors a session-scoped override (set
  // on pagination fallback) WITHOUT overwriting the persisted preference.
  // The render branch + every mode-aware effect below read effectiveMode, NOT
  // settings.readingMode directly, so the fallback flip takes effect while
  // the persisted readingMode stays byte-unchanged (T-04-15).
  const effectiveMode = sessionModeOverride ?? settings.readingMode;
  const isPaginated = effectiveMode === "paginated";
  // Phase 18 Plan 18-03: mode mirror for ASYNC-RESOLUTION-time reads. The
  // restore effect's loadLocation promise resolves after the render that
  // scheduled it — a closure capture would freeze the pre-hydration mode
  // (cold loads hydrate settings asynchronously; a scrolling-preferring
  // reader's article can settle while the default paginated value still
  // stands). The ref read at resolution time always sees the current mode.
  const isPaginatedRef = useRef(isPaginated);
  isPaginatedRef.current = isPaginated;

  // Phase 4 Plan 04-04: imperative handle to the paginated surface. Drives
  // keyboard + swipe (PageTurnControls) and reads the current page's anchor
  // offset for the D4-10 paginated→scrolling capture.
  const surfaceRef = useRef<PaginatedSurfaceHandle | null>(null);

  // Phase 4 Plan 04-04 (D4-10 mode-switch anchor): the reader's current
  // article-global grapheme offset, kept fresh CONTINUOUSLY so a mode swap
  // can capture it synchronously BEFORE the render swap (Pitfall 7). In
  // scrolling mode a passive scroll listener updates it; in paginated mode
  // PaginatedSurface's onAnchorChange callback updates it. The value is the
  // offset of the topmost-visible block (scrolling) / the current page's
  // first block (paginated) — both in the SAME D-05 coordinate system.
  const currentAnchorOffsetRef = useRef(0);
  // Issue #310 — the saved place while paged reading is still on its way to
  // it: loaded, but not shown yet. Until then the anchor above still reads
  // "the top", so whatever captures or saves the place uses this instead.
  // Null once a place has been shown.
  const pendingRestoreOffsetRef = useRef<number | null>(null);
  // D4-10 pending mode-swap: {from, offset} captured synchronously in the
  // toggle handler, consumed by the post-commit apply effect. Cleared on
  // consumption so a stale swap cannot re-apply.
  // Issue #257 — `line` (the reader's line and its viewport top) and
  // `selection` (a selection in progress) ride the swap when the toggle
  // could read them; without them the passage-only landing applies.
  const pendingModeSwapRef = useRef<ModeSwap | null>(null);
  // Issue #257 — a swap whose arrival (the line's landing, the selection's
  // return) waits for the other surface to be ready.
  // `landedScrollY` marks a scrolling arrival whose line already landed
  // before paint (the layout pass below), and where: the round-trip memory
  // records THAT, not wherever the window is a frame later (the reader may
  // already have scrolled on). The later pass only restores selection.
  const swapArrivalRef = useRef<SwapArrival | null>(null);
  // Issue #257 — the line the last switch carried, and where it landed
  // (window scrollY in scrolling, the committed page anchor in pages). While
  // the reader has not moved since, switching back carries the SAME line at
  // its original height, so a round trip returns exactly where it began.
  const swapLineMemoryRef = useRef<{
    articleId: string;
    to: ReadingMode;
    line: ReadingLine;
    landedAt: number;
  } | null>(null);
  // Issue #257 — the selection the last switch carried and the part of it
  // the arrival could select (a page shows only its own text). While the
  // reader leaves that selection alone, the next switch carries the whole.
  const carriedSelectionRef = useRef<{
    carried: CarriedSelection;
    restored: CarriedSelection;
  } | null>(null);
  // Plan 04-09 (PAGE-01 round-trip fix): the last known PRECISE paginated-mode
  // anchor offset (from PaginatedSurface's onAnchorChange, which carries
  // sub-block grapheme precision via pageStartGlobalOffset). The scrolling-mode
  // anchor (computeTopVisibleOffset) has BLOCK-LEVEL granularity only — it
  // returns the block's starting offset, losing the intra-block split point.
  // When the reader toggles scrolling→paginated, if the scrolling anchor and
  // this precise offset are in the SAME block, we prefer the precise offset
  // so the reader re-lands on the exact page (not the page before the split).
  const lastPreciseAnchorRef = useRef<number | null>(null);
  // The read-aloud transport state as a latest-ref (the route's standard
  // pattern — handleAnchorChange below is declared before useReadAloud runs).
  // While a session exists the anchor path stops feeding the location save
  // (ADR 0001 — see handleAnchorChange).
  const readAloudStateRef = useRef<TransportState>("stopped");
  // Issue #34: the reading-session recorder. articleId null (loading/error)
  // records nothing; the hook registers its own scroll/presence/visibility
  // listeners and reads the continuously-fresh D4-10 anchor (below) for
  // pulse offsets. noteActivity is stable — callbacks below depend on it
  // without churn. Issue #210: the quiet-stretch cap scales with the text
  // in view (both modes — the visible page's fragments / the blocks the
  // window shows), measured only when a quiet stretch outlives the floor;
  // setListening (wired after useReadAloud below) keeps time counting
  // while the voice plays.
  const { noteActivity, setListening: setSessionListening } = useReadingSession(
    article?.id ?? null,
    () => currentAnchorOffsetRef.current,
    {
      visibleGraphemes: () =>
        article && articleRef.current
          ? visibleGraphemeCount(article, queryBlocks(articleRef.current))
          : 0,
    },
  );
  // The ONE shared progress-recording step (issue #40 — listening is
  // reading): every position source (page turn, scroll anchor, listened
  // utterance) rides the SAME reading-activity pulse + debounced location
  // save. Mode-specific extras (precise-anchor tracking, the page-state
  // mirror) stay with their callers.
  const recordProgress = useCallback(
    (offset: number) => {
      noteActivity(offset);
      scheduleLocationSave(offset);
    },
    [noteActivity, scheduleLocationSave],
  );
  const handleAnchorChange = useCallback(
    (offset: number, cause: AnchorChangeCause) => {
      // Issue #310 — the restore asks for the saved place before showing it;
      // any other navigation is the reader going somewhere else.
      // And once the page shown holds the saved place, it has been shown: from
      // here the page's own report counts (the last page finishes the work).
      const held = pendingRestoreOffsetRef.current;
      if (held !== null) {
        const leaving = cause === "navigation" && offset !== held;
        if (leaving || (article && surfaceShows(surfaceRef.current, held, article))) {
          pendingRestoreOffsetRef.current = null;
        }
      }
      // Issue #246 — capture the move's origin BEFORE the ref update: the
      // reading-move classifier needs the (prev → next) pair.
      const prevAnchorOffset = currentAnchorOffsetRef.current;
      // A terminal listened position is newer intent than transport-band
      // collapse or another automatic reflow. Only navigation may move away
      // from it; layout still refreshes the page-state mirror below.
      const preserveCompletion =
        cause === "layout" &&
        article !== null &&
        currentAnchorOffsetRef.current === endPinOffset(article);
      // Issue #279 — the failure bar resizes the page, and that reflow would
      // replace the listened position with the page's start, in the anchor
      // and in the saved location. The bar says "Your place is saved".
      const preserveFailedPlace = cause === "layout" && readAloudStateRef.current === "failed";
      const preservePosition = preserveCompletion || preserveFailedPlace;
      if (!preservePosition) {
        currentAnchorOffsetRef.current = offset;
        lastPreciseAnchorRef.current = offset;
      }
      // Issue #246 — the paginated reading-move gate: a "navigation"-cause
      // report PAIRED with the surface's manual-turn signal (onUserTurn —
      // chevrons/keys/swipe only) is a genuine reading move; the classifier
      // completes exactly the chapters whose canonical end the move crossed.
      // Restores and jumps report navigation WITHOUT the flag; reflows
      // report layout — both complete nothing. A manual turn landing on a
      // destination assignment's TRUE final page completes the chapter even
      // when the page-start anchor sits short of the assignment's end
      // offset (the final page's start is the last canonical anchor the
      // assignment scope reports).
      if (cause === "navigation" && manualTurnRef.current) {
        manualTurnRef.current = false;
        noteReadingMove(prevAnchorOffset, offset);
        const turnDestination =
          assignment !== null && assignment.kind === "destination"
            ? assignment.destination
            : undefined;
        if (turnDestination !== undefined) {
          const surfaceState = surfaceRef.current?.getState();
          if (surfaceState?.atEnd) {
            chapterCompletion.completeChapter(turnDestination.id);
          }
        }
      }
      // Issue #34: a page turn (or the initial commit) is a reading-activity
      // pulse — in paginated mode NO window scroll fires, so without this the
      // idle cap could never distinguish an active page-turning reader from a
      // parked tab (the 18-03 Pitfall 2 shape: paginated signals must ride
      // the anchor path).
      // Phase 18 Plan 18-03 (Pitfall 2 closure — D18-06/UI-SPEC §Auto-Resolved
      // #8): persist the per-turn offset through the SHARED debounced save +
      // dual-flush discipline in useScrollSave (SAVE_DEBOUNCE_MS 1200; the
      // saveLocation call-site family stays singular there — never a direct
      // call here). Latest-wins: the initial page-1 commit's offset-0 save is
      // replaced by the restore turn's offset before the debounce fires, so a
      // reopen-restore never overwrites the reader's saved location with 0.
      // ADR 0001 (listening is reading) — the session-active gate: while a
      // read-aloud session exists the LISTENED offset owns the save (it rides
      // the same debounce through onListenProgress). An anchor commit that
      // lands mid-session — a refragment re-anchoring the same page (e.g. the
      // transport band reservation shrinking the paginated surface), or even a
      // manual turn — carries no fresher intent than the voice's position, and
      // letting it write would drag the latest-wins save backwards to the page
      // start. The anchor REF above still updates (mode swaps, play's start
      // offset, deep links stay coherent); the save family simply hears from
      // the listened path alone while a live session exists, after which
      // turns save normally again. Issue #167 — a FAILED session has ended
      // (the bar keeps showing Retry), so manual navigation saves again
      // exactly as when stopped.
      if (!preservePosition && !transportIsActive(readAloudStateRef.current)) {
        // Issue #310 — the first page shown on the way to the saved place is
        // not where the reader is.
        recordProgress(pendingRestoreOffsetRef.current ?? offset);
      }
      // Plan 12-06 (D12-05): mirror the committed page state (the handle reads
      // from refs, so by the time this effect-scoped callback runs the values
      // are post-commit) so the chapter nav's first/last-page gating reacts to
      // every turn WITHOUT lifting PaginatedSurface's page state up. The
      // functional update keeps object identity stable when the page did not
      // change (refragmentation that re-lands on the same page causes zero
      // re-render churn).
      setPageState((prev) => {
        const next = surfaceRef.current?.getState() ?? null;
        if (prev === next) return prev;
        if (
          prev !== null &&
          next !== null &&
          prev.page === next.page &&
          prev.total === next.total &&
          prev.atStart === next.atStart &&
          prev.atEnd === next.atEnd &&
          prev.windowStart === next.windowStart &&
          prev.anchorOffset === next.anchorOffset
        ) {
          return prev;
        }
        return next;
      });
      // recordProgress is a stable useCallback over the stable
      // scheduleLocationSave (empty deps in useScrollSave) and noteActivity
      // (issue #34) — listing it keeps the exhaustive-deps rule satisfied
      // without changing this callback's identity.
    },
    [recordProgress, article, noteReadingMove, assignment, chapterCompletion],
  );

  // 260908-oht: the explicit end-of-article completion gesture (Issue #2:
  // one of the four decision sites that call readingPosition). Persists
  // the ONE end-pin offset SYNCHRONOUSLY (saveLocationNow — the flush,
  // never the debounce: the unmount that follows the navigation cancels
  // pending debounces and nulls pendingRef). The CLOSE is NOT here: the
  // MarkReadAndClose component owns it through the ONE shared
  // leaveArticleToLibrary contract (identical to Back to library —
  // Pitfall 7 deep-link safety). Navigating from BOTH sides fired TWO
  // history.back() calls per click and bounced the reader PAST the
  // library to the pre-app entry (caught by the mark-read-and-close e2e;
  // the RTL suite masked it — its onMarkRead is a stub).
  const handleMarkRead = useCallback(() => {
    if (!article) return;
    // Issue #34: the completion gesture is the visit's final pulse — record
    // the ONE end-pin offset as the session's end position before the
    // unmount flush closes the row.
    noteActivity(endPinOffset(article));
    excursionRef.current = null; // spec #66 — an explicit finish leaves any excursion
    saveLocationNow(endPinOffset(article));
  }, [article, saveLocationNow, noteActivity]);

  // ── Issue #238: the whole-book boundary-turn seam ─────────────────
  // Fired by the paginated surface when a turn lands at this chapter's
  // TRUE start/end (a windowed chapter's internal layout windows are
  // crossed inside the adapter — they never reach this seam) and the book
  // has a neighboring existing chapter. The handoff flushes the departing
  // chapter's real canonical position synchronously (the end-pin on a
  // final page — shared chapter completion holds), records the intent,
  // and assigns the canonical chapter route one frame later (cancellable
  // by any newer reader intent — see useBookHandoff). The ARRIVAL side
  // (focus + boundary landing) is the effect just before the location
  // restore below.
  const flushChapterDeparture = useCallback(
    // "jump" (a Contents chapter choice) leaves mid-chapter: like a backward
    // exit it flushes the real position — only a forward exit finishes.
    (direction: "next" | "previous" | "jump") => {
      if (!article) return;
      // A deliberate forward exit finishes even a one-page chapter, whose
      // initial anchor deliberately stays 0 (opening alone is not reading).
      // Backward exits still flush the real start-page position.
      const departing =
        direction === "next"
          ? endPinOffset(article)
          : (surfaceRef.current?.getCurrentAnchorOffset() ?? currentAnchorOffsetRef.current);
      excursionRef.current = null; // spec #66 — leaving the chapter ends any excursion
      saveLocationNow(departing);
    },
    [article, saveLocationNow],
  );
  const handleBookBoundaryTurn = useCallback(
    (direction: "next" | "previous") => {
      const targetId = direction === "next" ? chapterContext?.nextId : chapterContext?.prevId;
      if (!targetId || article === null) return;
      handoff.beginBoundaryTurn({
        targetId,
        direction,
        hasAppHistory,
        // Issue #247 — a whole-book turn stays WITHIN the same collection
        // entry; the context rides (absent → plain route).
        collectionContext: collectionRouteContext,
        flushDeparting: () => flushChapterDeparture(direction),
      });
    },
    [
      chapterContext,
      article,
      handoff,
      flushChapterDeparture,
      hasAppHistory,
      collectionRouteContext,
    ],
  );

  // Explicit chapter links share the exit context of ordinary turns.
  // Modified clicks retain native new-tab behavior (a fresh cold entry).
  const handleChapterLink = useCallback(
    (
      event: React.MouseEvent<HTMLAnchorElement>,
      targetId: string | undefined,
      direction: "next" | "previous",
    ) => {
      if (
        !targetId ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      handoff.cancelPending();
      flushChapterDeparture(direction);
      // Issue #247 — a whole-book crossing stays WITHIN the same collection
      // entry; the context rides (absent → plain route, the ordinary case).
      navigateToChapter(targetId, hasAppHistory, collectionRouteContext ?? undefined);
    },
    [handoff, hasAppHistory, flushChapterDeparture, collectionRouteContext],
  );

  // Issue #42 — the spoken-word follower (ONE hook: marker state, "never
  // fight the reader" suspension, the follow effects, and the jump
  // affordance + its notice). The hook needs the transport state, and
  // useReadAloud needs the hook's spoken-range setter — resolved with the
  // route's standard latest-ref pattern: the engine always calls the
  // freshest setter through the indirection ref.
  const spokenSetterRef = useRef<(range: GraphemeRange) => void>(() => {});
  // Issue #197 — the spoken-sentence setter, through the same indirection.
  const spokenSentenceSetterRef = useRef<(range: GraphemeRange) => void>(() => {});

  // Issue #40 (ADR 0001 — listening is reading): the read-aloud session.
  //   - Play starts at the reader's current canonical position (the live
  //     D4-10 anchor — the same currency as scroll/page-turn saves).
  //   - While speaking, the listened position IS the reading position: it
  //     refreshes the anchor ref (mode swaps/deep links stay coherent) and
  //     rides the SAME debounced save + dual-flush discipline as the scroll
  //     path, so leaving and reopening restores where listening reached.
  //   - Finishing by ear persists the ONE end-pin offset SYNCHRONOUSLY
  //     (saveLocationNow — the flush, never the debounce), which crosses the
  //     FINISHED_THRESHOLD and marks the article finished — the same
  //     contract as handleMarkRead above.
  // Issue #239 — the read-aloud STOP SCOPE, derived once from the same book
  // context the navigation seam uses: a book chapter plays WHOLE-BOOK
  // (finishing a chapter hands off to the next existing chapter); a
  // standalone article plays CHAPTER-ONLY (finishing ends the session).
  // This derivation is the ONE place the navigation/speech composition
  // decides scope — a future collection assignment stops at its assigned
  // chapter HERE (a new scope value), without teaching the pagination
  // engine or the transport about collections (ADR 0011: collections
  // reference, never own). While the library snapshot is unsettled the
  // context is null → chapter-only: a calm stop, never a wrong handoff.
  // Issue #244 adds the ASSIGNMENT scope HERE (exactly the extension this
  // comment reserved): a chapter assignment stops at its assigned chapter
  // end — the speech chunks are clipped to the same range, so the voice
  // physically cannot cross the boundary — never following the whole-work
  // EPUB handoff or the next in-article chapter.
  const readAloudPlaybackScope: ReadAloudStopScope =
    assignment !== null ? "assignment" : chapterContext !== null ? "book" : "chapter";
  const {
    state: readAloudState,
    continuationPending: readAloudContinuationPending,
    cancelContinuation: cancelReadAloudContinuation,
    failure: readAloudFailure,
    followLevel: readAloudFollowLevel,
    announcement: readAloudAnnouncement,
    progressOffset: readAloudProgressOffset,
    play: playReadAloud,
    pauseOrResume: pauseOrResumeReadAloud,
    stop: stopReadAloud,
    seek: seekReadAloud,
    seekToEnd: seekToEndReadAloud,
    skipSentenceBack: skipSentenceBackReadAloud,
    skipSentenceForward: skipSentenceForwardReadAloud,
    skipParagraphForward: skipParagraphForwardReadAloud,
    skipPassageBack: skipPassageBackReadAloud,
    skipPassageForward: skipPassageForwardReadAloud,
    continueFromHandoff: continueFromHandoffReadAloud,
  } = useReadAloud(
    article,
    {
      // Issue #211 — with Block stepping on, Play starts at the current block.
      getStartOffset: () => blockStepPlayStartRef.current() ?? currentAnchorOffsetRef.current,
      onListenProgress: (offset) => {
        // Issue #246 — the voice IS a reading move (ADR 0001): listened
        // traversal completes exactly the chapters its offset crosses. The
        // session-active gates upstream mean stale callbacks never reach
        // here; skips move the voice forward under the same contract the
        // whole-article finish honors.
        const prevListened = currentAnchorOffsetRef.current;
        currentAnchorOffsetRef.current = offset;
        recordProgress(offset);
        noteReadingMove(prevListened, offset);
      },
      onListenSpoken: (range) => spokenSetterRef.current(range),
      onListenSpokenSentence: (range) => spokenSentenceSetterRef.current(range),
      onListenFinished: (info) => {
        if (!article) return;
        // Issue #58 — a session started inside a note read that note only:
        // it is not reading the article through. The position stays at the
        // note's end (never the main-text end-pin), and no chapter handoff.
        // Spec #66 review S2 — mid-excursion, the save keeps the reference
        // (useScrollSave's hold covers saveLocationNow), so closing after
        // listening to a note still resumes where the reader left from.
        if (info.noteEnd !== undefined) {
          currentAnchorOffsetRef.current = info.noteEnd;
          lastPreciseAnchorRef.current = info.noteEnd;
          noteActivity(info.noteEnd);
          saveLocationNow(info.noteEnd);
          return;
        }
        // Pin completion BEFORE branching: the last spoken passage may precede
        // trailing code/media. A layout commit during the handoff must see
        // the canonical end-pin, not rewind the saved position to a page head.
        // Issue #244 — an assignment's finish pins the ASSIGNMENT's end, never
        // the work's end-pin: finishing chapter 3 of 14 by ear must not mark
        // the whole work finished (ADR 0001 — the same shared position field,
        // stopped at the assignment's boundary). Whole-article assignments
        // end at the work's pin; the min is a no-op there.
        const offset =
          assignment !== null
            ? Math.min(endPinOffset(article), assignment.endOffset)
            : endPinOffset(article);
        currentAnchorOffsetRef.current = offset;
        lastPreciseAnchorRef.current = offset;
        noteActivity(offset);
        // Issue #239 — the whole-book continuation decision at the ONE
        // completion seam. A paused finish (seek-to-end from pause) is a
        // hold, never a handoff; chapter-only scope ends the session here.
        // The book's last chapter (no next EXISTING chapter) is the
        // final-book stop — the ordinary finish below stands.
        const targetId =
          !info.fromPaused && readAloudPlaybackScope === "book"
            ? chapterContext?.nextId
            : undefined;
        if (targetId !== undefined) {
          // The departing chapter's real listened position flushes
          // SYNCHRONOUSLY inside beginBoundaryTurn — by ear it IS the
          // end-pin, the same save the ordinary finish path makes below.
          handoff.beginBoundaryTurn({
            targetId,
            direction: "next",
            hasAppHistory,
            playback: { scope: "book" },
            // Issue #247 — whole-book playback stays WITHIN the same
            // collection entry; the context rides (absent → plain route).
            collectionContext: collectionRouteContext,
            flushDeparting: () => flushChapterDeparture("next"),
          });
          return "continue";
        }
        saveLocationNow(offset);
        // Issue #246 — finishing a chapter assignment by ear completes that
        // chapter: the pinned offset IS the assignment end, the same ONE
        // completion seam the whole-article finish uses (ADR 0001).
        const finishedDestination =
          assignment !== null && assignment.kind === "destination"
            ? assignment.destination
            : undefined;
        if (finishedDestination !== undefined) {
          chapterCompletion.completeChapter(finishedDestination.id);
        }
      },
    },
    // Issue #244 — destination assignments clip the speech channel to the
    // assigned chapter's canonical range (the ONE scope the stop decision
    // uses); whole-article assignments speak the article unchanged.
    {
      speechRange:
        assignment !== null && assignment.kind === "destination"
          ? { start: assignment.startOffset, end: assignment.endOffset }
          : undefined,
    },
  );
  readAloudStateRef.current = readAloudState;
  // Issue #210 — listening is reading: while the voice plays, Time read
  // counts regardless of input.
  useEffect(() => {
    setSessionListening(readAloudState === "playing");
  }, [readAloudState, setSessionListening]);
  cancelReadAloudContinuationRef.current = cancelReadAloudContinuation;
  useEffect(() => {
    if (!settings.showReadAloud) stopReadAloud();
  }, [settings.showReadAloud, stopReadAloud]);

  // The follower hook, AFTER the transport (it consumes readAloudState).
  const follow = useReadAloudFollow({
    state: readAloudState,
    isPaginated,
    isPaginatedRef,
    article,
    articleEl,
    surfaceRef,
    announcement: readAloudAnnouncement,
    followLevel: readAloudFollowLevel,
    showSpokenSentence: settings.spokenSentenceVisible ?? false,
  });
  spokenSetterRef.current = follow.updateSpokenRange;
  spokenSentenceSetterRef.current = follow.updateSpokenSentence;
  const { spokenMarkers, reacquire: reacquireFollow } = follow;

  // Issue #211 — Block stepping (src/reader/useBlockStepping.ts): B, the
  // step keys, the block marker, and its read-aloud coupling. A device
  // setting; inert while the Correction view is up (articleEl is null then).
  const blockStepping = useBlockStepping({
    article,
    articleEl,
    enabled: settings.blockStepping ?? false,
    scrollPlacement: blockStepScroll(settings.blockStepScroll),
    setEnabled: (on) => update({ blockStepping: on }),
    turnRef: blockStepTurnRef,
    readAloudActive: transportIsActive(readAloudState),
    spokenRange: follow.spokenRange,
    seekReadAloud,
    reacquireFollow,
    announce: setAnnotationAnnouncement,
  });
  blockTargetRef.current = blockStepping.targetRef.current;
  blockStepPlayStartRef.current = blockStepping.playStartOffset;

  // Issue #238 — the surface's manual-turn signal, wrapped: any real page
  // turn (keys, chevrons, swipe, an internal window crossing) supersedes
  // both a queued chapter route and an arrival still waiting for layout.
  // The follower suspension is unchanged.
  const handleSurfaceUserTurn = useCallback(() => {
    // Issue #246 — a manual turn is the paginated reading-move signal (the
    // anchor handler consumes the pairing; see handleAnchorChange).
    manualTurnRef.current = true;
    // Issue #57 — a page turn is reading on: the excursion ends and the
    // turn's commit saves normally.
    excursionRef.current = null;
    // Issue #261 — a page turn ends the current highlight (CONTEXT.md).
    endCurrentHighlight();
    follow.suspend();
    handoff.cancelPending();
  }, [follow, handoff, endCurrentHighlight]);

  // Issue #239 — the transport's manual controls supersede an in-flight
  // whole-book handoff (the same newer-intent rule as the manual page turn
  // above): Play/Pause/Stop pressed during the handoff gap cancel the
  // pending crossing entirely — the reader stays in the chapter they were
  // reading, and no delayed arrival can restart playback. Mid-chapter
  // presses cancel nothing (no pending intent exists mid-session). The
  // hook-side continuation token invalidation rides inside the hook's own
  // play/pauseOrResume/stop; this wrapper owns the route half.
  const handlePlayReadAloud = useCallback(() => {
    handoff.cancelPending();
    playReadAloud();
  }, [handoff, playReadAloud]);
  const handlePauseOrResumeReadAloud = useCallback(() => {
    pauseOrResumeReadAloud();
    handoff.cancelPending();
  }, [handoff, pauseOrResumeReadAloud]);
  const handleStopReadAloud = useCallback(() => {
    stopReadAloud();
    handoff.cancelPending();
  }, [handoff, stopReadAloud]);

  // Issue #166 — the seek control's route seam: the bar picks a PERCENT; the
  // route owns the percent → canonical-offset mapping (the article's grapheme
  // total — endPinOffset's cached length) and the at-end routing (100% =
  // finish through the ONE completion seam; anything short seeks to the chunk
  // containing the offset). A seek also RE-ACQUIRES the follower: the reader
  // moved the voice deliberately, so the never-fight-the-reader suspension
  // (earned by manual turns/scrolls) no longer describes their intent.
  const articleTotal = article ? endPinOffset(article) : 0;
  const handleReadAloudSeek = useCallback(
    (percent: number) => {
      handoff.cancelPending();
      reacquireFollow();
      if (percent >= 100 || articleTotal <= 0) {
        seekToEndReadAloud();
        return;
      }
      seekReadAloud(Math.round((percent / 100) * articleTotal));
    },
    [articleTotal, reacquireFollow, seekReadAloud, seekToEndReadAloud, handoff],
  );

  // Issue #240 — the processing-failure escape routes.
  //
  // Pitfall-7 anchor capture for the mode toggle. `preferPrecise` is the
  // Plan 04-09 scrolling→paginated
  // refinement: prefer the last PRECISE paginated offset when it falls in
  // the same block as the coarser scrolling anchor. Returns the offset and
  // syncs currentAnchorOffsetRef so PaginatedSurface's initialAnchorOffset
  // prop receives the precise value.
  const captureModeSwapAnchor = useCallback(
    (preferPrecise: boolean): number => {
      const restoring = pendingRestoreOffsetRef.current;
      if (restoring !== null) {
        currentAnchorOffsetRef.current = restoring;
        lastPreciseAnchorRef.current = restoring;
        return restoring;
      }
      let offset = currentAnchorOffsetRef.current;
      if (preferPrecise && article && lastPreciseAnchorRef.current !== null) {
        const precise = lastPreciseAnchorRef.current;
        if (sameBlock(article, offset, precise)) {
          offset = precise;
          currentAnchorOffsetRef.current = precise;
        }
      }
      return offset;
    },
    [article],
  );
  //
  // "Try pages again": clear the failure and re-run pagination. The epoch
  // bump restarts measurement as well as PaginatedSurface (the surface may
  // not exist yet if the first measurement failed), which re-anchors to
  // the SAME passage (the anchor refs were never reset by the failure — no
  // anchor reports happen while pages are null), so the reader never lands
  // back at the work's beginning. The persisted preference is untouched;
  // no mode change occurs.
  const handleRetryPagination = useCallback(() => {
    setFallbackFailure(null);
    setPaginationRetryEpoch((epoch) => epoch + 1);
  }, []);
  //
  // "Read in scrolling": the EXPLICIT escape when the reader wants to keep
  // reading now and retry later. Session-scoped (never persisted — T-04-15),
  // disclosed by the reader's own action, and anchored: capture the precise
  // passage BEFORE the swap (the same Pitfall-7 discipline as
  // handleToggleMode) so the scrolling body opens at the affected passage,
  // not the top.
  // Both automatic and explicit fallback capture before the mode swap.
  // Ref-only reads keep this stable: resubscribing to the diagnostic bus
  // on anchor/article changes would replay an old buffered failure.
  const switchSessionToScrolling = useCallback(() => {
    if (!isPaginatedRef.current) return;
    pendingModeSwapRef.current = {
      from: "paginated",
      offset: pendingRestoreOffsetRef.current ?? currentAnchorOffsetRef.current,
    };
    setSessionModeOverride((prev) => prev ?? "scrolling");
  }, []);
  const handleContinueScrollingFromFailure = useCallback(() => {
    setFallbackFailure(null);
    switchSessionToScrolling();
  }, [switchSessionToScrolling]);

  // Issue #257 — what the Reading mode switch carries out of the surface
  // being left: the reader's line (the first line at the reading line
  // under the sticky chrome in scrolling, the page's first line in pages)
  // with its viewport top, and a selection in progress. While the reader
  // has not moved since the last switch landed, that switch's line comes
  // back unchanged (a round trip is exact); while the selection is the part
  // the last switch could select, the whole carried selection goes on.
  const captureSwitchCarry = useCallback(
    (from: ReadingMode): { line: ReadingLine | null; selection: CarriedSelection | null } => {
      const root = articleRef.current;
      // Issue #310 — any line on screen before the saved place is shown is
      // not the reader's.
      if (!article || !root || pendingRestoreOffsetRef.current !== null) {
        return { line: null, selection: null };
      }
      let selection = captureCarriedSelection(article, root);
      const previous = carriedSelectionRef.current;
      if (
        selection !== null &&
        previous !== null &&
        selection.anchor === previous.restored.anchor &&
        selection.focus === previous.restored.focus
      ) {
        selection = previous.carried;
      }
      const memory = swapLineMemoryRef.current;
      const landedAt = from === "scrolling" ? window.scrollY : currentAnchorOffsetRef.current;
      if (
        memory !== null &&
        memory.articleId === article.id &&
        memory.to === from &&
        (from === "scrolling"
          ? Math.abs(memory.landedAt - landedAt) <= SWAP_LANDING_SLACK_PX
          : memory.landedAt === landedAt)
      ) {
        return { line: memory.line, selection };
      }
      let lineY: number;
      if (from === "paginated") {
        const page = root.querySelector<HTMLElement>(".page-fragment");
        if (!page) return { line: null, selection };
        lineY = page.getBoundingClientRect().top;
      } else {
        const firstBlock = queryBlocks(root).find(
          (el) => el.closest(".article-body-measurement") === null,
        );
        lineY = readingLinePx(firstBlock);
      }
      return { line: readingLineAt(article, root, lineY), selection };
    },
    [article],
  );

  // Phase 4 Plan 04-04 (D4-09 + D4-10): the mode-toggle handler. Captures the
  // anchor SYNCHRONOUSLY before calling update() so the post-swap render can
  // re-anchor to the same passage. Registered on the App-provided ref so the
  // header ModeToggle button (and the M shortcut via PageTurnControls) share
  // ONE toggle path with ONE anchor capture.
  // The text held in view while pages prepare (modeSwitchHold.ts).
  const releaseHoldRef = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseHoldRef.current?.(), []);
  const handleToggleMode = useCallback(() => {
    // Issue #70 — the Correction view is not a reading mode: the toggle is
    // inert while it is up (leaving returns to the mode the reader came from).
    // Issue #234 — so are Printed pages.
    if (correctionActiveRef.current || printedActiveRef.current) return;
    // A mode change supersedes the handoff even if arrival already consumed
    // its intent and is still waiting for pagination to become available.
    handoff.cancelPending();
    // Capture BEFORE the mode swap re-renders (Pitfall 7). currentAnchor
    // OffsetRef is kept fresh by the scroll listener / onAnchorChange above.
    const currentEffective = sessionModeOverride ?? settings.readingMode;
    let offset = captureModeSwapAnchor(currentEffective === "scrolling");
    // Issue #257 — read the reader's line and any selection in progress
    // from the surface being left, before it unmounts.
    const { line, selection } = captureSwitchCarry(currentEffective);
    if (currentEffective === "scrolling") {
      // Pages open on the page holding the end the reader was last
      // extending, else the page holding the reader's line.
      const target = selection?.focus ?? line?.offset;
      if (target !== undefined) {
        offset = target;
        currentAnchorOffsetRef.current = target;
      }
      releaseHoldRef.current?.();
      releaseHoldRef.current = articleRef.current ? holdReadingInView(articleRef.current) : null;
    }
    // The swap's own scrolls (the surface change, then the anchor landing)
    // are not reader scrolls: they must neither read as a reading move nor
    // end a footnote excursion (issue #57 — the excursion survives a toggle)
    // nor save a position (issue #257).
    markProgrammaticScroll();
    swapSaveHoldRef.current = { until: performance.now() + SWAP_SAVE_HOLD_MS, landedScrollY: null };
    pendingModeSwapRef.current = {
      from: currentEffective,
      offset,
      line,
      selection,
    };
    if (sessionModeOverride !== null) {
      // Reader is in a session-overridden fallback mode and toggling back to
      // their persisted preference — clear the override WITHOUT persisting.
      // The fallback never persisted; the reader returns to the mode they
      // chose. The D4-10 anchor in pendingModeSwapRef preserves the passage.
      // This SAME path serves the banner's "Switch to pages" action so the
      // anchor applies either way (header button / M / banner button share
      // ONE toggle path).
      setSessionModeOverride(null);
      setFallbackFailure(null);
    } else {
      // Normal user-initiated toggle — persist the choice. T-04-15: only
      // this user-initiated path writes the persisted readingMode; the
      // fallback subscription NEVER calls update({readingMode}).
      update({
        readingMode: settings.readingMode === "paginated" ? "scrolling" : "paginated",
      });
      // Issue #240 — a deliberate mode change is the reader choosing their
      // way forward: clear any standing failure banner (a processing error
      // re-explains itself if the next paginated pass fails again).
      setFallbackFailure(null);
    }
  }, [
    settings.readingMode,
    sessionModeOverride,
    update,
    handoff,
    captureModeSwapAnchor,
    captureSwitchCarry,
    markProgrammaticScroll,
  ]);

  // Plan 04-09 (PAGE-01 M-toggle round-trip fix): register the M shortcut
  // GLOBALLY on window in BOTH paginated and scrolling modes. Prior to this
  // fix the M listener lived in PageTurnControls, which only mounts when
  // `paginatedActive === true`. After the first M flips mode to scrolling,
  // PageTurnControls unmounts → the listener is removed → the second M (in
  // scrolling mode) has no handler → the persisted readingMode never flips
  // back. Moving the listener here (registered whenever an article + its
  // <article> element are mounted, regardless of mode) closes the round-trip.
  //
  // Ref-stable closure pattern (mirrors PageTurnControls L107-108): the
  // listener is registered once per article mount and reads the LATEST
  // handleToggleMode via a ref, so it always invokes a closure that sees the
  // current effectiveMode (settings.readingMode OR sessionModeOverride). The
  // D4-10 anchor capture inside handleToggleMode is unchanged — it captures
  // currentAnchorOffsetRef BEFORE the swap (Pitfall 7).
  //
  // T-04-10 mitigation preserved: the listener bails on form fields / dialogs
  // / contenteditable via the SAME isFormField helper PageTurnControls uses
  // (one implementation, one contract). The M shortcut reads ONLY event.key;
  // never reads form-field values (T-04-09-01).
  const handleToggleModeRef = useRef(handleToggleMode);
  handleToggleModeRef.current = handleToggleMode;

  // The M shortcut (Issue #9 remainder): the selection lifecycle moved into
  // useSelectionToolbar; mode toggling is NOT selection state, so it stays
  // in the route. Registered GLOBALLY on window in BOTH modes (Plan 04-09
  // PAGE-01 round-trip fix — the listener must survive PageTurnControls
  // unmounting in scrolling mode). Ref-stable closure pattern: registered
  // once per article mount, reads the LATEST handleToggleMode via a ref so
  // the closure sees the current effectiveMode. T-04-10 mitigation
  // preserved: bails on form fields / dialogs / contenteditable via the
  // SAME isFormField helper PageTurnControls uses. Does NOT preventDefault
  // (M has no native default action) and does NOT move focus (UI-SPEC §19).
  useEffect(() => {
    if (!article || !articleEl) return;
    const onKey = (event: KeyboardEvent) => {
      if (shortcutIsTaken(event)) return;
      if (event.key === "m" || event.key === "M") {
        handleToggleModeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [article, articleEl]);

  // Issue #195 — Full-page reading (src/reader/useFullPageReading.ts). The
  // header leaving (and the fullscreen viewport) changes the page budget, so
  // entering and leaving keep the passage like the reading-mode toggle
  // (D4-10): the anchor is captured BEFORE the header changes. Paged
  // reading repaginates on the viewport resize, and PaginatedSurface's
  // D4-11 intent anchor keeps the passage; scrolling reading lands the
  // captured passage after the commit (the paginated→scrolling apply).
  const pendingFullPageAnchorRef = useRef<number | null>(null);
  const fullPage = useFullPageReading({
    enabled: article !== null,
    onBeforeChange: (entering) => {
      handoff.cancelPending();
      // The Contents dropdown hangs from the header; it closes with it.
      const toc = tocPanelRef.current;
      if (entering && toc?.matches(":popover-open")) toc.hidePopover();
      pendingFullPageAnchorRef.current = captureModeSwapAnchor(!isPaginatedRef.current);
      markProgrammaticScroll();
    },
  });
  const fullPageActive = fullPage.active;
  const shortcutContext: ShortcutContext = {
    surface:
      correctionEntry !== null ? "correction" : printedEntry !== null ? "printed-pages" : "reading",
    paged: isPaginated,
  };
  useEffect(() => {
    const offset = pendingFullPageAnchorRef.current;
    pendingFullPageAnchorRef.current = null;
    if (offset === null || isPaginatedRef.current || correctionActiveRef.current) return;
    if (!article || !articleRef.current) return;
    const rafId = requestAnimationFrame(() => {
      if (!articleRef.current) return;
      jumpProgrammatically(article, offset, {
        mode: "scrolling",
        surface: null,
        blocks: queryBlocks(articleRef.current),
        endLanding: true,
      });
    });
    return () => cancelAnimationFrame(rafId);
    // The flip alone drives the landing; article and the jump are read as
    // they stand at that moment (an article swap ends the mode anyway).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullPageActive]);
  // Leaving by the ✕ unmounts it: focus that sat on it returns to the
  // reader bar's Full page button (on phones, the bar's overflow disclosure
  // that holds it), never <body>.
  // The button may return a beat later (after the fullscreen exit lands),
  // so the focus move waits for the flip.
  const refocusFullPageToggleRef = useRef(false);
  const leaveFullPageFromExit = () => {
    refocusFullPageToggleRef.current = document.activeElement?.closest(".full-page-exit") != null;
    fullPage.leave();
  };
  useEffect(() => {
    if (fullPageActive || !refocusFullPageToggleRef.current) return;
    refocusFullPageToggleRef.current = false;
    focusBandControl(".full-page-toggle");
  }, [fullPageActive]);

  // Spec #68 / issues #70, #71 — the Correction view renders the correction
  // engine's view model (every block, hidden ones marked), whose offset maps
  // translate reading ↔ view coordinates.
  const correctionModel = correctionsResult?.view ?? null;
  // Every change to the corrections list — a new correction, Ctrl+Z /
  // Ctrl+Shift+Z, a list undo, Restore original — takes the one preview →
  // consequences → apply path, with the session undo history (#76).
  const handleCorrectionsApplied = useCallback(
    (next: readonly Correction[]) => {
      // A paused read-aloud holds chunks in the old text's coordinates:
      // end it, so the reader's next Play speaks the corrected article
      // from their place (spec #68 story 9).
      stopReadAloud();
      // Issue #124 — a change made while READING ("Hide this notice", its
      // Undo) carries the reader's place across it, as leaving the
      // Correction view does (ADR 0001 / ADR 0014): old reading offset →
      // view → new reading offset, landed by the exit effect below.
      const before = correctionsResultRef.current;
      if (!correctionActiveRef.current && before && originalArticle) {
        const after = applyCorrections(originalArticle, next);
        const offset = after.view.readingOffsetFor(
          before.view.viewOffsetFor(captureModeSwapAnchor(effectiveMode === "scrolling")),
        );
        currentAnchorOffsetRef.current = offset;
        lastPreciseAnchorRef.current = offset;
        // Paged: the surface remounts on the new text (its key carries the
        // corrections fingerprint) and opens at currentAnchorOffsetRef.
        pendingCorrectionExitRef.current = { offset, refocus: false };
        markProgrammaticScroll();
      }
      setCorrections(next);
      invalidateLibrarySnapshot();
    },
    [stopReadAloud, originalArticle, captureModeSwapAnchor, effectiveMode, markProgrammaticScroll],
  );
  // Every Correction-view command, the list, undo and the announcements
  // (src/reader/useCorrectionCommands.ts).
  const correctionCommands = useCorrectionCommands({
    articleId: originalArticle?.id ?? null,
    result: correctionsResult,
    corrections,
    onApplied: handleCorrectionsApplied,
    viewUp: correctionEntry !== null,
  });
  const { announce: setCorrectionAnnouncement, setLanding: setCorrectionLanding } =
    correctionCommands;
  const correctionChanges = correctionCommands.changes;
  // Issue #124 — "Hide" on an unsupported notice while reading.
  const noticeHide = useNoticeHide({
    result: correctionsResult,
    corrections,
    run: correctionChanges.run,
  });
  // Enter / leave — ONE path shared by the header button and the C shortcut.
  // Entry carries the reading position in (the mode-switch anchor capture);
  // leaving captures the focused or top-visible passage in the view and
  // makes it the reading position in the mode the reader came from.
  const handleToggleCorrectionView = useCallback(() => {
    if (!article || !correctionModel || printedActiveRef.current) return;
    if (correctionEntry === null) {
      handoff.cancelPending();
      const offset = captureModeSwapAnchor(effectiveMode === "scrolling");
      // Read-aloud pauses on entry (the structure may change under it) and
      // never resumes on its own; the reader presses Play when ready.
      if (readAloudState === "playing" || readAloudContinuationPending) {
        pauseOrResumeReadAloud();
      }
      markProgrammaticScroll();
      // The entry passage is the saved position until the reader leaves:
      // flush any pending save now, against the text as it reads now, so a
      // late debounced save can never land after a correction (#71).
      saveLocationNow(offset);
      setCorrectionLanding(null);
      setCorrectionEntry({
        from: effectiveMode,
        offset,
        viewOffset: correctionModel.viewOffsetFor(offset),
      });
      setCorrectionAnnouncement("Correction view. Selecting text offers corrections.");
      return;
    }
    const viewOffset = correctionViewRef.current?.captureOffset() ?? correctionEntry.viewOffset;
    const offset = correctionModel.readingOffsetFor(viewOffset);
    const active = document.activeElement;
    const refocus =
      active === null || active === document.body || active.closest(".correction-view") !== null;
    currentAnchorOffsetRef.current = offset;
    lastPreciseAnchorRef.current = offset;
    pendingCorrectionExitRef.current = { offset, refocus };
    markProgrammaticScroll();
    setCorrectionEntry(null);
    setCorrectionAnnouncement(
      correctionEntry.from === "paginated"
        ? "Back to paged reading."
        : "Back to scrolling reading.",
    );
  }, [
    article,
    correctionModel,
    correctionEntry,
    handoff,
    captureModeSwapAnchor,
    effectiveMode,
    readAloudState,
    readAloudContinuationPending,
    pauseOrResumeReadAloud,
    markProgrammaticScroll,
    saveLocationNow,
    setCorrectionAnnouncement,
    setCorrectionLanding,
  ]);

  // ── Printed pages (issue #234, ADR 0027) ─────────────────────────────
  // Offered while printed pages are on: a standalone PDF article's own
  // choice, or a PDF book's for every chapter. The kept file belongs to the
  // article or to the book.
  const printedOwner = useMemo<PrintedPagesOwner | null>(() => {
    if (!originalArticle) return null;
    const meta = originalArticle.ingestionMeta;
    if (meta?.bookId !== undefined) {
      return chapterContext?.book.printedPages === true &&
        chapterContext.book.source === "pdf-upload"
        ? { kind: "book", bookId: meta.bookId }
        : null;
    }
    return originalArticle.printedPages === true && meta?.source === "pdf"
      ? { kind: "article", articleId: originalArticle.id }
      : null;
  }, [originalArticle, chapterContext]);
  // The page each block of the text being read starts on (null without
  // page evidence: the article opens at the first page).
  const printedPages = useMemo(
    () =>
      article && originalArticle
        ? shownBlockPages(article, originalArticle, originalArticle.ingestionMeta?.blockPages)
        : null,
    [article, originalArticle],
  );
  // Enter / leave — the Correction view's discipline: entry carries the
  // reading position in; leaving makes the printed page's place the
  // reading position in the mode the reader came from. Each article
  // remembers the view it was last read in.
  const handleTogglePrintedPages = useCallback(
    (entryOffset?: number) => {
      if (!article || correctionActiveRef.current) return;
      if (printedEntry === null) {
        if (printedOwner === null) return;
        handoff.cancelPending();
        const offset = entryOffset ?? captureModeSwapAnchor(effectiveMode === "scrolling");
        // Read-aloud stays in the reading modes: it pauses on entry.
        if (readAloudState === "playing" || readAloudContinuationPending) {
          pauseOrResumeReadAloud();
        }
        markProgrammaticScroll();
        saveLocationNow(offset);
        setPrintedEntry({ from: effectiveMode, offset });
        setPrintedAnnouncement("Printed pages.");
        void saveLastView(article.id, "printed-pages");
        return;
      }
      const offset = printedViewRef.current?.captureOffset() ?? printedEntry.offset;
      const active = document.activeElement;
      const refocus =
        active === null || active === document.body || active.closest(".printed-pages") !== null;
      currentAnchorOffsetRef.current = offset;
      lastPreciseAnchorRef.current = offset;
      pendingCorrectionExitRef.current = { offset, refocus, focus: ".printed-pages-toggle" };
      markProgrammaticScroll();
      setPrintedEntry(null);
      setPrintedNotShown(null);
      setPrintedAnnouncement(
        printedEntry.from === "paginated" ? "Back to paged reading." : "Back to scrolling reading.",
      );
      void saveLastView(article.id, "text");
    },
    [
      article,
      printedEntry,
      printedOwner,
      handoff,
      captureModeSwapAnchor,
      effectiveMode,
      readAloudState,
      readAloudContinuationPending,
      pauseOrResumeReadAloud,
      markProgrammaticScroll,
      saveLocationNow,
    ],
  );
  // An article last read in printed pages opens in them, once per arrival,
  // at the saved reading position (read here: the reading surface's own
  // restore may not have landed yet).
  const printedOpenedForRef = useRef<string | null>(null);
  const togglePrintedRef = useRef(handleTogglePrintedPages);
  togglePrintedRef.current = handleTogglePrintedPages;
  useEffect(() => {
    if (status !== "ready" || !article || !originalArticle || printedOwner === null) return;
    const id = originalArticle.id;
    if (printedOpenedForRef.current === id) return;
    if (originalArticle.lastView !== "printed-pages") {
      printedOpenedForRef.current = id;
      return;
    }
    let cancelled = false;
    void loadLocation(article.id, textStamp(article).revision).then((stored) => {
      if (cancelled || printedActiveRef.current || printedOpenedForRef.current === id) return;
      printedOpenedForRef.current = id;
      togglePrintedRef.current(
        stored.ok && stored.location
          ? storedOffsetInShown(stored.location, originalArticle, corrections)
          : 0,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [status, article, originalArticle, printedOwner, corrections]);
  // A page turn is a reading move: the page's place is the saved position.
  const handlePrintedPlaceChange = useCallback(
    (offset: number) => {
      currentAnchorOffsetRef.current = offset;
      lastPreciseAnchorRef.current = offset;
      saveLocationNow(offset);
    },
    [saveLocationNow],
  );

  // The reader bar's Read aloud tool: the entry the floating idle button used to
  // be. It starts a session when none exists and stops the one that does;
  // the transport bar mounts only while a session runs.
  const readAloudSessionActive = readAloudState !== "stopped" || readAloudContinuationPending;
  const readAloudEntry: "hidden" | "idle" | "active" =
    settings.showReadAloud &&
    speechSynthesisAvailable() &&
    correctionEntry === null &&
    printedEntry === null
      ? readAloudSessionActive
        ? "active"
        : "idle"
      : "hidden";
  // The C shortcut: registered whenever an article is open (the reading
  // <article> is unmounted while the view is up, so it cannot depend on
  // articleEl the way M does). Plain C only — Ctrl/Cmd+C stays copy — and
  // never from form fields or dialogs (the isFormField contract).
  const handleToggleCorrectionViewRef = useRef(handleToggleCorrectionView);
  handleToggleCorrectionViewRef.current = handleToggleCorrectionView;
  useEffect(() => {
    if (!article) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (shortcutIsTaken(event)) return;
      if (event.key === "c" || event.key === "C") {
        handleToggleCorrectionViewRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article]);
  // Issue #169 — the D shortcut flips the appearance between Light and Dark
  // (keeping the theme). From "Match system" it pins the opposite of what
  // shows now — the reader asked for the other version. Plain D only, never
  // from form fields or dialogs (the isFormField contract); colors swap,
  // nothing reflows, so the reading position holds. Announced politely.
  const [appearanceAnnouncement, setAppearanceAnnouncement] = useState("");
  const flipAppearanceRef = useRef(() => {});
  flipAppearanceRef.current = () => {
    const next = flippedAppearance(resolvedAppearance);
    update({ appearance: next });
    setAppearanceAnnouncement(next === "dark" ? "Dark appearance." : "Light appearance.");
  };
  useEffect(() => {
    if (!article) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (shortcutIsTaken(event)) return;
      if (event.key === "d" || event.key === "D") flipAppearanceRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article]);
  // Issue #323 — ? opens Keyboard shortcuts (CONTEXT.md), from the reading,
  // the Correction view and Printed pages alike, never from a field or
  // another dialog. event.key, not a code: ? sits on different keys on
  // different layouts (Shift+/ on a US keyboard), so Shift is allowed.
  // Settings → Keyboard opens it too, through the registered opener.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  useEffect(() => {
    if (!article) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== SHORTCUTS_KEY || shortcutIsTaken(event)) return;
      event.preventDefault();
      setShortcutsOpen(true);
    };
    window.addEventListener("keydown", onKey);
    const unregister = registerShortcutsOpener(() => setShortcutsOpen(true));
    return () => {
      window.removeEventListener("keydown", onKey);
      unregister();
    };
  }, [article]);
  // The leave landing, once the reading <article> is back. Paged reading
  // lands through PaginatedSurface's initialAnchorOffset (seeded from
  // currentAnchorOffsetRef above); scrolling reading jumps here. Focus that
  // was inside the view returns to the header toggle, never <body> — and
  // when the toggle is opt-out (hidden once the view is down: the reader
  // came in by C), to the reading-mode toggle, the mode they returned to.
  useEffect(() => {
    const exit = pendingCorrectionExitRef.current;
    if (!exit || correctionEntry !== null || printedEntry !== null || !article || !articleEl) {
      return;
    }
    if (exit.refocus) {
      focusBandControl(
        exit.focus ??
          (document.querySelector(".reader-bar .correction-toggle")
            ? ".correction-toggle"
            : ".mode-toggle:not(.correction-toggle)"),
      );
    }
    if (isPaginated) {
      pendingCorrectionExitRef.current = null;
      return;
    }
    const rafId = requestAnimationFrame(() => {
      pendingCorrectionExitRef.current = null;
      if (!articleRef.current) return;
      jumpProgrammatically(article, exit.offset, {
        mode: "scrolling",
        surface: null,
        blocks: queryBlocks(articleRef.current),
        endLanding: true,
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [correctionEntry, printedEntry, article, articleEl, isPaginated, jumpProgrammatically]);

  // Delegated passage activation opens the unified annotation panel. Keep
  // InlineRenderer presentational and omit the hidden measurement surface.
  useEffect(() => {
    const root = articleRef.current;
    if (!article || !root) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const mark = target?.closest?.("mark.highlight[data-highlight-id]") as HTMLElement | null;
      if (!mark) return;
      const id = mark.getAttribute("data-highlight-id");
      const api = highlightApiRef.current;
      if (id && api) {
        // Keyboard activation (Enter — useSelectionToolbar) passes
        // focus:true so the controls take focus; the pointer path leaves
        // focus where the browser put it (the mark).
        api.setControlsFor({ id, rect: mark.getBoundingClientRect(), focus: false });
      }
    };
    root.addEventListener("click", onClick);
    return () => {
      root.removeEventListener("click", onClick);
    };
  }, [article, articleEl]);

  // Phase 4 Plan 04-04 (D4-10 anchor tracking — scrolling mode): keep
  // currentAnchorOffsetRef fresh on every scroll so the capture at toggle
  // time reads the live position. Only registered in scrolling mode.
  // Issue #246 — the capture is ALSO the scrolling reading-move seam: each
  // reader scroll runs the completion classifier over the (prev → next)
  // anchor pair. Programmatic scrolls (jumps, restores, landings — marked
  // via markProgrammaticScroll) complete nothing; an absolute-bottom scroll
  // is the SAME equivalence the scroll-save end-pin already asserts (the
  // pinned total — readingPosition's atScrollBottom), so the assignment's
  // chapter completes there and a whole work's chapters complete as if the
  // move reached the end-pin. The registration call syncs the anchor only —
  // it is never classified as a move.
  useEffect(() => {
    if (isPaginated || !article || !articleEl) return;
    let registered = false;
    const capture = () => {
      if (!articleRef.current) return;
      const prev = currentAnchorOffsetRef.current;
      const next = computeTopVisibleOffset(article, queryBlocks(articleRef.current));
      currentAnchorOffsetRef.current = next;
      if (!registered) {
        registered = true;
        return; // the registration sync — never a move
      }
      if (navigationScrollGate.isArmed()) {
        // A native Home/End glide can outlive the initial suppression
        // interval. Keep the entire navigation stream non-reading until
        // it is quiet, or a fresh reading input explicitly interrupts it.
        markProgrammaticScroll();
        return;
      }
      if (
        atScrollBottom({
          scrollY: window.scrollY,
          viewportHeight: window.innerHeight,
          scrollHeight: document.documentElement.scrollHeight,
        }) ||
        // Issue #58 — the end of the MAIN TEXT is the end: the notes region
        // in view is the same equivalence as the absolute bottom.
        (next < endPinOffset(article) &&
          mainTextEndInView({
            notesTop: notesRegionTop(articleEl),
            viewportHeight: window.innerHeight,
          }))
      ) {
        const bottomAssignment =
          assignmentRef.current !== null && assignmentRef.current.kind === "destination"
            ? assignmentRef.current.destination
            : undefined;
        if (bottomAssignment !== undefined) {
          completeChapterRef.current(bottomAssignment.id);
        } else {
          noteReadingMoveRef.current(prev, endPinOffset(article));
        }
        return;
      }
      noteReadingMoveRef.current(prev, next);
    };
    capture(); // initialize at current scroll
    window.addEventListener("scroll", capture, { passive: true });
    // Issue #246 — a reflow the READER did not cause (viewport resize,
    // typography apply) can shift the anchor forward; a scroll event that
    // merely reflects such a shift is not a reading move. Resizes arm the
    // same suppression window the programmatic jumps use.
    const onResize = () => markProgrammaticScroll();
    window.addEventListener("resize", onResize);
    // Issue #246 — End/Home are NAVIGATION keys (jump to the document's
    // end/start): the scroll stream they animate would otherwise look like
    // a sequence of small traversals and fabricate chapter completion.
    // Arming at keydown precedes every scroll event they produce. The
    // step keys (arrows, PageUp/PageDown, space) stay reading moves —
    // viewport-scale steps THROUGH the text.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "End" || event.key === "Home") markProgrammaticScroll();
      else if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", " "].includes(event.key)) {
        navigationScrollGate.release();
      }
    };
    const onReadingInput = () => {
      navigationScrollGate.release();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onReadingInput, { passive: true });
    window.addEventListener("touchstart", onReadingInput, { passive: true });
    window.addEventListener("pointerdown", onReadingInput, { passive: true });
    return () => {
      window.removeEventListener("scroll", capture);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onReadingInput);
      window.removeEventListener("touchstart", onReadingInput);
      window.removeEventListener("pointerdown", onReadingInput);
    };
    // The classifier inputs read through refs (the latest-ref pattern) so a
    // completion write's re-render never re-registers the listener.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaginated, article, articleEl]);

  // Spec #66 / issue #57 — the Footnote excursion's routing, shared by both
  // modes. Following a reference records the occurrence left from (and, in
  // scrolling mode, where its marker sat on screen); a return clears the
  // excursion BEFORE its landing commits, so that landing saves normally.
  const routeFootnoteClick = useCallback(
    (anchor: HTMLAnchorElement, viewportTop?: number): FootnoteLinkRoute | null => {
      if (!article) return null;
      const route = routeFootnoteLink(article, anchor, excursionRef.current);
      if (!route) return null;
      if (route.kind === "follow") {
        excursionRef.current =
          viewportTop === undefined ? route.excursion : { ...route.excursion, viewportTop };
        // Re-hold whatever save is pending (the page or scroll position
        // the reader was at a moment ago) at the reference itself.
        scheduleLocationSave(route.excursion.offset);
      } else {
        excursionRef.current = null;
      }
      return route;
    },
    [article, scheduleLocationSave],
  );
  const routeFootnoteClickRef = useRef(routeFootnoteClick);
  routeFootnoteClickRef.current = routeFootnoteClick;
  // The paged surface's routing hook (stable identity: reads the ref).
  const routePagedFootnoteLink = useCallback(
    (anchor: HTMLAnchorElement) => routeFootnoteClickRef.current(anchor)?.targetId ?? null,
    [],
  );
  // A new article (or chapter) never inherits an excursion.
  useEffect(() => {
    excursionRef.current = null;
  }, [article?.id]);

  // Scrolling mode: references and returns are routed here rather than by
  // the native fragment hop, so focus lands ON the note (li tabIndex -1)
  // and back ON the marker, the return restores the marker's place on
  // screen, and the URL stays free of fragment churn (the paged surface's
  // discipline). The jump is programmatic: it neither reads as a reading
  // move nor ends the excursion it just began.
  useEffect(() => {
    if (isPaginated || !articleEl) return;
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.(
        "a[href^='#fn-']",
      ) as HTMLAnchorElement | null;
      if (!anchor || anchor.closest(".article-body-measurement")) return;
      const route = routeFootnoteClickRef.current(anchor, anchor.getBoundingClientRect().top);
      if (route === null) return;
      const target = document.getElementById(route.targetId);
      if (!target) return;
      event.preventDefault();
      markProgrammaticScroll();
      const originTop = route.kind === "return" ? route.origin?.viewportTop : undefined;
      if (originTop !== undefined) {
        // Back to the marker's own place on screen (same layout, same spot).
        window.scrollBy({
          top: target.getBoundingClientRect().top - originTop,
          behavior: "instant",
        });
      } else {
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      target.focus({ preventScroll: true });
    };
    // Reading on in scrolling mode is the reader's own scroll INPUT —
    // wheel, touch, a scroll key, the scrollbar — never a scroll event as
    // such: layout settling, a mode swap's landing and the jump above all
    // scroll without the reader. The input precedes its scroll, so that
    // scroll already saves normally.
    const readOn = () => {
      excursionRef.current = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(event.key)) return;
      const t = event.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      readOn();
    };
    const onPointerDown = (event: PointerEvent) => {
      // The scrollbar: a press on the root element itself.
      if (event.target === document.documentElement) readOn();
    };
    articleEl.addEventListener("click", onClick);
    window.addEventListener("wheel", readOn, { passive: true });
    window.addEventListener("touchmove", readOn, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      articleEl.removeEventListener("click", onClick);
      window.removeEventListener("wheel", readOn);
      window.removeEventListener("touchmove", readOn);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [isPaginated, articleEl, markProgrammaticScroll]);

  // Phase 4 Plan 04-04 (D4-10 anchor apply — paginated→scrolling): after the
  // mode swap commits, silent-scroll the scrolling ArticleBody to the captured
  // offset via jumpToOffset (Issue #5 — the ONE jump tail; the module resolves
  // the target through the SAME findScrollTarget helper Phase 2's
  // location-restore uses, no fork). rAF-deferred so the blocks are positioned
  // before the query.
  //
  // Phase 4 Plan 04-05: tracks effectiveMode (NOT settings.readingMode) so a
  // session-override fallback flip (which does NOT change settings.readingMode)
  // still triggers the paginated→scrolling re-anchor.
  const prevEffectiveModeRef = useRef(effectiveMode);
  // Layout phase (issue #257 follow-up): the arrival is handed over before
  // the browser paints the other surface, so the scrolling landing below
  // can run in the same frame — never a painted frame at the work's start.
  useLayoutEffect(() => {
    const prev = prevEffectiveModeRef.current;
    prevEffectiveModeRef.current = effectiveMode;
    const swap = pendingModeSwapRef.current;
    if (!swap || prev === effectiveMode) return;
    pendingModeSwapRef.current = null;
    // Issue #257 — the arrival (below) waits until the other surface is
    // ready. The scrolling→paginated passage itself is handled by
    // PaginatedSurface's initialAnchorOffset prop (read at mount from
    // currentAnchorOffsetRef).
    swapArrivalRef.current = { ...swap, to: effectiveMode };
  }, [effectiveMode]);

  // Issue #10 — the parent no longer measures paginated geometry. The
  // .page-viewport content-box height and the article-top metadata spot's
  // first-page reserve are owned by PaginatedSurface (resize observation of
  // its own viewport + chrome; both halves of the reserved-height convention
  // read its own measurement), which reports geometry readiness upward
  // through its single onGeometryReady callback.
  //
  // Plan 12-06 (D12-05): pageState staleness across paginated-branch
  // unmounts. The old render-time state-reset hack (the prevIsPaginated
  // compare) is gone; this effect covers the same stale-flash surface: when
  // the paginated branch unmounts (mode swap, fallback session flip, article
  // swap), pageState nulls while NO pageState chrome is rendered (the
  // scrolling + pending branches never read it), so the remount render
  // already sees null — the chapter nav / final-page gating re-arms on the
  // next pagination commit (onAnchorChange), and a stale "final page" from
  // the previous paginated session can never flash on re-entry.
  const paginatedActive =
    isPaginated && (windowedPagination || trustedView !== null) && articleEl !== null;
  const PaginationSurface = windowedPagination ? WindowedPaginatedSurface : PaginatedSurface;
  // Issue #206 — the page indicator's progress measure: the per-device
  // choice, the open chapter's place in its book, and the book progress at
  // the committed page's anchor — the same algebra (bookTextProgress) the
  // library's book progress runs over the saved locations, with the open
  // chapter's live position standing in for its saved one.
  const { measure: storedProgressMeasure, onMeasureChange: chooseProgressMeasure } =
    useProgressMeasureChoice();
  const indicatorBook = chapterContext?.book ?? null;
  const indicatorArticleId = article?.id ?? null;
  const latestLocations = snapshot.latestLocationByArticleId;
  const chapterTotals = snapshot.totalsByArticleId;
  const progressMeasure = useMemo<PageIndicatorMeasure>(() => {
    if (indicatorBook === null || indicatorArticleId === null) {
      return { measure: storedProgressMeasure, onMeasureChange: chooseProgressMeasure };
    }
    const chapterIds = indicatorBook.chapterArticleIds;
    return {
      measure: storedProgressMeasure,
      onMeasureChange: chooseProgressMeasure,
      chapter: {
        ordinal: chapterOrdinal(indicatorBook, indicatorArticleId),
        total: chapterIds.length,
      },
      bookProgressAt: (anchorOffset: number) =>
        bookTextProgress(
          chapterIds,
          (id) =>
            id === indicatorArticleId ? anchorOffset : latestLocations.get(id)?.graphemeOffset,
          (id) => chapterTotals.get(id),
          indicatorArticleId,
        ),
    };
  }, [
    indicatorBook,
    indicatorArticleId,
    storedProgressMeasure,
    chooseProgressMeasure,
    latestLocations,
    chapterTotals,
  ]);
  // Issue #205 — the mounted surface reports when its chapter is prepared
  // (pages laid out and checked up front, or the ceiling passed); until
  // then the page stays covered by the loading state.
  const [surfacePrepared, setSurfacePrepared] = useState(false);
  useEffect(() => {
    if (!paginatedActive) {
      setPageState(null);
      setSurfacePrepared(false);
    }
  }, [paginatedActive]);

  // The held text goes in the commit that shows the page, before it paints,
  // or at once when the switch ends up anywhere but on pages.
  useLayoutEffect(() => {
    if (effectiveMode === "paginated" && !surfacePrepared) return;
    releaseHoldRef.current?.();
    releaseHoldRef.current = null;
  }, [effectiveMode, surfacePrepared, articleId]);

  // Issue #257 follow-up — into scrolling, the passage and the reader's line
  // land in the layout phase of the commit that mounts the scrolling body,
  // before it is painted. Waiting for the page state's reset (a passive
  // effect) and a frame painted the scrolling body at the work's start for
  // a moment first — long works visibly jumped to the beginning.
  const landScrollingArrival = useCallback(
    (arrival: SwapArrival, root: HTMLElement): boolean => {
      if (!article) return false;
      const blocks = queryBlocks(root);
      if (blocks.length === 0) return false;
      const line = arrival.line ?? null;
      if (line !== null || arrival.offset > 0) {
        jumpProgrammatically(article, line?.offset ?? arrival.offset, {
          mode: "scrolling",
          surface: null,
          blocks,
          endLanding: line === null,
        });
      }
      if (line !== null) {
        const top = lineTopAt(article, root, line.offset);
        if (top !== null && top !== line.y) {
          window.scrollBy({ top: top - line.y, behavior: "instant" });
        }
      } else if (arrival.offset > 0) {
        // Issue #310 — no line came along (nothing of the reader's was on
        // screen yet): the passage just landed is the line to switch back to.
        const top = lineTopAt(article, root, arrival.offset);
        if (top !== null) arrival.landedLine = { offset: arrival.offset, y: top };
      }
      pendingRestoreOffsetRef.current = null; // shown, in scrolling
      swapSaveHoldRef.current = { until: 0, landedScrollY: window.scrollY };
      arrival.landedScrollY = window.scrollY;
      return true;
    },
    [article, jumpProgrammatically],
  );
  useLayoutEffect(() => {
    const arrival = swapArrivalRef.current;
    if (!arrival || arrival.landedScrollY !== undefined || arrival.to !== "scrolling") return;
    if (effectiveMode !== "scrolling" || paginatedActive) return;
    const root = articleRef.current;
    if (root) landScrollingArrival(arrival, root);
  }, [effectiveMode, paginatedActive, landScrollingArrival]);

  // The Reading mode switch's arrival (D4-10 + issue #257), once the other
  // surface is ready: scrolling once the page state is gone (the selection
  // toolbar's surface reset has run), pages once the surface has prepared
  // its pages. rAF-deferred so the blocks are positioned before the query.
  //   - into scrolling: land the passage through jumpToOffset (Issue #5 —
  //     the ONE jump tail), then move the reader's line to the height it
  //     had, as far as the document lets the window scroll. Without a line
  //     the passage lands at the top (the 260908-oht end landing for an
  //     offset at the article total).
  //   - both: select the carried selection again; the selection toolbar
  //     comes back on it through its own selectionchange path.
  // Silent and instant either way (A11Y-06: never a smooth scroll).
  useEffect(() => {
    const arrival = swapArrivalRef.current;
    if (!arrival || !article) return;
    if (arrival.to !== effectiveMode) {
      swapArrivalRef.current = null; // superseded by a later switch
      return;
    }
    const ready =
      arrival.to === "scrolling"
        ? pageState === null
        : paginatedActive && surfacePrepared && pageState !== null;
    if (!ready) return;
    const rafId = requestAnimationFrame(() => {
      const root = articleRef.current;
      if (swapArrivalRef.current !== arrival || !root) return;
      swapArrivalRef.current = null;
      if (arrival.to === "scrolling") {
        // Normally landed already in the layout phase; this is the fallback
        // for a body that had no blocks at that commit.
        if (arrival.landedScrollY === undefined) landScrollingArrival(arrival, root);
      } else {
        swapSaveHoldRef.current = { until: 0, landedScrollY: null };
      }
      const line = arrival.line ?? arrival.landedLine ?? null;
      swapLineMemoryRef.current =
        line === null
          ? null
          : {
              articleId: article.id,
              to: arrival.to,
              line,
              landedAt:
                arrival.to === "scrolling"
                  ? (arrival.landedScrollY ?? window.scrollY)
                  : currentAnchorOffsetRef.current,
            };
      const carried = arrival.selection ?? null;
      const restored = carried === null ? null : restoreCarriedSelection(article, root, carried);
      carriedSelectionRef.current =
        carried !== null && restored !== null ? { carried, restored } : null;
    });
    return () => cancelAnimationFrame(rafId);
  }, [article, effectiveMode, pageState, paginatedActive, surfacePrepared, landScrollingArrival]);
  // Issue #205 — the next chapter is prepared ahead from the last pages of
  // this one (read in idle time, its first pages measured offscreen), so the
  // turn past the chapter's end usually shows no loading state.
  const chapterPrefetch = useChapterPrefetch({
    original: originalArticle,
    corrections,
    prevId: chapterContext?.prevId,
    nextId: assignment === null ? chapterContext?.nextId : undefined,
    nearEnd: nearChapterEnd(pageState),
    enabled: paginatedActive && windowedPagination && assignment === null,
    settings,
  });
  const takePreparedChapter = chapterPrefetch.take;
  // Issue #205 — the loading card. The open is busy while the article loads
  // and, in paginated mode, until the surface has prepared the chapter. The
  // card appears only after a short delay and, once up, stays a minimum
  // time (useLoadingCard); its wording and the place it was first drawn
  // ("route" = the loading screen, "surface" = over the page) are captured
  // when it appears, so the one polite announcement is never repeated when
  // the loading screen hands over to the reading surface.
  const loadingBusy =
    status === "loading" ||
    (status === "ready" &&
      isPaginated &&
      correctionEntry === null &&
      printedEntry === null &&
      !surfacePrepared);
  const loadingContext = useMemo<{ label: LoadingLabel; where: "route" | "surface" }>(
    () => ({
      label: loadingLabel(articleId, libraryStatus === "ready" ? snapshot : null),
      where: status === "loading" ? "route" : "surface",
    }),
    [articleId, libraryStatus, snapshot, status],
  );
  const loadingCard = useLoadingCard(loadingBusy, articleId, loadingContext);
  // Issue #280 — ONE element for the whole open. The loading screen and the
  // reading surface are separate trees, so a card drawn inside each was torn
  // down at the handover and drawn again: it faded in from nothing a second
  // time, at another height. Both returns below render this same keyed
  // element beside their <main>, so React keeps it (and its animations)
  // across the handover; .reader-loading-overlay keeps it in one place.
  const loadingCardView =
    loadingCard !== null &&
    status !== "error" &&
    correctionEntry === null &&
    printedEntry === null ? (
      <div key="loading-card" className="reader-loading-overlay">
        <LoadingCard text={loadingCard.label.text} />
      </div>
    ) : null;

  // Phase 4 Plan 04-05 (PAGE-04 + PAGE-09 — DiagnosticBus subscription) +
  // issue #240: subscribe to the SAME DiagnosticBus instance threaded from
  // useMeasurement (T-04 contract — never construct a second
  // `new DiagnosticBus()` here). Failure events route through the ONE
  // validated classifier: unpageable-content flips the session to scrolling
  // (disclosed + reversible), processing-error keeps the reader's selected
  // mode and surfaces retry + explicit escape routes. Supersession and
  // cancellation emit no failure events, so they never reach this path. The
  // copy is the classifier's STATIC text (T-04-14: DiagnosticEvent fields are
  // NEVER rendered raw). The session flip does NOT call
  // update({readingMode}) — the persisted preference is untouched (T-04-15).
  useEffect(() => {
    // The ONE classification application: banner copy rides the validated
    // failure; only unpageable content moves the session override.
    const applyFailure = (failure: PaginationFailure): void => {
      setFallbackFailure(failure);
      if (failure.flipsToScrolling) switchSessionToScrolling();
    };
    // Seed from recent() in case a fallback fired before subscribe registered
    // (parent effects run after the child useMeasurement engine mount; a
    // synchronous emit would otherwise be missed). Stale-seed safety: this
    // effect is declared BEFORE the article-load effect, whose body clears
    // fallbackFailure on every articleId change — so a remount that seeds
    // from a previous article's buffered failure never paints its banner.
    const recent = diagnostics.recent();
    const lastFailure = [...recent]
      .reverse()
      .find((e) => e.kind === "dom-fallback" || e.kind === "measurement-error");
    if (lastFailure) {
      const seeded = classifyPaginationFailure(lastFailure);
      if (seeded) applyFailure(seeded);
    }
    const unsub = diagnostics.subscribe((event) => {
      const failure = classifyPaginationFailure(event);
      if (failure) applyFailure(failure);
    });
    return unsub;
  }, [diagnostics, switchSessionToScrolling]);

  // Load article on articleId change (cancelled-flag pattern preserved from
  // Phase 1 — a slow load cannot overwrite a fast in-flight update).
  useEffect(() => {
    let cancelled = false;
    // Issue #238 — article-swap truthing for a pending handoff: a pending
    // route assignment is cancelled (a different navigation won the race),
    // and an intent that does not target THIS arriving article is stale
    // (the reader jumped elsewhere) — dropped. An intent whose target IS
    // the arriving article survives for the arrival effect to consume.
    handoff.supersede(articleId);
    setStatus("loading");
    setArticle(null);
    setSavedDetails(null);
    // Reset restore state on article swap so a stale marker from the
    // previous article doesn't flash before the new article's restore runs.
    setRestorationMarker(null);
    restorationMarkerArticleRef.current = null;
    setProgress(0);
    // Phase 4 Plan 04-05: reset the fallback banner + session-mode override
    // on article swap so a fallback from the previous article doesn't carry
    // over (the DiagnosticBus ring buffer is shared across articles via the
    // stable useMeasurement diagnosticsRef, so recent() seed alone cannot
    // distinguish articles).
    setFallbackFailure(null);
    setSessionModeOverride(null);
    // Issue #70 — the Correction view belongs to the article it was entered on.
    setCorrectionEntry(null);
    setCorrections(NO_CORRECTIONS);
    // Issue #234 — so do Printed pages.
    setPrintedEntry(null);
    setPrintedNotShown(null);
    pendingCorrectionExitRef.current = null;
    // Phase 5 Plan 05-02: reset annotation state on article swap so a stale
    // announcement from the previous article doesn't flash. The selection-
    // toolbar trio (rect/capture/saved Range) is reset by useSelectionToolbar
    // on the [article] transition (Issue #9).
    setAnnotationAnnouncement(null);
    highlightApiRef.current = null;
    handleHighlightCounts(0, 0);
    // Phase 5 Plan 05-04: reset the one-time unresolved-announce guard so
    // the new article's eager batch-resolve can fire its own "{N} couldn't
    // be relocated." announce if it has unresolved highlights.
    unresolvedAnnouncedRef.current = false;
    // Plan 12-06 (D12-08 + D12-05): the epub-chapter context is a render-
    // body derivation over (article, snapshot) since Issue #8 — the old
    // chapter-context state resets are structurally impossible (a swap
    // recomputes from the new article; no stale book line / nav can flash).
    setPageState(null);
    setSurfacePrepared(false);
    // Issue #10: the metadata-spot reserve is owned by PaginatedSurface now
    // (measured once per surface mount) — no parent-side reserve state to
    // reset on article swap.
    // Plan 12-06 (Rule 1 — chapter links are the first article→article
    // navigation that keeps ArticleView MOUNTED): reset the D4-10 anchor
    // refs on swap. A stale offset from the previous article would feed
    // PaginatedSurface's initialAnchorOffset on its fresh mount and land
    // the NEXT chapter at the previous article's passage (its final page)
    // instead of the chapter start. Resetting mirrors the fresh-mount
    // behavior every library open already gets.
    currentAnchorOffsetRef.current = 0;
    lastPreciseAnchorRef.current = null;
    pendingRestoreOffsetRef.current = null;
    // Issue #244 — a pending continue-the-work landing belongs to the
    // article it was issued in: an article swap abandons it.
    pendingContinueOffsetRef.current = null;
    setStarterRemoved(false);
    // Issue #205 — a chapter kept or prepared ahead opens without a read.
    const prepared = articleId === STARTER_ARTICLE_ID ? undefined : takePreparedChapter(articleId);
    if (prepared) {
      setCorrections(prepared.corrections);
      setArticle(prepared.original);
      setStatus("ready");
      return () => {
        cancelled = true;
      };
    }
    Promise.all([
      openArticle(articleId),
      articleId === STARTER_ARTICLE_ID ? isStarterRemoved() : Promise.resolve(false),
      // Spec #68 / #71 — the corrections load with the article (never
      // throws; a failed read reads as the original).
      loadCorrections(articleId),
    ])
      .then(([a, removed, loadedCorrections]) => {
        if (cancelled) return;
        setStarterRemoved(removed);
        setCorrections(loadedCorrections);
        setArticle(a);
        setStatus(a ? "ready" : "error");
        // Plan 12-06 (D12-08 + D12-05) + Issue #8 — the epub-chapter
        // context + neighbor links derive from the ONE LibrarySnapshot in
        // the render body (chapterContext above): no per-open getBook, no
        // per-neighbor openArticle reads, no post-load state machine. The
        // load effect owns ONLY the article itself.
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
    // takePreparedChapter is stable (one cache per reader).
  }, [articleId, articleReload, handleHighlightCounts, handoff, takePreparedChapter]);

  // Plan 14-03 Task 2 (D14-02/D14-06/D14-07 — Pitfall 8) — the
  // per-destination title effect, keyed on ALL THREE truth inputs so
  // every async truth change rewrites: the tolerant Book lookup
  // upgrades an EPUB chapter's title when chapterContext resolves
  // (standalone form first, combined chapter—book form after). Loading
  // (article null) writes NOTHING — a transient state is never a stale
  // lie (T-14-06); the previous destination's title (or the index.html
  // static default on cold load) stands until real truth arrives. The
  // error branch is a truthful destination of its own (D14-06):
  // apostrophe, no trailing period — the visible h1 keeps its own
  // period. Writes only — no cleanup/restore-on-unmount (every
  // destination sets its own title; D14-11: overlays carry zero title
  // code by construction).
  useEffect(() => {
    if (status === "error") {
      setDocumentTitle(
        starterRemoved ? "Getting Started is unavailable" : "Couldn't open this article",
      );
      return;
    }
    if (!article) return; // loading transient — no write
    if (chapterContext) {
      // D14-07 — the combined content portion; the helper truncates the
      // COMBINED chapter—book string at 64 chars and appends the suffix
      // (mirrors the D12-08 reader context line's shape). Plan 17-03: the
      // ARTICLE half is the effective (reader-owned) title; the BOOK half is
      // the book's effective title (issue #220 — books gained overrides).
      setDocumentTitle(
        `${effectiveTitle(shown ?? article)} — ${effectiveBookTitle(chapterContext.book)}`,
      );
    } else {
      // Standalone article OR missing/corrupt book row (the tolerant
      // lookup returned null) — the effective title (Plan 17-03: the
      // override is the one name; canonical is the fallback).
      setDocumentTitle(effectiveTitle(shown ?? article));
    }
  }, [article, shown, chapterContext, status, starterRemoved]);

  // Plan 14-03 Task 3 (D14-01/D14-06) — the two route-change h1 focus
  // targets (tabindex=-1 pattern; texts and levels byte-stable).
  // articleH1Ref serves the h1-default branch inside the restore effect's
  // no-restore fall-through below; errorH1Ref serves the status-keyed
  // error-parity effect. Both are read ONLY inside those two sites (Pitfall
  // 1 — one decision point per destination truth, never a third competing
  // mount effect).
  const articleH1Ref = useRef<HTMLHeadingElement>(null);
  const errorH1Ref = useRef<HTMLHeadingElement>(null);
  const starterRestoreFocusRef = useRef(false);

  // Plan 10-03 (D10-03 / RECV-01.c + .i — deep-link jump): coordination
  // refs shared with the location-restore effect below.
  //   - jumpPendingRef: TRUE while a /h/<highlightId> param has neither
  //     jumped nor terminally no-op'd. The restore effect early-returns on
  //     it (Pitfall 3 — the deep-link jump wins because the reader
  //     explicitly asked for the highlight; the two restores never race).
  //   - jumpConsumedRef: the `${articleId}::${highlightId}` key already
  //     jumped (or calmly no-op'd) in THIS mount — effect re-runs (article
  //     identity churn, highlight reloads) cannot re-jump.
  const jumpPendingRef = useRef(false);
  const jumpConsumedRef = useRef<string | null>(null);

  // Plan 10-03: the on-mount deep-link jump. DECLARED BEFORE the
  // location-restore effect on purpose — effects run in declaration order,
  // so this effect claims jumpPendingRef in the same commit before the
  // restore effect checks it (Pitfall 3). The readiness gate waits out the
  // three async settles (research Pitfall 2) via a bounded rAF retry loop:
  //   (a) article truthy (effect gate below),
  //   (b) highlights loaded + the entry resolved,
  //   (c) in paginated mode only, the first pagination commit
  //       (surfaceRef.getPages() non-empty).
  // Once ready it reuses the handleNavigateBack tail EXACTLY (D5-11 — no
  // forked math), then strips the /h/ suffix. Every terminal path strips:
  // jump committed, loaded-but-unresolved, loaded-but-absent, or the retry
  // cap (T-10-03c — a never-settling pagination/annotation load cannot
  // spin forever; calm no-op).
  useEffect(() => {
    const jumpId = jumpHighlightId ?? jumpBookmarkId;
    if (jumpId === undefined) return; // normal open — no jump, restore runs
    handoff.cancelPending();
    // Claim pending BEFORE the early returns so the restore effect
    // (declared below) can never start racing the jump while the article
    // is still loading.
    jumpPendingRef.current = true;
    if (!article) return; // settle (a) not reached yet
    const jumpKey = `${article.id}::${jumpId}`;
    if (jumpConsumedRef.current === jumpKey) {
      // Already consumed within this mount — release the restore
      // suppression; later real navigation restores normally.
      jumpPendingRef.current = false;
      return;
    }

    let cancelled = false;
    const RETRY_CAP_MS = 5000; // ~5s of rAF retries before calm no-op
    const startedAt = performance.now();

    // Terminal path shared by every outcome: silently strip the /h/ suffix
    // and release the restore suppression. history.replaceState fires NO
    // hashchange/popstate (research Pitfall 1 — a location.hash assignment
    // would re-run the router, re-parse mid-view, and knock focus off the
    // <mark>). The URL is template-built from the validated article id
    // only — same-origin by construction, no user text enters it
    // (T-10-03b).
    const finish = () => {
      history.replaceState(history.state, "", `#/article/${article.id}`);
      jumpConsumedRef.current = jumpKey;
      jumpPendingRef.current = false;
    };

    const attempt = () => {
      if (cancelled) return;
      // Settle (b): the provider's eager batch-resolve populates
      // api.highlights atomically ([] → the full resolved set — see
      // useAnnotationState). [] = not loaded yet (keep waiting); non-empty
      // means the load completed, so an absent entry is terminal (Pitfall
      // 4 — deleted in another tab / hand-typed garbage → calm no-op).
      const target = (): { loaded: boolean; start: number | null } => {
        if (jumpHighlightId === undefined) {
          const { bookmarks, loadedFor } = bookmarksRef.current;
          const marked = bookmarks.find((b) => b.record.id === jumpBookmarkId);
          return { loaded: loadedFor === article.id, start: marked?.stop?.start ?? null };
        }
        const highlights = highlightApiRef.current?.highlights ?? [];
        const resolved = highlights.find((h) => h.record.id === jumpHighlightId);
        return { loaded: highlights.length > 0, start: resolved?.resolvedPosition?.start ?? null };
      };
      const { loaded, start } = target();
      if (loaded && start === null) {
        // Loaded, and either not among the rows or not found in the text —
        // terminal calm no-op (Pitfall 4; the drawer precedent disables
        // jumps for uncertain anchors).
        finish();
        return;
      }
      // Settle (c): paginated mode only — the first pagination commit.
      const pages = isPaginated ? (surfaceRef.current?.getPages() ?? null) : null;
      if (isPaginated && (!pages || pages.length === 0)) {
        if (performance.now() - startedAt >= RETRY_CAP_MS) {
          finish(); // bounded — never-committing surface (T-10-03c)
          return;
        }
        requestAnimationFrame(attempt);
        return;
      }
      if (start === null || !articleRef.current) {
        // The rows still loading, or the article DOM
        // not yet committed — keep waiting under the same cap.
        if (performance.now() - startedAt >= RETRY_CAP_MS) {
          finish();
          return;
        }
        requestAnimationFrame(attempt);
        return;
      }

      // ── Ready: the ONE jump tail (Issue #5 — jumpToOffset owns the mode
      // branch, target resolution, and the D4-07 settle guard); highlight
      // jumps land the mark mid-viewport and focus it after settle. ──
      const articleEl = articleRef.current;
      jumpProgrammatically(article, start, {
        mode: isPaginated ? "paginated" : "scrolling",
        surface: surfaceRef.current,
        blocks: articleEl ? queryBlocks(articleEl) : [],
        scrollAlignment: "center",
        onSettled: () => {
          if (jumpHighlightId === undefined) {
            arriveAtBookmarkRef.current(jumpId, true);
            return;
          }
          document.getElementById(`hl-${jumpHighlightId}`)?.focus();
          setCurrentHighlightId(jumpHighlightId);
        },
      });

      // Strip AFTER the jump commits.
      finish();
    };

    requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
    };
  }, [article, jumpHighlightId, jumpBookmarkId, isPaginated, handoff, jumpProgrammatically]);

  // ── Issue #238: the book-handoff ARRIVAL effect ──
  // Declared BEFORE the location-restore effect (same-commit ordering —
  // the jumpPendingRef discipline): a chapter crossed into deliberately
  // lands at its BOUNDARY, not at a stale saved passage. Crossing forward
  // lands at the chapter start (a fresh mount already begins at offset 0
  // — the initial pagination commit persists that boundary position
  // through the debounced save, latest-wins over any older row).
  // Crossing backward lands at the previous chapter's END (the reader
  // turned back into the passage they were reading) via the ONE jump tail
  // (jumpToOffset) after the first pagination commit — the bounded rAF
  // retry template the deep-link and restore paths share. Both arrivals
  // focus the chapter heading (D14-03 warm-arrival parity — the announce
  // IS the chapter orientation) and suppress the restore effect entirely
  // (standDownRestoreFor). Deliberate navigation is not a resume: no
  // restoration marker mounts.
  useEffect(() => {
    if (!article) return;
    const intent = handoff.consumeArrival(article);
    if (!intent) return;
    articleH1Ref.current?.focus({ preventScroll: true });
    // Issue #239 — an authorized playback handoff resumes whole-book
    // playback at the arriving chapter's start. A playback arrival is
    // always direction "next" (a finish is a forward exit), and the
    // transport's own continuation token decides — invalidated in the gap,
    // the arrival lands silently (the ordinary crossing behavior below).
    // Starting before the first pagination commit is safe: the fresh
    // surface commits page 1 (offset 0, where speech starts), and the
    // follower's first spoken update retries until the commit lands.
    if (intent.playback) continueFromHandoffReadAloud();
    if (intent.direction === "next") return;
    // Backward crossing: land at the chapter's end. The mode is read
    // PER ATTEMPT (isPaginatedRef — the async-resolution mirror) so a
    // pagination fallback that flipped the session to scrolling during
    // the load still lands honestly at the document bottom.
    let cancelled = false;
    const isCurrent = () => !cancelled && handoff.isCurrentArrival(intent);
    const land = () => {
      if (!isCurrent()) return;
      jumpProgrammatically(article, endPinOffset(article), {
        mode: isPaginatedRef.current ? "paginated" : "scrolling",
        surface: surfaceRef.current,
        blocks: articleRef.current ? queryBlocks(articleRef.current) : [],
        endLanding: true,
      });
    };
    if (!isPaginatedRef.current) {
      const rafId = requestAnimationFrame(() => {
        if (!cancelled) land();
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    }
    const RETRY_CAP_MS = 5000; // the deep-link/restore template's cap
    const startedAt = performance.now();
    const attempt = () => {
      if (!isCurrent()) return;
      // A fallback may have changed mode during the wait. There is no
      // paginated surface to wait for now; land using scrolling semantics.
      if (!isPaginatedRef.current) {
        land();
        return;
      }
      const surface = surfaceRef.current;
      const pages = surface?.getPages() ?? null;
      if (!surface || !pages || pages.length === 0) {
        if (performance.now() - startedAt >= RETRY_CAP_MS) return; // bounded — degrade to page 1
        requestAnimationFrame(attempt);
        return;
      }
      land();
    };
    requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
    };
  }, [article, handoff, continueFromHandoffReadAloud, jumpProgrammatically]);

  // Issue #244 — the assignment boundary landing (ONE machinery, two
  // callers): landing at a canonical offset with focus on the opening
  // heading. Mode read PER ATTEMPT (the #238 arrival template): paginated
  // waits for the first pagination commit under the bounded rAF cap;
  // scrolling lands after one frame. `focusBlockIndex` names the chapter
  // heading's block (the destination's start block; null → the article h1)
  // so the landing's focus move ANNOUNCES the chapter (the warm-arrival
  // parity: the announce IS the orientation). No restoration marker claims
  // these landings (the callers return before the marker paths).
  // `isCurrent` is the caller's generation gate — a stale landing never
  // fires. `onLanded` fires exactly once, when the jump actually issues
  // (the intent is spent — StrictMode twin runs re-derive from their own
  // sources, never from a consumed flag). Returns the landing's cancel
  // closure (the callers register it with their own cleanup).
  const boundaryLanding = useCallback(
    (
      offset: number,
      focusBlockIndex: number | null,
      isCurrent: () => boolean,
      onLanded?: () => void,
    ) => {
      if (article === null || !isCurrent()) return undefined;
      let cancelled = false;
      const landingIsCurrent = () => !cancelled && isCurrent();
      // A focus attempt re-queries the CURRENT DOM: the paginated surface's
      // overflow-guard correction (or a capacity refinement) can rebuild the
      // committed page's fragment nodes AFTER an earlier attempt — the
      // freshly focused heading node is replaced and focus falls to body.
      // Bounded retries (up to 8 × 250ms ≈ 2s) re-take focus on the CURRENT
      // node until it sticks; each attempt announces through the same
      // heading (the screen-reader announcement is the last focus move, as
      // everywhere).
      const attemptFocus = (attempt: number): void => {
        if (!landingIsCurrent()) return;
        // The element read goes through the REF (set synchronously by the
        // callback ref), never the state mirror: the landing fires from the
        // article-ready commit, whose closure still holds the previous
        // (null) articleEl state.
        const root = articleRef.current;
        const candidates =
          focusBlockIndex !== null && focusBlockIndex >= 0 && root !== null
            ? Array.from(
                root.querySelectorAll<HTMLElement>(`[data-block-index="${focusBlockIndex}"]`),
              )
            : [];
        // The VISIBLE surface's block only — the hidden measurement clone
        // carries the same data-block-index but is not focusable (the
        // resolveTocDestination discipline).
        const heading =
          candidates.find((el) => el.closest(".article-body-measurement") === null) ?? null;
        if (heading === null) {
          // Not committed yet (a measurement/repagination pass may be mid-
          // flight after the assignment scope swap): keep waiting under the
          // cap; the article h1 is the final fallback only.
          if (attempt < 8) {
            window.setTimeout(() => attemptFocus(attempt + 1), 250);
          } else {
            articleH1Ref.current?.focus({ preventScroll: true });
          }
          return;
        }
        // The TOC-jump discipline (D14-03's mechanism): the block element
        // is not ordinarily focusable — gain ONLY a programmatic tabIndex
        // + the :focus-visible hook class, then take focus.
        heading.tabIndex = -1;
        heading.classList.add("toc-destination");
        heading.focus({ preventScroll: true });
        if (document.activeElement !== heading && attempt < 8) {
          window.setTimeout(() => attemptFocus(attempt + 1), 250);
        }
      };
      const focusHeading = () => attemptFocus(0);
      const land = (mode: "paginated" | "scrolling", surface: PaginatedSurfaceHandle | null) => {
        if (!landingIsCurrent()) return;
        onLanded?.();
        // The focus attempt starts IMMEDIATELY and retries under its cap —
        // a superseded jump (the windowed adapter's own scope re-anchor
        // after the assignment swap) resolves null and never calls
        // onSettled, but the destination page still commits. jumpToOffset's
        // settle guard re-enters the same idempotent attempts.
        focusHeading();
        jumpProgrammatically(article, offset, {
          mode,
          surface,
          blocks: surface === null && articleRef.current ? queryBlocks(articleRef.current) : [],
          onSettled: focusHeading,
        });
      };
      if (!isPaginatedRef.current) {
        const rafId = requestAnimationFrame(() => land("scrolling", null));
        return () => {
          cancelled = true;
          cancelAnimationFrame(rafId);
        };
      }
      const RETRY_CAP_MS = 5000; // the deep-link/restore template's cap
      const startedAt = performance.now();
      const attempt = () => {
        if (!landingIsCurrent()) return;
        // A fallback may have flipped the mode mid-wait: land with the
        // scrolling semantics the flipped session now owns.
        if (!isPaginatedRef.current) {
          land("scrolling", null);
          return;
        }
        const surface = surfaceRef.current;
        const pages = surface?.getPages() ?? null;
        if (!surface || !pages || pages.length === 0) {
          if (performance.now() - startedAt >= RETRY_CAP_MS) return; // bounded — degrade to page 1
          requestAnimationFrame(attempt);
          return;
        }
        land("paginated", surface);
      };
      const rafId = requestAnimationFrame(attempt);
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    },
    [article, jumpProgrammatically],
  );

  /** The OPENING landing: the assigned chapter's start, focus on its own
   * heading. Used when the shared saved position falls outside the
   * assignment (see the restore effect). */
  const startAssignmentOpeningLanding = useCallback(
    (isCurrent: () => boolean) => {
      if (assignment === null) return undefined;
      return boundaryLanding(
        assignment.startOffset,
        assignment.destination?.startBlock ?? null,
        isCurrent,
      );
    },
    [assignment, boundaryLanding],
  );

  // Issue #244 — CONTINUE THE UNDERLYING WORK: the explicit, separate
  // option at the assignment's end (never an automatic advancement). For a
  // destination assignment the action strips the assignment scope (the
  // plain route — navigateToChapter keeps the exit-depth chain consistent)
  // and records the landing offset; the effect below lands at it once the
  // route change arrives. For a whole-article assignment the work's next
  // chapter IS the continuation — the ordinary chapter crossing (the same
  // seam handleChapterLink uses) serves, with the departing position
  // flushed first.
  const pendingContinueOffsetRef = useRef<number | null>(null);
  // Does the assignment's end have an underlying-work continuation to
  // offer? Destination assignments: their end is strictly before the
  // work's end. Whole-article assignments (EPUB chapters): the work
  // continues when a NEXT EXISTING chapter exists (the assignment's
  // end IS the chapter article's end by construction).
  const assignmentWorkContinues =
    assignment !== null &&
    article !== null &&
    (assignment.kind === "whole"
      ? chapterContext?.nextId !== undefined
      : assignment.endOffset < endPinOffset(article));
  /** The "Continue reading …" label's work name: the work itself for
   * destination assignments; the book for whole-article assignments. */
  const assignmentWorkTitle =
    assignment === null
      ? null
      : assignment.kind === "whole"
        ? chapterContext !== null
          ? effectiveBookTitle(chapterContext.book)
          : null
        : article !== null
          ? effectiveTitle(shown ?? article)
          : null;
  const handleContinueWork = useCallback(() => {
    if (article === null) return;
    if (assignment !== null && assignment.kind === "destination") {
      pendingContinueOffsetRef.current = assignment.endOffset;
      // Issue #247 — continue-the-work LEAVES the collection entry: the
      // plain route (no /col/ suffix) — leaving the entry is the reader's
      // explicit choice, and the collection context deliberately drops.
      navigateToChapter(article.id, hasAppHistory);
      return;
    }
    // Whole-article assignment (an EPUB book chapter): continue into the
    // book's next chapter through the ordinary explicit crossing — also a
    // leave-the-entry crossing (no /col/ suffix).
    const targetId = chapterContext?.nextId;
    if (!targetId) return;
    handoff.cancelPending();
    flushChapterDeparture("next");
    navigateToChapter(targetId, hasAppHistory);
  }, [article, assignment, chapterContext, handoff, hasAppHistory, flushChapterDeparture]);

  // Issue #247 — the explicit Next-reading advance (the ONLY way the
  // collection moves forward — page turns and read-aloud stop at the entry's
  // true end; the #244/#239 stop machinery is untouched). Persists the new
  // active entry as navigation context (ADR 0011 — never a passage
  // position), then navigates to the next entry's resolved route (the
  // established whole-work/chapter resume rules) carrying the NEW /col/
  // context. A failed context write still navigates — the lost memory
  // degrades to Continue's first-unfinished fallback, never blocks reading.
  const beginCollectionNavigation = useNavigationIntent();
  const handleCollectionNext = useCallback(
    (context: NonNullable<ReturnType<typeof useCollectionReadingContext>>) => {
      const next = context.next;
      // The context exists only when the route carried both ids — a
      // non-null context implies a defined collectionId (deriveCollection-
      // ReadingContext filters everything else); the guard is honesty, not
      // a fallback.
      if (next === null || collectionId === undefined) return;
      const isCurrent = beginCollectionNavigation();
      const routeContext = { collectionId, entryId: next.entry.id };
      void setCollectionActiveEntry(routeContext.collectionId, next.entry.id)
        .catch(() => {})
        .finally(() => {
          // The next entry's resolved route (the established resume rules)
          // with the NEW context suffix — the parseHash grammar. A PLAIN
          // hash assignment (not navigateToChapter): an entry-to-entry jump
          // is a deliberate plan jump like a detail-row open, not a
          // whole-book chapter crossing — browser Back returns to the
          // finished entry, and the exit-depth chain is not implicated.
          if (isCurrent()) {
            handoff.cancelPending();
            window.location.hash = `${next.href}${collectionContextSuffix(routeContext)}`;
          }
        });
    },
    [collectionId, beginCollectionNavigation, handoff],
  );

  // Issue #244 — the ONE assignment-end card (AssignmentEndNav above):
  // the SCROLLING-mode copy rides the chapter's true end IN FLOW (the
  // boundary slot after the assignment's last body block) — exactly where
  // the reader crosses it, the same position language the book chapter nav
  // uses. The node is memoized (the ArticleBody comparator threads the
  // slot by identity — an unstable node would defeat the body memo on
  // every owner render). Whole-article assignments don't use the slot:
  // their chapter end IS the article end, where the ordinary chapter-nav
  // sits.
  const assignmentBoundarySlot = useMemo(() => {
    if (
      article === null ||
      assignment === null ||
      assignment.kind !== "destination" ||
      !assignmentWorkContinues
    ) {
      return undefined;
    }
    const afterBlockIndex = (assignment.destination?.endBlock ?? article.blocks.length) - 1;
    const node = (
      <>
        <AssignmentEndNav
          chapterTitle={assignment.title}
          workTitle={assignmentWorkTitle}
          onContinue={handleContinueWork}
        />
        {/* Issue #247 — the collection end card rides the SAME boundary slot
        (in flow, right after the assignment's last block): the orientation
        line + the explicit Next reading action beside the continue-the-work
        option (both explicit; neither acts on its own). */}
        {collectionContext !== null && (
          <CollectionEndNav
            context={collectionContext}
            placement="flow"
            onNext={handleCollectionNext}
          />
        )}
      </>
    );
    return { afterBlockIndex, node } as const;
  }, [
    article,
    assignment,
    assignmentWorkContinues,
    assignmentWorkTitle,
    handleContinueWork,
    collectionContext,
    handleCollectionNext,
  ]);

  // The continue landing: once the route change stripped the assignment
  // (assignment null again) while a continue offset is pending, land at the
  // recorded offset with focus on the heading that follows the finished
  // chapter (the next leaf's start — the same heading the whole-work reader
  // would have scrolled to). The pending offset stays in the ref until the
  // landing ISSUES (the onLanded seal) — a StrictMode twin run (or any
  // effect re-run before the landing commits) restarts the landing instead
  // of silently dropping it; the article-load effect clears the ref on a
  // real article swap (the reader navigated elsewhere).
  useEffect(() => {
    if (assignment !== null || article === null) return;
    const target = pendingContinueOffsetRef.current;
    if (target === null) return;
    const focusBlock = workStructure.structure
      ? (leafAtOrAfter(workStructure.structure, target)?.startBlock ?? null)
      : null;
    return boundaryLanding(
      target,
      focusBlock,
      () => true,
      () => {
        pendingContinueOffsetRef.current = null;
      },
    );
    // `article` identity drives the generation: an article swap cancels a
    // pending continue landing (the reader navigated elsewhere).
  }, [assignment, article, boundaryLanding, workStructure.structure]);

  // Restore saved location on article ready (STATE-01). Mirrors the
  // cancelled-flag async pattern: a slow loadLocation cannot overwrite an
  // article swap. The scrollIntoView is silent (no behavior: "smooth") —
  // under prefers-reduced-motion the global CSS gate sets scroll-behavior:
  // auto; otherwise the default is also instant (we never declare smooth).
  useEffect(() => {
    if (!article) return;
    // Issue #238 — a handoff arrival owns the landing (the boundary the
    // reader crossed to): the saved-location restore must never fight it
    // (the jumpPendingRef discipline — a deliberate crossing is not a
    // resume). The arrival effect above already focused the heading and
    // performed any boundary jump.
    if (handoff.standDownRestoreFor(article)) return;
    // Plan 10-03 (Pitfall 3): while a deep-link jump param is pending (not
    // yet consumed + stripped), the saved-location restore skips entirely —
    // the deep-link jump wins because the reader explicitly asked for the
    // highlight, and the two restores must never race. jumpPendingRef is
    // owned by the on-mount jump effect above (declared before this effect
    // so it claims the flag first in every shared commit). After the jump
    // consumes and strips, subsequent mounts / real navigation restore
    // normally.
    if (jumpPendingRef.current || pendingContinueOffsetRef.current !== null) return;
    // Issue #98 — a fresh article must not inherit the previous article's
    // corrupt-location note.
    setRestoreNote(null);
    setRestoreAnnouncement(null);
    let cancelled = false;
    // The assignment opening landing (issue #244) owns a rAF retry loop;
    // its cancel closure is registered here so the effect cleanup can stop
    // it (the landing is created inside the async .then — after this effect
    // function has returned — so the holder pattern bridges the two).
    let cancelOpeningLanding: (() => void) | null = null;
    loadLocation(article.id, textStamp(article).revision)
      .then((stored) => {
        // Spec #68 / #71 — a stored position is trusted directly only when
        // it was saved against the text as it reads now; one saved against
        // the uncorrected original is carried by quote (the one helper).
        // #144 — so is an uncorrected article's: a position imported from
        // another device's different ingest opens at the top, never at
        // offsets that name other words.
        const result =
          stored.ok &&
          stored.location &&
          originalArticle &&
          (corrections.length > 0 || !isSameText(stored.location, originalArticle))
            ? {
                ...stored,
                location: {
                  ...stored.location,
                  graphemeOffset: storedOffsetInShown(
                    stored.location,
                    originalArticle,
                    corrections,
                  ),
                },
              }
            : stored;
        if (cancelled) return;
        // Fall-through cases (reading continues from the top in all of
        // them; what differs is HOW HONEST the fall-through is — issue #98):
        //   - storage failure (result.ok === false, reason "unavailable" or
        //     "unupgradeable") — reading continues silently from the top.
        //     The StorageBanner does NOT cover this path (it surfaces
        //     SettingsContext's WRITE-side failures only); the pre-#98
        //     comment here claimed it did — corrected.
        //   - corrupt record (result.ok === false, reason "corrupt") — the
        //     persisted row failed its Zod parse (STATE-04: never coerced).
        //     SURFACED HONESTLY: one calm sentence in the article-top meta
        //     + the same sentence announced politely, then reading proceeds
        //     from the top. Silence would read as "no saved position" — a
        //     lie about the reader's own data.
        //   - no saved location (result.location === null) — first open or
        //     revision changed since save (D-06 key isolates)
        //   - findScrollTarget returns null — corpus has no blocks
        //
        // Plan 14-03 Task 3 (D14-01/D14-03/D14-10) — the h1-default focus
        // branch lives HERE, at the restore pipeline's terminal
        // fall-through (Pitfall 1: ONE decision point inside the existing
        // effects — never a third competing mount effect). Reached only
        // when no deep-link jump is pending (the jumpPendingRef early
        // return above already exited — a pending /h/ jump can NEVER reach
        // the h1 default, D14-05) AND there is nothing to restore: a warm
        // in-app swap into a fresh article announces its destination via
        // the article h1. Cold loads/reloads never move focus —
        // hasAppHistory is false by construction on those arrivals
        // (D14-03). A successful restore returns below and NEVER focuses
        // the h1: the restored position is the orientation (D14-10 —
        // never fight the restore scroll). No cleanup (focusing twice is
        // idempotent — Pitfall 9).
        const restoredStarter = starterRestoreFocusRef.current;
        starterRestoreFocusRef.current = false;
        if (restoredStarter) {
          // Explicit restoration announces the article from its heading,
          // even if an import supplied a saved position while it was hidden.
          articleH1Ref.current?.focus();
          return;
        }
        // Issue #244 — the assignment resume gate, BEFORE the no-location
        // fall-through: the shared saved position is honored ONLY when it
        // falls inside the assigned chapter; any other outcome — no saved
        // position, a position past the chapter, a corrupt row — opens at
        // the chapter's beginning. That landing is a boundary landing, not
        // a resume: no restoration marker (the marker claims a saved
        // passage; none was honored), and focus moves to the chapter's
        // opening heading so the assignment's scope is announced (the
        // warm-arrival parity — the announce IS the orientation).
        // Two ordinary-restore exceptions: a WHOLE-article assignment (an
        // EPUB chapter — the chapter IS the article, so every saved offset
        // falls inside; the ordinary restore's end-landing convention
        // holds unchanged), and a destination assignment that ends the
        // WORK whose saved position is the work's end-pin (the finished
        // work reopens at its end — the 260908-oht end-landing guarantee:
        // the first anchor save re-pins total instead of un-finishing).
        if (assignment !== null && assignment.kind === "destination") {
          const saved = result.ok ? result.location : null;
          const insideOrWorkEndPin =
            saved !== null &&
            (assignmentContainsOffset(assignment, saved.graphemeOffset) ||
              (saved.graphemeOffset >= endPinOffset(article) &&
                assignment.endOffset >= endPinOffset(article)));
          if (!insideOrWorkEndPin) {
            setRestorationMarker(null);
            cancelOpeningLanding = startAssignmentOpeningLanding(() => !cancelled) ?? null;
            return;
          }
          // Inside: fall through — the ordinary restore paths honor the
          // shared position (the same shared writes, no second position).
        }
        if (!result.ok || !result.location) {
          // Issue #98 — the corrupt-record honesty branch. The visible
          // .meta note lands in articleTopMeta; the announcement rides the
          // dedicated visually-hidden status region (both already mounted
          // — the ready branch painted before this effect ran).
          if (!result.ok && result.reason === "corrupt") {
            setRestoreNote(CORRUPT_LOCATION_COPY);
            setRestoreAnnouncement(CORRUPT_LOCATION_COPY);
          }
          if (hasAppHistory) articleH1Ref.current?.focus();
          return;
        }
        const loc = result.location;
        // Phase 18 Plan 18-03 (Pitfall 1 closure — D18-06/UI-SPEC
        // §Auto-Resolved #8): the PAGINATED reopen-restore branch. The mode
        // is read from isPaginatedRef at RESOLUTION time (never the stale
        // closure — see the ref's declaration comment). The readiness gate
        // reuses the deep-link effect's bounded rAF retry template VERBATIM
        // in shape: wait for the first pagination commit
        // (surfaceRef.getPages() non-empty) under RETRY_CAP_MS, then
        // resolve the saved offset to its page via
        // fragmentContainingOffset (anchor.ts — the D5-11 machinery in
        // reverse) and surfaceRef.turnToPage(pageIdx). Failure degrades to
        // the calm page-1 landing with NO marker claim (T-18-08 — honest
        // absence, never an unbounded loop).
        if (isPaginatedRef.current) {
          const RETRY_CAP_MS = 5000; // the deep-link template's cap
          const startedAt = performance.now();
          pendingRestoreOffsetRef.current = loc.graphemeOffset;
          const attemptPaginatedRestore = () => {
            if (cancelled) return;
            // The mode flipped mid-retry: stop — a marker here would claim a
            // restore that did not land this way. After a Reading mode switch
            // the swap's own landing has the passage (pendingRestoreOffsetRef
            // carried it over). Settings hydration landing on scrolling is no
            // switch, so the passage lands here (issue #310).
            if (!isPaginatedRef.current) {
              const offset = pendingRestoreOffsetRef.current;
              pendingRestoreOffsetRef.current = null;
              if (offset !== null && swapArrivalRef.current === null && articleRef.current) {
                jumpProgrammatically(article, offset, {
                  mode: "scrolling",
                  surface: null,
                  blocks: queryBlocks(articleRef.current),
                  endLanding: true,
                });
              }
              return;
            }
            const surface = surfaceRef.current;
            const pages = surface?.getPages() ?? null;
            if (!surface || (!surface.goToOffset && (!pages || pages.length === 0))) {
              if (performance.now() - startedAt >= RETRY_CAP_MS) {
                pendingRestoreOffsetRef.current = null;
                return; // bounded — never-committing surface degrades to page 1
              }
              requestAnimationFrame(attemptPaginatedRestore);
              return;
            }
            // Issue #5 — the ONE jump tail: offset → page via the module's
            // fragmentContainingOffset resolution, then turnToPage.
            jumpProgrammatically(article, loc.graphemeOffset, {
              mode: "paginated",
              surface,
              blocks: [],
              onSettled: () => {
                if (!cancelled) pendingRestoreOffsetRef.current = null;
                // A windowed restore may still be measuring. Claim a
                // restored passage only after it really committed.
                if (
                  cancelled ||
                  !isPaginatedRef.current ||
                  restorationMarkerArticleRef.current === article
                )
                  return;
                restorationMarkerArticleRef.current = article;
                setRestorationMarker({ offset: loc.graphemeOffset, mode: "paginated" });
              },
            });
          };
          requestAnimationFrame(attemptPaginatedRestore);
          return;
        }
        // Wait one animation frame so the article body is committed to the
        // DOM before we query block elements. The effect already runs after
        // React's commit, but the browser layout pass may not have positioned
        // the blocks yet — rAF defers to just before paint.
        const rafId = requestAnimationFrame(() => {
          if (cancelled) return;
          const articleEl = articleRef.current;
          if (!articleEl) return;
          // endLanding = the 260908-oht end-landing: a saved offset at (or
          // past) the article total lands at the absolute document bottom so
          // the first scroll-save re-pins total instead of un-finishing a
          // finished article. Genuine restore-landing either way — the
          // marker set below runs in BOTH branches.
          jumpProgrammatically(article, loc.graphemeOffset, {
            mode: "scrolling",
            surface: null,
            blocks: queryBlocks(articleEl),
            endLanding: true,
          });
          // Plan 18-03: the passive marker replaces the retired banner —
          // gated on genuine restore-landing (one-shot per article).
          if (restorationMarkerArticleRef.current !== article) {
            restorationMarkerArticleRef.current = article;
            setRestorationMarker({
              offset: loc.graphemeOffset,
              mode: "scrolling",
            });
          }
        });
        // rAF cleanup on unmount/re-render — if the article swaps before the
        // frame fires, we cancel it so we don't scroll a stale article.
        return () => cancelAnimationFrame(rafId);
      })
      .catch(() => {
        // loadLocation never throws (it classifies internally), but defend
        // against any unexpected path — silent fall-through to top-of-article.
        if (cancelled) return;
      });
    return () => {
      cancelled = true;
      cancelOpeningLanding?.();
    };
    // A scope-only arrival is a new assignment even when the article stays
    // mounted. Explicit continue owns its own landing (the pending-offset
    // guard above); ordinary scope changes rerun the shared resume gate.
    // hasAppHistory is read per arrival, never a restore trigger itself.
    // Spec #68 / #71 — keyed on the ORIGINAL: a correction made while the
    // article is open changes `article` but is not a new arrival (the store
    // already re-anchored the saved position; the view's exit lands it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalArticle, chapterScope]);

  // Plan 14-03 Task 3 (D14-06) — error parity: a failed open is a truthful
  // destination, so an in-app arrival at the error branch announces via its
  // own h1 (title parity lives in the title effect above). Keyed on status
  // only; hasAppHistory is read per-arrival (same per-mount-stable rationale
  // as the restore effect — documented above). No cleanup (focusing twice is
  // idempotent — Pitfall 9).
  useEffect(() => {
    if (status === "error" && hasAppHistory) {
      errorH1Ref.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Scroll-progress ratio for the hairline (READ-05). Registered once the
  // article is ready; re-registers on article swap. Computed on every scroll
  // from window.scrollY / (scrollHeight - viewportHeight). Clamped to [0, 1]
  // by ProgressHairline defensively.
  //
  // 260820 giant-article freeze: the read is rAF-COALESCED (one per animation
  // frame — the selectionchange pattern at this file's D5-10 effect). The
  // former unthrottled listener called setProgress per scroll EVENT; scroll
  // events fire faster than frames during a fling, and every call re-rendered
  // this component (the owner of the full ArticleBody tree), starving paint
  // on long articles — readers saw unpainted white space that "snapped in"
  // when the main thread caught up. Values are unchanged; only the schedule
  // tightens (the rAF callback reads live geometry at frame time, strictly
  // fresher than the old per-event read).
  useEffect(() => {
    if (!article) return;
    let rafId: number | null = null;
    const read = () => {
      rafId = null;
      const scrollMax = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(scrollMax > 0 ? window.scrollY / scrollMax : 0);
    };
    const onScroll = () => {
      if (rafId !== null) return; // coalesce — one read per frame
      rafId = requestAnimationFrame(read);
    };
    // Initialize on mount so the hairline reflects the initial scroll
    // position (e.g. after a restore) rather than flashing from 0.
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [article]);

  // Phase 4 Plan 04-05 (PAGE-09): auto-dismiss the fallback banner on the
  // reader's first scrolling gesture or pointer activity (UI-SPEC
  // §Interaction 23 — mirrors the retired resume banner's original pattern,
  // D18-06). Registered ONLY while the banner is shown. The banner reappears
  // if fallback re-triggers on a later repagination (it is NOT
  // one-per-session — the subscription re-shows it). Auto-dismiss hides the
  // banner only; the session-mode override stays so the reader remains in
  // scrolling until they explicitly Switch to pages / toggle (the banner is
  // non-blocking chrome, not the fallback itself).
  //
  // Reader INTENT, never a `scroll` event (issue #240 follow-up). The app
  // scrolls the window itself — the mode swap and the fallback flip restore
  // the reader's passage — and a `scroll` listener cannot tell that apart
  // from the reader. After "Switch to pages" the engine re-emits the genuine
  // oversize, the banner re-shows, and the app's own passage-restore scroll
  // then dismissed it with no reader input (WebKit
  // fallback-banner.spec.ts:170, ~8% in the browser guest). So the scrolling
  // signals are the reader's own scroll gestures: wheel, touch scrolling and
  // the scroll keys. A programmatic scroll (including Playwright's
  // scroll-into-view before a click — the Plan 04-10 race) fires none of
  // them, so the old 300 ms scroll-dismiss debounce is no longer needed.
  //
  // Pointer activity keeps the Plan 04-10 rule: a pointerdown INSIDE the
  // banner is the reader acting on its controls (their own onClick handlers
  // dismiss as appropriate); a pointerdown elsewhere dismisses immediately.
  // Keys pressed on the banner's controls or in an editable field are not
  // scrolling. The bannerEl.contains check reads only DOM structure
  // (EventTarget → Node.contains) — no reader data (T-04-10-02 accept).
  useEffect(() => {
    if (fallbackFailure === null) return;
    const SCROLL_KEYS = new Set(["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "]);
    const insideBanner = (target: EventTarget | null): boolean => {
      const bannerEl = document.querySelector(".pagination-fallback-banner");
      return target instanceof Node && bannerEl !== null && bannerEl.contains(target);
    };
    const dismiss = () => setFallbackFailure(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(event.key)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (insideBanner(target)) return;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select") !== null)
      ) {
        return;
      }
      dismiss();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (insideBanner(event.target)) return;
      dismiss();
    };
    window.addEventListener("wheel", dismiss, { passive: true });
    window.addEventListener("touchmove", dismiss, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      window.removeEventListener("wheel", dismiss);
      window.removeEventListener("touchmove", dismiss);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [fallbackFailure]);

  // ── Highlights and notes (CONTEXT.md; ADR 0025) ─────────────────────────
  // Docked: sits open in the margin band while there is room (a device
  // setting); the band leaving hides it without turning it into a sheet.
  // Sheet: App's drawerOpen, opened only when the reader asks.
  const dockedSetting = settings.highlightsAndNotesDocked ?? false;
  const annotationsAvailable = article !== null && correctionEntry === null;
  const dockBandNow = useDockBand(annotationsAvailable, dockedSetting);
  const dockedVisible = annotationsAvailable && dockedSetting && dockBandNow !== null;
  // The highlight the reader last moved to (a row, or highlight stepping).
  const [currentHighlightId, setCurrentHighlightId] = useState<string | null>(null);
  useEffect(() => {
    setCurrentHighlightId(null);
  }, [article?.id]);
  // Where focus returns when the docked panel closes by Escape / ✕.
  const dockOpenerRef = useRef<HTMLElement | null>(null);

  /** Mark a just-located passage for a moment, without moving focus. */
  const flashHighlight = useCallback((highlightId: string) => {
    const marks = Array.from(
      document.querySelectorAll<HTMLElement>("mark.highlight[data-highlight-id]"),
    ).filter((m) => m.dataset.highlightId === highlightId);
    for (const m of marks) m.setAttribute("data-located", "");
    window.setTimeout(() => {
      for (const m of marks) m.removeAttribute("data-located");
    }, 1600);
  }, []);

  /**
   * Bring a highlight's passage into view through jumpToOffset (Issue #5 —
   * the ONE mode-aware tail). `focusMark` lands keyboard focus on the
   * <mark> (D4-07 settle guard); otherwise the passage is marked briefly
   * and focus stays where it is (the docked list, ADR 0025).
   */
  const locateHighlight = useCallback(
    (highlightId: string, focusMark: boolean, onLanded?: () => void) => {
      handoff.cancelPending();
      excursionRef.current = null; // issue #57 — a jump ends the excursion
      if (!article || !articleRef.current) return;
      const api = highlightApiRef.current;
      if (!api) return;
      const resolved = api.highlights.find((h) => h.record.id === highlightId);
      if (!resolved || !resolved.resolvedPosition) return;
      setCurrentHighlightId(highlightId);
      jumpProgrammatically(article, resolved.resolvedPosition.start, {
        mode: isPaginated ? "paginated" : "scrolling",
        surface: surfaceRef.current,
        blocks: queryBlocks(articleRef.current),
        scrollAlignment: "center",
        onSettled: () => {
          if (focusMark) document.getElementById(`hl-${highlightId}`)?.focus();
          else flashHighlight(highlightId);
          onLanded?.();
        },
      });
    },
    [article, isPaginated, handoff, jumpProgrammatically, flashHighlight],
  );

  // ── Bookmarks (CONTEXT.md) ──
  const arriveAtBookmark = (bookmarkId: string, focusBlock: boolean) => {
    window.clearTimeout(locatedTimerRef.current);
    setLocatedBookmarkId(bookmarkId);
    locatedTimerRef.current = window.setTimeout(() => setLocatedBookmarkId(null), 1600);
    const stop = bookmarksRef.current.bookmarks.find((b) => b.record.id === bookmarkId)?.stop;
    if (!focusBlock || !stop || !article || !articleRef.current) return;
    const block = renderedStops(articleRef.current, stopModel(article)).find(
      (r) => r.stop.key === stop.key,
    )?.el;
    if (!block) return;
    if (!block.hasAttribute("tabindex")) block.tabIndex = -1;
    block.focus({ preventScroll: true });
  };
  arriveAtBookmarkRef.current = arriveAtBookmark;

  /** Take the reader to a bookmark: from the sheet focus lands on its block;
   *  docked, the list keeps it (as for a highlight). */
  const goToBookmark = (bookmarkId: string) => {
    const stop = bookmarksApi.bookmarks.find((b) => b.record.id === bookmarkId)?.stop;
    if (!stop || !article) return;
    const fromSheet = drawerOpen;
    if (fromSheet) onCloseDrawer();
    if (printedEntry !== null) {
      printedViewRef.current?.goToOffset(stop.start);
      return;
    }
    if (!articleRef.current) return;
    handoff.cancelPending();
    excursionRef.current = null; // issue #57 — a jump ends the excursion
    jumpProgrammatically(article, stop.start, {
      mode: isPaginated ? "paginated" : "scrolling",
      surface: surfaceRef.current,
      blocks: queryBlocks(articleRef.current),
      scrollAlignment: "center",
      onSettled: () => arriveAtBookmarkRef.current(bookmarkId, fromSheet),
    });
  };

  /** Bookmark the reader's place, or open the bookmark already there. */
  const bookmarkHere = async () => {
    if (!article || addingBookmarkRef.current) return;
    const stop =
      printedEntry !== null
        ? stopAtOffset(stopModel(article), printedViewRef.current?.captureOffset() ?? 0)
        : blockStepping.stopInView();
    if (!stop) {
      setAnnotationAnnouncement("There is no text here to bookmark.");
      return;
    }
    const existing = bookmarksApi.bookmarks.find((b) => b.stop?.key === stop.key);
    if (existing) {
      setEditingBookmarkId(existing.record.id);
      return;
    }
    addingBookmarkRef.current = true;
    const added = await bookmarksApi.add(stop);
    addingBookmarkRef.current = false;
    setAnnotationAnnouncement(
      added ? "Bookmark added. Press S again to add a note." : "Couldn't add the bookmark.",
    );
  };
  const removeBookmark = async (bookmarkId: string): Promise<boolean> => {
    const removed = await bookmarksApi.remove(bookmarkId);
    setAnnotationAnnouncement(removed ? "Bookmark removed." : "Couldn't remove the bookmark.");
    return removed;
  };
  const bookmarkHereRef = useRef(bookmarkHere);
  useLayoutEffect(() => {
    bookmarkHereRef.current = bookmarkHere;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "s" || shortcutIsTaken(event)) return;
      if (correctionActiveRef.current || highlightApiRef.current?.adjusting) return;
      event.preventDefault();
      void bookmarkHereRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const editingBookmark = bookmarksApi.bookmarks.find((b) => b.record.id === editingBookmarkId);

  /** Issue #258 — Highlight adjusting: bring an end's offset into view (in
   *  pages, the page holding it) through the ONE mode-aware jump tail, and
   *  turn the page while a handle is held against its edge. */
  const revealAdjustOffset = useCallback(
    (offset: number) => {
      if (!article || !articleRef.current) return;
      jumpProgrammatically(article, offset, {
        mode: isPaginated ? "paginated" : "scrolling",
        surface: surfaceRef.current,
        blocks: queryBlocks(articleRef.current),
        scrollAlignment: "center",
      });
    },
    [article, isPaginated, jumpProgrammatically],
  );
  const turnPageWhileAdjusting = useCallback((direction: "next" | "previous") => {
    const surface = surfaceRef.current;
    if (!surface) return;
    if (surface.turnAsync) void surface.turnAsync(direction);
    else surface.turn(direction);
  }, []);

  /**
   * Phase 5 Plan 05-03 (D5-11 navigate-back): an entry → its passage. The
   * sheet closes and focus lands on the highlight; docked, the list stays
   * and keeps focus (study entry after entry). Unplaced entries never call
   * this (their row is disabled — ANNO-07).
   */
  const handleNavigateBack = useCallback(
    (highlightId: string) => {
      const fromSheet = drawerOpen;
      if (fromSheet) onCloseDrawer();
      locateHighlight(highlightId, fromSheet);
    },
    [drawerOpen, onCloseDrawer, locateHighlight],
  );

  /** Open the annotation panel on a highlight. Docked, the passage is
   *  brought into view first and the panel opens beside it, clear of the
   *  list. */
  const handleOpenAnnotation = useCallback(
    (highlightId: string) => {
      const api = highlightApiRef.current;
      if (!api) return;
      if (dockedVisible && visibleHighlightRect(highlightId) === null) {
        locateHighlight(highlightId, false, () => api.setOpenPopoverFor(highlightId));
        return;
      }
      if (dockedVisible) setCurrentHighlightId(highlightId);
      api.setOpenPopoverFor(highlightId);
    },
    [dockedVisible, locateHighlight],
  );

  /** Highlight stepping (CONTEXT.md): ] next, [ previous, in reading order;
   *  filters never narrow it. From the reading, focus lands on the mark;
   *  from the docked list, the list's entry takes focus instead. */
  const stepToHighlight = useCallback(
    (direction: "next" | "previous", fromPanel: boolean) => {
      const api = highlightApiRef.current;
      if (!api) return;
      const focusedId =
        document.activeElement instanceof HTMLElement &&
        document.activeElement.matches("mark.highlight[data-highlight-id]")
          ? (document.activeElement.dataset.highlightId ?? null)
          : null;
      // The last current highlight anchors the step only while it is still
      // on the reader's page — reading on from it starts fresh.
      const anchoredId =
        focusedId ??
        (currentHighlightId !== null && visibleHighlightRect(currentHighlightId) !== null
          ? currentHighlightId
          : null);
      const nextId = stepHighlight(
        api.highlights.map((h) => ({
          id: h.record.id,
          start:
            h.status === "ambiguous" || h.status === "orphan"
              ? null
              : (h.resolvedPosition?.start ?? null),
        })),
        direction,
        { currentId: anchoredId, readingOffset: currentAnchorOffsetRef.current },
      );
      if (nextId === null) {
        setAnnotationAnnouncement(
          direction === "next" ? "No more highlights after this." : "No highlights before this.",
        );
        return;
      }
      locateHighlight(nextId, !fromPanel, () => {
        // Issue #261 — the highlight stepping landed on is the current
        // highlight: N opens its note. Marked on landing, after any page
        // turn the step made.
        setCurrentHighlight(nextId);
        if (!fromPanel) return;
        const entry = Array.from(
          document.querySelectorAll<HTMLElement>(".hn-panel .hn-entry"),
        ).find((el) => el.dataset.highlightId === nextId);
        entry?.querySelector<HTMLElement>(".hn-jump")?.focus();
      });
    },
    [currentHighlightId, locateHighlight, setCurrentHighlight],
  );
  const stepRef = useRef(stepToHighlight);
  stepRef.current = stepToHighlight;

  /** The reader bar's Highlights and notes button (and the A key). */
  const toggleAnnotations = useCallback(() => {
    if (dockBandNow !== null && !drawerOpen) {
      if (!dockedSetting) dockOpenerRef.current = document.activeElement as HTMLElement | null;
      update({ highlightsAndNotesDocked: !dockedSetting });
      return;
    }
    onToggleDrawer();
  }, [dockBandNow, drawerOpen, dockedSetting, update, onToggleDrawer]);

  /** C and Shift+C on an entry in Highlights and notes: the passage as plain
   * text, or as a Markdown quotation with its source and note. The same
   * words the annotation panel's Copy gives; another chapter's highlight
   * copies from that chapter's stored text. */
  const copyHighlight = async (
    h: ResolvedHighlight,
    format: "plain" | "markdown",
  ): Promise<boolean> => {
    const source =
      h.record.articleId === article?.id
        ? (shown ?? article)
        : (snapshot.chaptersByBook
            .get(article?.ingestionMeta?.bookId ?? "")
            ?.find((c) => c.id === h.record.articleId) ?? null);
    try {
      await navigator.clipboard.writeText(
        format === "markdown"
          ? quoteMarkdown(source, h.record, h.note?.text)
          : passagePlainText(h.record, source ?? undefined, h.resolvedPosition),
      );
      setAnnotationAnnouncement(format === "markdown" ? "Copied as Markdown." : COPY_OK_COPY);
      return true;
    } catch {
      setAnnotationAnnouncement(COPY_FAILED_COPY);
      return false;
    }
  };

  const closeDockedPanel = useCallback(() => {
    const hadFocus = focusInDockedPanel();
    update({ highlightsAndNotesDocked: false });
    if (!hadFocus) return;
    requestAnimationFrame(() => {
      const mark = currentHighlightId !== null ? visibleMarkForId(currentHighlightId) : null;
      const opener = dockOpenerRef.current;
      const target =
        mark ??
        (opener?.isConnected ? opener : null) ??
        document.querySelector<HTMLElement>(".annotations-trigger");
      target?.focus();
    });
  }, [update, currentHighlightId]);

  // Clicking away closes the docked panel. "Away" is the empty page: the text
  // is what the panel is read beside, so clicking or selecting in it, or using
  // any control, leaves the panel open.
  const closeDockedPanelRef = useRef(closeDockedPanel);
  closeDockedPanelRef.current = closeDockedPanel;
  useEffect(() => {
    if (!dockedVisible) return;
    const onEmptyPage = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest(
        ".article-body, .hn-panel, dialog, [popover], [role], [tabindex], a, button, input, select, textarea, label, summary",
      ) === null;
    // A drag that began in the text can end out here (a selection).
    let pressedAway = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedAway = event.button === 0 && onEmptyPage(event.target);
    };
    const onClick = (event: MouseEvent) => {
      if (!pressedAway || event.defaultPrevented || !onEmptyPage(event.target)) return;
      if (document.querySelector(".adjust-bar") !== null) return;
      closeDockedPanelRef.current();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onClick);
    };
  }, [dockedVisible]);

  // Keys from the reading: ] / [ step between highlights; A opens and closes
  // Highlights and notes; F6 moves between it and the reading.
  const annotationKeysRef = useRef({
    toggleAnnotations,
    dockedVisible,
    dockAvailable: dockBandNow !== null,
    drawerOpen,
    currentHighlightId,
  });
  annotationKeysRef.current = {
    toggleAnnotations,
    dockedVisible,
    dockAvailable: dockBandNow !== null,
    drawerOpen,
    currentHighlightId,
  };
  useEffect(() => {
    if (!article || !articleEl) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const keys = annotationKeysRef.current;
      if (event.key === "F6" && keys.dockedVisible) {
        event.preventDefault();
        if (focusInDockedPanel()) {
          // Back to the reading: the current highlight while it is in view,
          // else the first block in view (focusable only programmatically).
          const id = keys.currentHighlightId;
          const mark =
            id !== null && visibleHighlightRect(id) !== null ? visibleMarkForId(id) : null;
          if (mark) {
            mark.focus();
          } else {
            const top = articleRef.current?.getBoundingClientRect().top ?? 0;
            const block = Array.from(
              articleRef.current?.querySelectorAll<HTMLElement>("[data-block-index]") ?? [],
            ).find((el) => {
              if (el.closest(".article-body-measurement")) return false;
              const r = el.getBoundingClientRect();
              return r.height > 0 && r.top >= Math.max(top, 0) && r.top < window.innerHeight;
            });
            if (block) {
              if (!block.hasAttribute("tabindex")) block.tabIndex = -1;
              block.focus({ preventScroll: true });
            }
          }
        } else {
          dockOpenerRef.current = document.activeElement as HTMLElement | null;
          focusDockedPanel();
        }
        return;
      }
      if (keyIsTaken(event) || correctionActiveRef.current) return;
      if (event.key === "]" || event.key === "[") {
        event.preventDefault();
        stepRef.current(event.key === "]" ? "next" : "previous", false);
        return;
      }
      if ((event.key === "a" || event.key === "A") && !event.repeat) {
        event.preventDefault();
        if (keys.dockedVisible) {
          closeDockedPanelRef.current();
          return;
        }
        dockOpenerRef.current = document.activeElement as HTMLElement | null;
        if (keys.dockAvailable) {
          keys.toggleAnnotations();
          // Focus follows once the panel has rendered.
          requestAnimationFrame(() => requestAnimationFrame(() => focusDockedPanel()));
        } else if (!keys.drawerOpen) {
          keys.toggleAnnotations();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article, articleEl]);

  // ── Phase 18 Plan 18-02: TOC entry activation (ORNT-01/03, D18-03) ──

  /**
   * Resolve a TOC destination to its VISIBLE rendered element via
   * [data-block-index] (Shared Pattern 7). NEVER by invented DOM ids
   * (T-18-02 — the schema carries none; a string id would be a clobbering
   * surface), and never the hidden measurement clone (Pitfall 7: in
   * paginated mode .article-body-measurement carries the same
   * [data-block-index] set — it is filtered out here so the focus lands on
   * the page fragment the reader actually sees).
   */
  const resolveTocDestination = useCallback((blockIndex: number): HTMLElement | null => {
    const root = articleRef.current;
    if (!root) return null;
    const candidates = root.querySelectorAll<HTMLElement>(`[data-block-index="${blockIndex}"]`);
    for (const el of candidates) {
      if (el.closest(".article-body-measurement")) continue;
      return el;
    }
    return null;
  }, []);

  /**
   * Phase 18 Plan 18-02 (D18-03 + the D5-11 tail via jumpToOffset — Issue
   * #5's ONE mode-aware tail): close the panel through the ONE seam, then
   * jump to the entry's canonical D-05 grapheme offset and focus the
   * destination heading through the module's D4-07 settle guard (resolve via
   * [data-block-index] on the visible surface, tabIndex -1, focus). The same
   * entry lands on the same structural destination in BOTH modes because the
   * currency is the canonical offset — never a page number, never DOM
   * identity (ORNT-03). Issue #181: the Top entry (blockIndex -1) is NOT a
   * special case — it runs the same window-aware jump to the start of the
   * OPEN article (offset 0; a chapter assignment's own start, so Top never
   * leaves the chapter), then focuses the article h1 (the D14-03
   * articleH1Ref precedent) — or, for a chapter inside a work, that
   * chapter's opening heading (the boundary-landing precedent). The old
   * turnToPage(0) only turned within the loaded reading window, so from a
   * far window it stayed mid-book. The hash router is NEVER touched —
   * activations were intercepted in the panel (preventDefault; Pitfall 4),
   * and this handler never assigns the hash (no re-parse, no remount).
   */
  const handleTocJump = useCallback(
    (entry: TocEntry) => {
      handoff.cancelPending();
      excursionRef.current = null; // issue #57 — a contents jump ends the excursion
      // Close FIRST, through the seam: hidePopover fires the toggle event →
      // state reset + focus restore to the trigger; the destination focus
      // below (rAF + 120ms) then wins the final focus position.
      const panel = tocPanelRef.current;
      if (panel?.matches(":popover-open")) panel.hidePopover();
      if (!article) return;

      const isTop = entry.blockIndex === -1;
      // Top of a chapter inside a work: that chapter's start and heading.
      const focusBlock = isTop ? (assignment?.destination?.startBlock ?? -1) : entry.blockIndex;
      jumpProgrammatically(article, isTop ? (assignment?.startOffset ?? 0) : entry.offset, {
        mode: isPaginated ? "paginated" : "scrolling",
        surface: surfaceRef.current,
        blocks: articleRef.current ? queryBlocks(articleRef.current) : [],
        startLanding: isTop,
        onSettled: () => {
          if (focusBlock === -1) {
            articleH1Ref.current?.focus();
            return;
          }
          const el = resolveTocDestination(focusBlock);
          if (!el) return;
          el.tabIndex = -1;
          el.classList.add("toc-destination"); // the :focus-visible ring hook
          markDestination(el);
          // The reader's place on this page is where they jumped, even with
          // an earlier section start above it (the section spy reads it in
          // pages; it leaves with the page). One landing at a time.
          for (const prior of document.querySelectorAll(`[${JUMP_DESTINATION_ATTRIBUTE}]`)) {
            if (prior !== el) prior.removeAttribute(JUMP_DESTINATION_ATTRIBUTE);
          }
          el.setAttribute(JUMP_DESTINATION_ATTRIBUTE, "");
          el.focus();
        },
      });
    },
    [article, isPaginated, assignment, resolveTocDestination, handoff, jumpProgrammatically],
  );

  // A book's Contents: choosing another chapter opens it at its START, never
  // at the reader's saved place in it (CONTEXT.md **Contents entry** —
  // Contents shows where things are; the Library's chapter rows resume). It
  // rides the chapter-handoff machinery for exactly that landing: the
  // departing chapter flushes its real position first (never the end-pin —
  // a jump is not a finish), the forward landing puts the arriving chapter
  // at its start with the h1 focused and the restore stood down, Back
  // returns, and the collection context rides as on the Next chapter link.
  const handleTocChapter = useCallback(
    (chapterId: string) => {
      const panel = tocPanelRef.current;
      if (panel?.matches(":popover-open")) panel.hidePopover();
      if (article === null || chapterId === article.id) return;
      handoff.beginBoundaryTurn({
        targetId: chapterId,
        direction: "next",
        hasAppHistory,
        collectionContext: collectionRouteContext,
        flushDeparting: () => flushChapterDeparture("jump"),
      });
    },
    [article, handoff, hasAppHistory, collectionRouteContext, flushChapterDeparture],
  );
  // The open article is a chapter: of a book, or by a chapter assignment.
  const tocIsChapter = assignment !== null || article?.ingestionMeta?.bookId !== undefined;
  const tocBook = useMemo(
    () =>
      chapterContext !== null && article !== null
        ? {
            openId: article.id,
            chapters: chapterContext.chapters,
            onChooseChapter: handleTocChapter,
          }
        : undefined,
    [chapterContext, article, handleTocChapter],
  );

  // Highlights and notes across a book's chapters: browsing there never moves
  // the reading; choosing an entry leaves this chapter as a Contents jump
  // does (its real position saved first) and lands on the passage.
  const annotationsBook = useMemo(
    () =>
      chapterContext !== null && article !== null
        ? {
            openId: article.id,
            chapters: chapterContext.chapters,
            onOpenChapter: handleTocChapter,
            onOpenHighlight: (chapterId: string, highlightId: string) => {
              if (drawerOpen) onCloseDrawer();
              handoff.cancelPending();
              flushChapterDeparture("jump");
              navigateToHighlight(chapterId, highlightId, hasAppHistory);
            },
            onOpenBookmark: (chapterId: string, bookmarkId: string) => {
              if (drawerOpen) onCloseDrawer();
              handoff.cancelPending();
              flushChapterDeparture("jump");
              navigateToBookmark(chapterId, bookmarkId, hasAppHistory);
            },
          }
        : undefined,
    [
      chapterContext,
      article,
      handleTocChapter,
      drawerOpen,
      onCloseDrawer,
      handoff,
      flushChapterDeparture,
      hasAppHistory,
    ],
  );

  // A pending book session must remain cancellable even while the target
  // article is loading. Both route branches render the same transport copy.
  const readAloudBar = settings.showReadAloud && speechSynthesisAvailable() && (
    <ReadAloudBar
      state={readAloudState}
      continuationPending={readAloudContinuationPending}
      failure={readAloudFailure}
      followLevel={readAloudFollowLevel}
      announcement={readAloudAnnouncement}
      notice={follow.notice}
      rate={settings.rate}
      voice={settings.voice}
      onRateChange={(next) => update({ rate: next })}
      onVoiceChange={(voiceURI) => update({ voice: voiceURI === "" ? undefined : voiceURI })}
      onPrimary={() =>
        readAloudContinuationPending || readAloudState === "playing"
          ? handlePauseOrResumeReadAloud()
          : handlePlayReadAloud()
      }
      onStop={handleStopReadAloud}
      onSessionEndFocus={() => focusBandControl(".readaloud-trigger")}
      progress={readAloudProgressOffset}
      totalGraphemes={articleTotal}
      onSeek={handleReadAloudSeek}
      onJumpToSpoken={() => {
        handoff.cancelPending();
        follow.jumpToSpoken();
      }}
      onSkipSentenceBack={skipSentenceBackReadAloud}
      onSkipSentenceForward={skipSentenceForwardReadAloud}
      onSkipParagraphForward={skipParagraphForwardReadAloud}
      onSkipPassageBack={skipPassageBackReadAloud}
      onSkipPassageForward={skipPassageForwardReadAloud}
    />
  );

  if (status !== "ready" || !article) {
    return (
      <>
        <main key="opening" id="main">
          {/* The article route's load region — the ONE StatusRegion primitive
            (issue #98); the copy stays byte-stable ("Opening article…" /
            the couldn't-open error pair, pinned by component + e2e specs).
            Issue #96 deliberately leaves the ARTICLE route's copy
            unchanged — the library view's rename does not extend here. */}
          {/* Issue #205 — while loading, the region is the open's one polite
            announcement (visually hidden; the card below is the visible,
            delayed, minimum-duration loading state). */}
          <StatusRegion className={status === "loading" ? "visually-hidden" : undefined}>
            {status === "loading" ? (
              loadingCard?.where === "route" ? (
                loadingCard.label.announcement
              ) : null
            ) : (
              <>
                {/* Plan 14-03 Task 3 (D14-06): gains ONLY tabIndex={-1} + the
                  focus ref — text and level byte-stable (period kept). */}
                <h1 ref={errorH1Ref} tabIndex={-1}>
                  {starterRemoved
                    ? "Getting Started is unavailable."
                    : "Couldn't open this article."}
                </h1>
                <p>
                  {starterRemoved
                    ? "You removed Getting Started from your library. Restore it to read it again."
                    : "The article could not be loaded. Select it again from the list, or try a different article."}
                </p>
              </>
            )}
          </StatusRegion>
          {readAloudContinuationPending && readAloudBar}
          {starterRemoved && (
            <RestoreStarterButton
              onRestored={() => {
                starterRestoreFocusRef.current = true;
              }}
            />
          )}
        </main>
        {loadingCardView}
      </>
    );
  }

  // D7-08 + threat T-7-06: sourceUrl is optional (paste-HTML articles omit it).
  // The "Originally published at {domain}" affordance hides when sourceUrl is
  // absent — there is no canonical source URL for a pasted article. v1.0
  // fixtures always supply sourceUrl so they render identically; paste-HTML
  // articles (07-06+) trigger the conditional. originalHtmlHash still provides
  // traceability for paste-sourced articles. The derivation reads the
  // effective value (Plan 17 META — readerSourceUrl override ?? canonical),
  // the same one-derivation-point discipline as the title/author byline.
  const sourceUrl = effectiveSourceUrl(shown ?? article);
  const domain = sourceUrl !== undefined ? new URL(sourceUrl).hostname : undefined;

  /**
   * Plan 09-05 (D9-06, PORT-03) — export this article's highlights (+ their
   * notes) as one .md via the fixed D9-06 template. Highlights/notes load
   * fresh at click time (loadAllHighlights/loadAllNotes filtered by
   * articleId — the whole-library loaders from 09-02; notes join through
   * their OWNING highlight's highlightId inside collectHighlightEntries, so
   * the note filter only needs the article's highlight ids). The tri-state
   * status is computed by collectHighlightEntries through the SHIPPED
   * resolveQuoteSelector — no forked resolution logic. The download filename
   * derives from sanitizeFilename(title, article.id) (T-9-06 — the title is
   * arbitrary web text). Results announce calmly; a throw announces
   * "Export didn't complete." and never interrupts reading.
   */
  const handleExportHighlights = async () => {
    setExportingHighlights(true);
    try {
      const [allHighlights, allNotes] = await Promise.all([loadAllHighlights(), loadAllNotes()]);
      const articleHighlights = allHighlights.filter((h) => h.articleId === article.id);
      const highlightIds = new Set(articleHighlights.map((h) => h.id));
      const articleNotes = allNotes.filter((n) => highlightIds.has(n.highlightId));
      const entries = collectHighlightEntries([article], articleHighlights, articleNotes);
      const md = renderArticleHighlights(article, entries);
      // Plan 17-03 (OQ5 pinned effective): the download filename carries the
      // effective title — the exported file is named what the reader calls
      // the article (id unchanged; sanitizeFilename still guards the text).
      const filename = `highlights-${sanitizeFilename(effectiveTitle(shown ?? article), article.id)}.md`;
      downloadBlob([md], filename, "text/markdown");
      const noun = articleHighlights.length === 1 ? "highlight" : "highlights";
      setExportAnnouncement(`Exported ${articleHighlights.length} ${noun} for this article.`);
    } catch {
      setExportAnnouncement("Export didn't complete.");
    } finally {
      setExportingHighlights(false);
    }
  };

  // Paginated mode mounts PaginatedSurface only when trustedView + articleEl
  // are both ready (paginatedActive — declared above the loading/error
  // early return so the pageState-reset effect can key on it). The
  // .paginated-surface frame class, however, is applied to the shared
  // <article> whenever the EFFECTIVE mode is paginated (see the className
  // below) so the pinned frame is present from the first paint — a fallback
  // flip (session override → scrolling) reverts the class in the same render
  // that mounts the scrolling body, so the overflow locks never clip a
  // fallback rendering.
  // Plan 13-09 (G4 — 13-UAT stable first paint): the pending window — the
  // effective mode is paginated but measurement has not settled. Render the
  // stable paginated frame with a calm placeholder, NEVER the scrolling
  // surface (the old code mounted the scrolling ArticleBody + its hairline
  // here, then swapped once trustedView committed — a visible jump on every
  // paginated first load).
  const paginatedPending = isPaginated && !paginatedActive;

  // Plan 13-10 (G5 — the recorded user-direction change): the article-top
  // metadata spot is a COMPACT, quiet PROVENANCE block — byline·date, the
  // epub book-context line, and the "Originally published at {domain}"
  // source link. NO tag controls (the tag affordance is the top-bar
  // popover), NO Export button (the per-article export lives in the
  // annotations drawer — a highlight-scoped action in the highlight-scoped
  // surface). Placement contract (13-04 Option A, unchanged): render-once
  // page-1 mount + the surface-measured first-page reserve (Issue #10 — the
  // surface sizes the reserve from this spot's own margin-box); the anatomy
  // is now provenance-only, so the reserve is simply much smaller — a
  // generous page-1 content budget at 360×640.
  //   - scrolling mode: ordinary flow content above the article body —
  //     scrolls away naturally.
  //   - paginated mode: mounted INSIDE .page-viewport as flow content above
  //     the fragment ONLY on the article's first page — OUTSIDE the grid
  //     header row (the page-viewport row height never oscillates between
  //     turns) and OUTSIDE the pagination block stream (the engine's
  //     firstPageReservedPx budget — fed with the once-measured spot height
  //     — is its sanctioned seat per the Option A human decision,
  //     2026-08-18).
  // One derivation, computed once: the local consts let TypeScript narrow
  // the guard + render + separator conditions through the SAME value (a
  // bare function call in each JSX expression would widen back to
  // string | undefined).
  const effectiveByline = effectiveAuthor(shown ?? article);
  const effectiveDate = effectivePublishedAt(shown ?? article);
  // ADR-0003 notes — the same narrow-guard discipline as the byline consts
  // above: one derivation per signal, local consts so the guard, the rendered
  // text, and the map source narrow through the SAME value (bare calls per
  // JSX expression would widen back to string | undefined / re-derive).
  const note = extractionNote(article);
  const warnings = partialContentWarnings(article);
  const degradedNote = annotationsNote(article);
  const orderNote = readingOrderNote(article);
  // The "See the original." escape hatch — one JSX derivation shared by the
  // low-confidence note and the partial-content heading (identical link,
  // byte-identical copy, by construction).
  const seeOriginal = sourceUrl && (
    <>
      <a href={sourceUrl} rel="noopener noreferrer" target="_blank">
        See the original
        <span className="visually-hidden"> (opens in a new tab)</span>
      </a>
      .
    </>
  );
  const articleTopMeta = (
    <div className="article-top-meta">
      {/* Paginated page 1 is a title page: the spot (mounted only on page 1)
          leads with the work's title in the reading voice, while the header
          h1 steps back to the running head (CSS). aria-hidden — the header
          h1 stays the one heading and the screen-reader landing; this is
          its visual double on the page that needs it. Scrolling mode's
          header h1 is already the full title, so nothing renders there. */}
      {isPaginated && (
        <p className="article-title-page" aria-hidden="true">
          {effectiveTitle(shown ?? article)}
        </p>
      )}
      {/* Plan 17-03 (META-02/D17-09): the byline reads the effective author
          and effective date (override ?? canonical) at every expression so
          the guard, the rendered text, and the " · " separator condition
          stay one truth. */}
      {(effectiveByline || effectiveDate) && (
        <p className="meta">
          {effectiveByline}
          {effectiveByline && effectiveDate && " · "}
          {effectiveDate && formatDate(effectiveDate)}
        </p>
      )}
      {/* Issue #41 (flow N6) — the low-confidence disclosure. Undefined is
          the empty state (silence, never a placeholder); ASR transcripts
          carry the caption-specific wording via the ONE copy derivation.
          ADR-0003: the sentence gains the "See the original." escape hatch
          when the article has a sourceUrl. The local-const discipline above
          applies (one derivation, narrowed through `note` / `seeOriginal`). */}
      {note && (
        <p className="meta extraction-note">
          {note}
          {sourceUrl && " "}
          {seeOriginal}
        </p>
      )}
      {/* ADR-0003 — the partial-content disclosure: the article-level "parts
          fell" sentence with the original-article escape hatch, plus each
          extractionWarning line (image refusals, unsupported parts, transcript
          warnings) as a quiet list. Silence when nothing fell. */}
      {warnings.length > 0 && (
        <div className="meta partial-content-note">
          <p className="partial-content-heading">
            {PARTIAL_CONTENT_NOTE} {seeOriginal}
          </p>
          <ul>
            {/* Composite key: warnings are free-form strings (three producers)
                and could in principle repeat — the index suffix keeps keys
                unique without pretending the text is an id. */}
            {warnings.map((warning, index) => (
              <li key={`${warning}-${index}`}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {/* ADR-0003 — the degraded-anchoring disclosure: the round-trip probe
          found ambiguous samples, so highlight anchoring may be unreliable.
          The text itself is fully readable — one calm sentence, no jargon. */}
      {degradedNote && <p className="meta annotations-note">{degradedNote}</p>}
      {/* Issue #120 / ADR 0016 — the uncertain-reading-order disclosure: a
          PDF's reading order is rebuilt from each page's layout, and the
          pages the rebuild was unsure of are named, with the original as
          the escape hatch when there is one. Confident pages: silence. */}
      {orderNote && (
        <p className="meta reading-order-note">
          {orderNote}
          {sourceUrl && " "}
          {seeOriginal}
        </p>
      )}
      {/* The reader-menu consolidation: the Correction view's header button
          is opt-in, so a FLAGGED article — the one moment corrections
          plainly matter (low confidence, parts that fell, uncertain reading
          order) — carries its own quiet way in. The same position-carrying
          path as the button and the C shortcut. Unflagged articles: silence. */}
      {correctionModel && (note || warnings.length > 0 || orderNote) && (
        <p className="meta correction-entry">
          <button
            type="button"
            className="correction-entry-action"
            onClick={handleToggleCorrectionView}
          >
            Correct the layout
          </button>
        </p>
      )}
      {/* Plan 12-06 (D12-08): epub-chapter context line — calm book
          provenance below the article provenance, epub-chapter only
          (chapterContext is non-null ONLY when the source is epub-chapter
          AND the Book record resolved through the tolerant lookup).
          Rendered as a paragraph, never a heading — the h1 chapter title
          owns the heading structure. A chapter outside the book's declared
          TOC (partial import) shows the title alone; chapterOrdinal returns
          0 there and the callers-skip-0 contract (bookProgress.ts) keeps
          the label honest. The separator is the U+00B7 middle dot with
          surrounding spaces — byte-identical to the .meta separator above.
          No book-progress indicator here (progress lives on the library
          row). */}
      {chapterContext && (
        <p className="meta book-context">
          {effectiveBookTitle(chapterContext.book)}
          {chapterOrdinal(chapterContext.book, article.id) > 0 &&
            ` · Chapter ${chapterOrdinal(chapterContext.book, article.id)} of ${chapterContext.book.chapterArticleIds.length}`}
        </p>
      )}
      {/* Issue #98 — the corrupt-location honesty note (ERROR kind): the
          visible, calm consequence line for sighted readers; the same
          sentence announces politely through the dedicated hidden region
          below. Sits with the provenance meta — quiet chrome, one
          sentence, no jargon. */}
      {restoreNote !== null && <p className="meta restore-note">{restoreNote}</p>}
      {structureSaveNote !== null && <p className="meta structure-note">{structureSaveNote}</p>}
      {/* Issue #246 — the shared-completion write-failure line (the same
          honest, non-blocking register as the structure note above). */}
      {completionSaveNote !== null && <p className="meta structure-note">{completionSaveNote}</p>}
      {sourceUrl !== undefined && domain !== undefined && (
        <a href={sourceUrl} rel="noopener noreferrer" target="_blank">
          Originally published at {domain}
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      )}
    </div>
  );

  return (
    <>
      {/* READ-05: hairline is fixed under the header via CSS. Decorative —
          progress is conveyed to AT via the SectionAnnouncer live region.
          In paginated mode PaginatedSurface renders its own ProgressHairline
          with the N/M ratio (D4-08), so we skip the scrolling-mode hairline
          here to avoid a duplicate. Plan 13-09 (G4): the gate is the
          EFFECTIVE mode, not the settled state — the scrolling hairline must
          never paint during the paginated pending window either (it would
          appear, then vanish at the swap — the exact first-load jump this
          plan closes). */}
      {/* Issue #195 — the way out of Full-page reading, first in the
          reader's tab order. Fixed over the page: it never reflows text. */}
      {fullPageActive && <FullPageExit onExit={leaveFullPageFromExit} />}
      <KeyboardShortcutsDialog
        open={shortcutsOpen}
        onClose={closeShortcuts}
        context={shortcutContext}
      />
      {/* Issue #212 — the reader bar (CONTEXT.md "Reader bar"): the way
          back, the title with Reading details beside it, and the reading
          tools. Sticky under the app header in both reading modes and in
          the Correction view (its toggle is the view's way out); its 48px
          is part of every reader budget (--top-chrome-h). */}
      <ReaderBar
        title={effectiveTitle(shown ?? article)}
        hasAppHistory={hasAppHistory}
        detailsOpen={detailsOpen}
        onToggleDetails={onToggleDetails}
        tocOpen={tocOpen}
        onToggleToc={onToggleToc}
        drawerOpen={drawerOpen || dockedVisible}
        annotationsDock={dockBandNow !== null}
        onToggleAnnotations={toggleAnnotations}
        annotationCount={annotationCount}
        onToggleMode={handleToggleMode}
        correctionViewActive={correctionEntry !== null}
        onToggleCorrectionView={handleToggleCorrectionView}
        printedPages={
          printedOwner !== null || printedEntry !== null
            ? { active: printedEntry !== null, onToggle: handleTogglePrintedPages }
            : undefined
        }
        readAloudEntry={readAloudEntry}
        onToggleReadAloud={readAloudSessionActive ? handleStopReadAloud : handlePlayReadAloud}
        onToggleFullPage={fullPage.toggle}
        settingsOpen={settingsOpen}
        onOpenSettings={onOpenSettings}
        addToListOpen={addToListOpen}
        onAddToList={() => setAddToListOpen(true)}
      />
      <AddToListDialog
        open={addToListOpen}
        reading={addToListOpen ? addToListReading : null}
        onClose={() => setAddToListOpen(false)}
      />
      {!isPaginated && correctionEntry === null && printedEntry === null && (
        <ProgressHairline progress={progress} placement="viewport" />
      )}
      {/* A11Y-08: polite live region announcing section changes during scroll.
          articleEl is null during loading; the callback ref sets it once the
          <article> mounts, triggering a re-render so this component receives
          the actual DOM node. */}
      <SectionAnnouncer articleEl={articleEl} />
      {/* Plan 13-09 (G4 — stable first paint): paginated-main locks from the
          FIRST paint whenever the effective mode is paginated (pending
          window included). The html/body :has overflow locks + the viewport
          inset therefore engage before measurement settles, so the frame
          never changes shape when pagination commits. */}
      <main
        id="main"
        className={
          printedEntry !== null
            ? "printed-main"
            : correctionEntry !== null
              ? "correction-main"
              : isPaginated
                ? "paginated-main"
                : undefined
        }
      >
        {/*
          A11Y-08 (UI-SPEC §Copywriting "keyboard-help affordance"): a single
          concise visually-hidden paragraph at the top of <main>, preceding the
          article header in DOM order so it is announced once to AT on article
          open. Never visible — progressive enhancement for keyboard-first
          readers. Mirrors the skip-link pattern.
        */}
        <p className="visually-hidden">
          Keyboard shortcuts: M switches reading mode. F enters and leaves full-page reading. D
          switches between light and dark. PageUp and PageDown, ArrowLeft and ArrowRight, and Space
          and Shift+Space turn pages. B turns block stepping on and off; then ArrowUp and ArrowDown,
          or K and J, move from block to block, and with nothing selected a slot number, H, N, or
          Enter acts on the current block. To highlight selected text, keyboard users can press H,
          or N to highlight and open a note. With nothing selected, N opens the note of the
          highlight you just made or stepped to, and in an open highlight N moves to its note. Hold
          a slot number (1–9, or 0 for slot 10) while selecting with the pointer to save a
          highlight; use Undo or Escape to remove the new highlight. Screen-reader users: after
          selecting text, Tab to the "Highlight" toolbar button and press Enter — screen readers
          reserve single-letter keys like H and N for their own navigation.
        </p>
        {/* Phase 5 Plan 05-02 (D5-12, A11Y-08): polite live region for
            annotation announces. Concise copy ("Highlight saved." / "Highlight
            deleted.") is written by useAnnotationState via the
            onStatusAnnounce callback wired below. Visually-hidden so it
            announces to AT without visual clutter (mirrors the SectionAnnouncer
            pattern). Both this and the two regions below are the ONE
            StatusRegion primitive (issue #98) in its visually-hidden variant. */}
        <StatusRegion className="visually-hidden">{annotationAnnouncement}</StatusRegion>
        {/* Issue #205 — the open's announcement when the loading card first
            appeared over the page (an announcement already made on the
            loading screen is not repeated here). */}
        <StatusRegion className="visually-hidden">
          {loadingCard?.where === "surface" ? loadingCard.label.announcement : null}
        </StatusRegion>
        {loadingCard !== null &&
          !isPaginated &&
          correctionEntry === null &&
          printedEntry === null && <div className="reader-cover reader-cover-fixed" />}
        {/* Plan 09-05 (D9-06, PORT-03): a SECOND visually-hidden polite
            region for the per-article highlights-export result ("Exported N
            highlights for this article." / "Export didn't complete."). Kept
            separate from the annotation region above so an export announce
            never clobbers an in-flight annotation announce (each live region
            announces its own atomic phrase — D2-13 pattern). */}
        <StatusRegion className="visually-hidden">{exportAnnouncement}</StatusRegion>
        {/* Issue #98 — the THIRD visually-hidden polite region: the
            corrupt-location honesty announce at restore time (the visible
            twin line rides articleTopMeta). Separate from the two regions
            above so a restore note can never clobber or be clobbered by an
            annotation/export announce. */}
        <StatusRegion className="visually-hidden">{restoreAnnouncement}</StatusRegion>
        {/* Issue #236 — the structural-snapshot persistence announce: one
            polite atomic phrase on its own region, never clobbering the
            restore/annotation/export regions (the issue #98 discipline). */}
        <StatusRegion className="visually-hidden">{structureSaveAnnouncement}</StatusRegion>
        {/* Issue #246 — the completion-write failure announce: one polite
            atomic phrase on its own region (the issue #98 discipline). */}
        <StatusRegion className="visually-hidden">{completionSaveAnnouncement}</StatusRegion>
        {/* Spec #68 (#70/#73) — the Correction view's enter/leave and command
            announcements, on their own region (the issue #98 discipline).
            Appended LAST so the established regions keep their DOM order. */}
        <StatusRegion className="visually-hidden">{correctionCommands.announcement}</StatusRegion>
        {/* Issue #88 — the embed card transcript action's VISIBLE status
            region (it carries an Open link), appended after the established
            regions so their DOM order holds. Fixed, outside the reading
            flow: reporting never moves the reader's place. */}
        <EmbedTranscriptNotice
          notice={embedTranscript.notice}
          onDismiss={embedTranscript.dismiss}
        />
        {/* Issue #169 — the D shortcut's Light/Dark announce, on its own
            region (the issue #98 discipline), appended after the established
            regions so their DOM order holds. */}
        <StatusRegion className="visually-hidden">{appearanceAnnouncement}</StatusRegion>
        {/* Issue #234 — Printed pages' enter/leave, page turns and
            highlight refusals, on their own region (the issue #98
            discipline), appended after the established regions. */}
        <StatusRegion className="visually-hidden">{printedAnnouncement}</StatusRegion>
        {/* The consequences dialog for every correction change — from the
            Correction view, and (issue #124) from "Hide this notice" while
            reading. A modal: where it sits in the tree doesn't matter. */}
        <CorrectionConsequencesDialog
          preview={correctionChanges.pending?.preview ?? null}
          title={correctionChanges.pending?.title ?? ""}
          confirmLabel={correctionChanges.pending?.confirmLabel ?? ""}
          busy={correctionChanges.busy}
          error={correctionChanges.pendingError}
          onConfirm={() => void correctionChanges.confirmPending()}
          onCancel={correctionChanges.cancelPending}
        />
        {/* Phase 18 Plan 18-03 (ORNT-06, D18-05/08): the passive restoration
            marker mounts ONLY when a reopen-restore genuinely landed (the
            restorationMarker state above is set exclusively inside the
            restore effect's two landed branches — never on first-open-no-
            location, never on TOC jumps, never on deep-link arrivals). It
            lives INSIDE the shared <article> so its absolute geometry
            anchors to the article box and scrolls with the content. */}
        {fallbackFailure !== null && (
          <PaginationFallbackBanner
            failure={fallbackFailure}
            // Issue #240 — the original-source escape route rides the SAME
            // effective derivation as the provenance line above (reader
            // override ?? canonical). Paste-HTML articles have no source:
            // the route stays silent (where-applicable honesty).
            originalSourceUrl={sourceUrl}
            // Unpageable content: Switch to pages reuses the SAME toggle path
            // as the header button + M shortcut (handleToggleMode). When a
            // session override is active it clears the override (returns to
            // the persisted preference) WITHOUT persisting — the D4-10 anchor
            // in pendingModeSwapRef preserves the passage. If the oversize
            // persists the engine re-emits dom-fallback and the banner
            // reappears.
            onSwitchToPages={handleToggleMode}
            // Processing errors: retry re-runs pagination at the SAME
            // affected passage (the anchor refs carry it — never a reset to
            // the work's beginning); the explicit scrolling escape is
            // session-scoped and reversible, never persisted (T-04-15).
            onRetryPages={handleRetryPagination}
            onContinueScrolling={handleContinueScrollingFromFailure}
            onDismiss={() => setFallbackFailure(null)}
          />
        )}
        {settings.showReadAloud &&
          correctionEntry === null &&
          printedEntry === null &&
          !speechSynthesisAvailable() &&
          !settings.speechNoticeDismissed && (
            <aside className="readaloud-bar speech-notice" aria-label="Read-aloud availability">
              <StatusRegion className="speech-notice-message">{SPEECH_BROWSER_NOTICE}</StatusRegion>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => update({ speechNoticeDismissed: true })}
              >
                Dismiss
              </button>
            </aside>
          )}
        {/* Phase 5 Plan 05-02: HighlightOverlayProvider wraps the article body
            (both scrolling + paginated branches) so the renderer (Task 2's
            BlockRenderer/InlineRenderer threading) + SelectionToolbar (Task 2)
            + NotePopover (Plan 05-03) all consume useHighlightOverlay(). The
            apiRef bridge lets this component's H/N handler call
            createHighlightFromSelection (a parent cannot useContext its own
            child's provider). onStatusAnnounce routes "Highlight saved." /
            "Highlight deleted." to the visually-hidden .status region above
            (D5-12, A11Y-08). onStorageError is a calm no-op for now — reading
            continues with in-memory state (D2-13); the existing StorageBanner
            handles STATE-05 for settings, and annotation failures degrade
            gracefully (highlights don't render but the article is readable). */}
        <HighlightOverlayProvider
          article={article}
          apiRef={highlightApiRef}
          onHighlightCounts={handleHighlightCounts}
          onStatusAnnounce={setAnnotationAnnouncement}
          onStorageError={() => {
            /* STATE-05: annotation storage failure degrades gracefully —
               highlights don't render/save but reading continues. The
               existing StorageBanner (driven by SettingsContext) surfaces
               settings-level failures; annotation persistence is local-first
               and non-critical to the reading experience (D2-13). */
          }}
          onHighlightEdited={retireGraceFor}
          highlightSlots={settings.highlightSlots}
          highlightBases={highlightBasesMemo}
        >
          {printedEntry !== null && printedOwner !== null ? (
            // Issue #234 (ADR 0027) — Printed pages replace the reading
            // surface: no reading <article>, read-aloud, block stepping or
            // margin notes. Highlights and notes stay, through the
            // annotation panel.
            <>
              <PrintedPagesView
                ref={printedViewRef}
                owner={printedOwner}
                article={article}
                pages={printedPages}
                chapter={printedOwner.kind === "book"}
                entryOffset={printedEntry.offset}
                onPlaceChange={handlePrintedPlaceChange}
                onNotShownChange={setPrintedNotShown}
                announce={setPrintedAnnouncement}
              />
              <HighlightControls />
            </>
          ) : correctionEntry !== null && correctionModel !== null ? (
            // Spec #68 / issue #70 — the Correction view replaces the reading
            // surface: no reading <article>, no selection toolbar, no
            // annotation panel (highlights render as inert tints inside it).
            <>
              <CorrectionView
                ref={correctionViewRef}
                model={correctionModel}
                entryOffset={correctionEntry.viewOffset}
                commandsFor={correctionCommands.commandsFor}
                onCommand={correctionCommands.onCommand}
                typeChoicesFor={correctionCommands.typeChoicesFor}
                onChangeType={correctionCommands.onChangeType}
                selectionCommandsFor={
                  correctionsResult ? correctionCommands.selectionCommandsFor : undefined
                }
                onSelectionCommand={correctionCommands.onSelectionCommand}
                landing={correctionCommands.landing}
                busy={correctionChanges.busy || correctionChanges.pending !== null}
                headerExtras={
                  <CorrectionsList
                    corrections={corrections}
                    outcomes={correctionsResult?.outcomes ?? []}
                    open={correctionCommands.listOpen}
                    onOpenChange={correctionCommands.setListOpen}
                    onUndo={correctionCommands.undoListed}
                    onRestoreOriginal={correctionCommands.restoreOriginal}
                    busy={correctionChanges.busy || correctionChanges.pending !== null}
                  />
                }
              />
            </>
          ) : (
            <>
              {/* Plan 13-09 (G4 — stable first paint): the pinned paginated frame
            (fixed viewport height + grid + overflow clip) is applied whenever
            the EFFECTIVE mode is paginated — including the pre-settle pending
            window — so the frame is byte-stable from the first article paint
            through the placeholder→page-1 transition. A fallback flip
            reverts the class in the same render that mounts the scrolling
            body (disclosed by the banner), so the clip never traps a
            scrolling rendering. */}
              {/* Phase 20 Plan 20-04: AssetProvider wraps the whole <article>
            element — every figure-rendering subtree (both reading bodies)
            resolves through the one per-article object-URL map. Siblings
            outside (toolbar/popovers/drawer) render no figures and stay
            outside the provider. */}
              <AssetProvider article={article}>
                <ReadingActionsProvider
                  embedCard={embedTranscript.actions}
                  unsupportedNotice={noticeHide}
                >
                  {/* Issue #220 — the armed hold's live selection paint (the
            `held-slot-armed` root class + the inline --held-slot-tint custom
            property) is applied to this element by SelectionToolbarHost
            (issue #177: without re-rendering this route). */}
                  <article
                    ref={articleCallbackRef}
                    className={isPaginated ? "article-body paginated-surface" : "article-body"}
                  >
                    {/* The article header is the title ONLY. Byline/source/book
              context sit in the article-top metadata spot (13-10 G5:
              provenance-only). Issue #212: the way back moved to the reader
              bar, whose running head shows the title; scrolling mode keeps
              this h1 as the page's full-size title, and paginated mode keeps
              it visually hidden (the bar and page 1's title page show it). */}
                    <header>
                      {/* Plan 14-03 Task 3: gains ONLY tabIndex={-1} + the focus ref —
                text and level byte-stable. Plan 17-03: the text VALUE source
                is now the effective title (ref + tabIndex untouched). */}
                      <h1 ref={articleH1Ref} tabIndex={-1}>
                        {effectiveTitle(shown ?? article)}
                      </h1>
                    </header>
                    {paginatedActive && (windowedPagination || trustedView) && articleEl ? (
                      <>
                        {/*
                Plan 04-08 (PAGE-06 + PAGE-07 cross-phase regression fix):
                a hidden ArticleBody is kept mounted alongside PaginatedSurface
                so the measurement engine's measureAllBlocks always finds the
                full set of [data-block-index] elements with valid geometry.
                Without this, PaginatedSurface replaces ArticleBody → the
                ResizeObserver-triggered re-measure (and every typography
                re-measure) reads 0 [data-block-index] elements → the engine's
                partial-DOM defense silently skips the commit → trustedView
                freezes at the initial value (PAGE-07) and the article DOM
                loses its block children when paginated activates (PAGE-06).

                The wrapper is aria-hidden + visually-hidden-but-layout-
                preserved (CSS class .article-body-measurement): visibility:
                hidden keeps boxes for getBoundingClientRect; position:absolute
                removes it from flow so PaginatedSurface owns the visible
                article height. aria-hidden keeps screen readers on the visible
                page fragment (the accessible content tree). pointer-events:
                none prevents any interaction. See app.css for the geometry
                contract.
              */}
                        {!windowedPagination && (
                          <div className="article-body-measurement" aria-hidden="true">
                            {/* Issue #235 — the hidden measurement tree carries no
                      exposed footnote identifiers: footnote-reference anchors
                      render without fn-ref-N ids and the footnotes section
                      without fn-N ids, so the visible page is the only place
                      either id exists. */}
                            <ArticleBody
                              article={article}
                              highlights={EMPTY_HIGHLIGHTS}
                              measurementProjection
                            />
                          </div>
                        )}
                        {/*
                PaginatedSurface owns pages + currentPageIdx + the turn handler.
                The ref lets PageTurnControls (keyboard + swipe) drive the same
                state. initialAnchorOffset is the D4-10 scrolling→paginated
                anchor captured BEFORE the mode swap; onAnchorChange keeps
                currentAnchorOffsetRef fresh for the NEXT swap (paginated→
                scrolling).
              */}
                        {/* Plan 13-04 (Option A — human decision 2026-08-18): the
                  metadata spot is OWNED here but MOUNTED by
                  PaginatedSurface (articleStartChrome) — the surface shows
                  it exactly on page 1, in the same render as the page-1
                  fragment whose height yields the measured reserve (the
                  same value the surface feeds its own engine budget —
                  Issue #10). Single-owner
                  mounting keeps spot, fragment height, and page index in
                  one commit — a parent-state spot can lag a turn by one
                  effect cycle and transiently render page 2 inside page-1
                  geometry (observed: guard overflow → dom-fallback flip).
                  The viewport box itself is grid-determined: the spot
                  mount/unmount never changes its height (no ResizeObserver
                  re-measure loop). */}
                        <div className="page-viewport">
                          <PaginationSurface
                            // Scope changes discard the previous assignment's
                            // page publication, never its canonical article.
                            // Issue #124 — so does a correction applied while
                            // reading: the surface's windows and pages belong
                            // to the text it was mounted on, and it reopens at
                            // the carried passage (initialAnchorOffset).
                            key={`${article.id}:${chapterScope ?? "work"}:${correctionsResult?.fingerprint ?? ""}`}
                            animatePageTurns={settings.animatePageTurns}
                            ref={surfaceRef}
                            article={article}
                            trustedView={trustedView!}
                            articleEl={articleEl}
                            diagnostics={diagnostics}
                            // Issue #240 — the "Try pages again" epoch: re-runs
                            // pagination at the same anchor after a processing
                            // failure. Constant otherwise.
                            paginationRetryEpoch={paginationRetryEpoch}
                            articleStartChrome={articleTopMeta}
                            orientationLabel={orientationLabel}
                            progressMeasure={progressMeasure}
                            initialAnchorOffset={currentAnchorOffsetRef.current}
                            onAnchorChange={handleAnchorChange}
                            routeFootnoteLink={routePagedFootnoteLink}
                            spokenRange={spokenMarkers.word}
                            spokenSentenceRange={spokenMarkers.sentence}
                            onUserTurn={handleSurfaceUserTurn}
                            // Issue #238 — the whole-book turn seam: when the book
                            // has a neighboring existing chapter, the ordinary
                            // Next/Previous turn at this chapter's TRUE start/end
                            // crosses to it (windowed chapters cross their layout
                            // windows internally — these props are the BOOK-level
                            // contract for both surfaces). Standalone articles
                            // keep the bounded dead-end (both flags false).
                            // Issue #244 — a chapter assignment closes the seam
                            // entirely: the reader turns within the assignment;
                            // its end is the explicit continue-the-work affordance
                            // (below), never an automatic crossing.
                            hasPreviousWindow={
                              assignment !== null ? false : chapterContext?.prevId !== undefined
                            }
                            hasNextWindow={
                              assignment !== null ? false : chapterContext?.nextId !== undefined
                            }
                            {...(assignmentWindowList !== undefined
                              ? { windows: assignmentWindowList }
                              : {})}
                            onBoundaryTurn={
                              chapterContext !== null ? handleBookBoundaryTurn : undefined
                            }
                            onPreparedChange={setSurfacePrepared}
                            preparedView={chapterPrefetch.preparedView(
                              article,
                              correctionsResult?.fingerprint,
                            )}
                          />
                          {/*
                  PageTurnControls registers the keyboard bundle + swipe + the
                  "Page N of M" announce. Enabled only while paginated mode is
                  active. The M shortcut routes through the SAME handleToggleMode
                  as the header button so the D4-10 anchor applies either way.
                */}
                          <PageTurnControls
                            enabled={paginatedActive}
                            surfaceRef={surfaceRef}
                            turnRef={blockStepTurnRef}
                            landOnPageTop={blockStepping.landOnPageTop}
                            articleEl={articleEl}
                            orientationText={orientationLabel}
                            progressPercent={orientationPercent}
                            // Issue #238 — the offset ratio is per-chapter for a
                            // book chapter; the announce names its scope honestly.
                            progressScopeLabel={
                              chapterContext !== null ? "this chapter" : undefined
                            }
                          />
                          {(!surfacePrepared || loadingCard !== null) && (
                            <div className="reader-cover" />
                          )}
                          {chapterPrefetch.preparation}
                        </div>
                        {/* Plan 12-06 (D12-05): paginated chapter nav — ArticleView-
                  owned chrome rendered AFTER the surface element (never
                  inside page fragments), so it is geometrically stable: the
                  CSS places it in the fixed chrome band below the pinned
                  article surface (position:fixed is out of the grid flow —
                  mounting it can NEVER change .page-viewport geometry and
                  re-trigger pagination). The Next link mounts ONLY while the
                  current page is the final page and the Previous link ONLY
                  on the first page — state-conditional on the mirrored page
                  state, never permanent chrome. Native focusable anchors
                  (Tab/Enter only, no shortcut registration); the page-turn
                  key handlers in PageTurnControls are untouched. */}
                        {/* Issue #244 — the assignment's explicit END: at the
                  assigned chapter's final page the reader gets the separate,
                  explicit continue-the-underlying-work option — never an
                  automatic advancement into the work's next chapter (or the
                  next collection entry). The ordinary Next chapter link is
                  suppressed while the assignment scopes the read: the
                  crossing it performs is exactly what the assignment must
                  not do silently. */}
                        {assignment !== null &&
                          assignmentWorkContinues &&
                          pageState !== null &&
                          (pageState.atEnd ?? pageState.page === pageState.total) && (
                            <AssignmentEndNav
                              chapterTitle={assignment.title}
                              workTitle={assignmentWorkTitle}
                              onContinue={handleContinueWork}
                              pagePlacement
                            />
                          )}
                        {/* Issue #247 — the collection end card rides the assigned
                  chapter's final page (pagePlacement keeps it out of the
                  measured page content): the orientation line + the explicit
                  Next reading action. The continue-the-work option above
                  stays intact — both are the reader's explicit choices. */}
                        {assignment !== null &&
                          assignmentWorkContinues &&
                          collectionContext !== null &&
                          pageState !== null &&
                          (pageState.atEnd ?? pageState.page === pageState.total) && (
                            <CollectionEndNav
                              context={collectionContext}
                              placement="page"
                              onNext={handleCollectionNext}
                            />
                          )}
                        {(assignment === null || !assignmentWorkContinues) &&
                          chapterContext?.nextId &&
                          pageState !== null &&
                          (pageState.atEnd ?? pageState.page === pageState.total) && (
                            <nav
                              className="chapter-nav chapter-nav-page chapter-nav-next"
                              aria-label="Book chapters"
                            >
                              <a
                                className="chapter-next"
                                href={`#/article/${chapterContext.nextId}`}
                                onClick={(event) =>
                                  handleChapterLink(event, chapterContext.nextId, "next")
                                }
                              >
                                Next chapter
                                {chapterContext.nextTitle && (
                                  <span className="chapter-nav-title">
                                    {" "}
                                    {chapterContext.nextTitle}
                                  </span>
                                )}
                              </a>
                            </nav>
                          )}
                        {chapterContext?.prevId &&
                          pageState !== null &&
                          (pageState.atStart ?? pageState.page === 1) && (
                            <nav
                              className="chapter-nav chapter-nav-page chapter-nav-previous"
                              aria-label="Book chapters"
                            >
                              <a
                                className="chapter-prev"
                                href={`#/article/${chapterContext.prevId}`}
                                onClick={(event) =>
                                  handleChapterLink(event, chapterContext.prevId, "previous")
                                }
                              >
                                Previous chapter
                                {chapterContext.prevTitle && (
                                  <span className="chapter-nav-title">
                                    {" "}
                                    {chapterContext.prevTitle}
                                  </span>
                                )}
                              </a>
                            </nav>
                          )}
                        {/* 260908-oht: the end-of-article gesture on the FINAL page —
                  the SAME final-page gate the Next chapter link uses. A
                  one-page article satisfies the gate (1 === 1), which is
                  exactly how one-page articles finish given the POLISH-02
                  open-reads-0 guard. The fixed-position band keeps it
                  outside the measured page content (no pagination
                  disturbance); DOM order after the page fragment keeps Tab
                  order after page content.
                  Issue #238 — chapter end vs whole-book end are
                  DISTINGUISHED: for a book chapter with a next chapter, the
                  final page's affordance is the crossing (the turn seam +
                  the Next chapter link below), and completion moves to the
                  whole-book end (the last chapter's final page, where the
                  gesture completes the book). The departing chapter's
                  finished state is not lost: its final-page anchor commits
                  the end-pin through the debounced save. */}
                        {pageState !== null &&
                          (pageState.atEnd ?? pageState.page === pageState.total) &&
                          chapterContext?.nextId === undefined &&
                          (assignment === null || !assignmentWorkContinues) && (
                            <MarkReadAndClose
                              placement="page"
                              onMarkRead={handleMarkRead}
                              hasAppHistory={hasAppHistory}
                            />
                          )}
                        {/* Issue #247 — the collection end card on the entry's true
                  end page (a whole-reading entry at its final page, or a
                  work-chapter entry at the work's last chapter): orientation
                  + the explicit Next reading action in the fixed chrome
                  band (outside the measured page content). */}
                        {pageState !== null &&
                          (pageState.atEnd ?? pageState.page === pageState.total) &&
                          chapterContext?.nextId === undefined &&
                          (assignment === null || !assignmentWorkContinues) &&
                          collectionContext !== null && (
                            <CollectionEndNav
                              context={collectionContext}
                              placement="page"
                              onNext={handleCollectionNext}
                            />
                          )}
                      </>
                    ) : paginatedPending ? (
                      <>
                        {/*
                Plan 13-09 (G4): the pending window — the effective mode is
                paginated but measurement has not settled (trustedView or
                articleEl not yet ready). This branch renders the SAME hidden
                measurement wrapper the active branch mounts (Plan 04-08 —
                the engine's measureAllBlocks reads the full
                [data-block-index] set from the <article> subtree with valid
                geometry; it is the ONLY ArticleBody here, so the scrolling
                surface never paints while the effective mode is paginated —
                the G4 must-not). See app.css for the wrapper's geometry
                contract (position:absolute out of flow, visibility:hidden
                boxes preserved).
              */}
                        {!windowedPagination && (
                          <div className="article-body-measurement" aria-hidden="true">
                            {/* Issue #235 — the hidden measurement tree carries no
                      exposed footnote identifiers: footnote-reference anchors
                      render without fn-ref-N ids and the footnotes section
                      without fn-N ids, so the visible page is the only place
                      either id exists. */}
                            <ArticleBody
                              article={article}
                              highlights={EMPTY_HIGHLIGHTS}
                              measurementProjection
                            />
                          </div>
                        )}
                        {/*
                Plan 13-09 (G4): a calm placeholder inside the REAL page
                viewport — the frame rides the pinned .paginated-surface
                geometry already applied to the <article>. Issue #205: the
                placeholder is the page's own paper (.reader-cover), under
                the delayed loading card (loadingCardView); the open is
                announced once by the route's loading region. Placeholder
                cannot wedge: a
                measurement failure/oversize emits dom-fallback → the session
                override flips to scrolling → this branch unmounts and the
                banner discloses the mode change.
              */}
                        <div className="page-viewport">
                          <div className="reader-cover" />
                        </div>
                      </>
                    ) : (
                      <>
                        {/* Plan 13-10 (G5): in scrolling mode the metadata spot is
                  ordinary flow content above the article body — byline,
                  source, book context (provenance-only) — scrolling away
                  naturally with the article (rendered once, never pinned). */}
                        {articleTopMeta}
                        {/* Plan 12-06 (D12-05): Previous chapter at chapter START —
                  mounted BEFORE the body in the article flow so it is
                  reachable from the top of the chapter (symmetric with the
                  Next link at the end). */}
                        {chapterContext?.prevId && (
                          <nav
                            className="chapter-nav chapter-nav-previous"
                            aria-label="Book chapters"
                          >
                            <a
                              className="chapter-prev"
                              href={`#/article/${chapterContext.prevId}`}
                              onClick={(event) =>
                                handleChapterLink(event, chapterContext.prevId, "previous")
                              }
                            >
                              Previous chapter
                              {chapterContext.prevTitle && (
                                <span className="chapter-nav-title">
                                  {" "}
                                  {chapterContext.prevTitle}
                                </span>
                              )}
                            </a>
                          </nav>
                        )}
                        <ArticleBody
                          article={article}
                          spokenRange={spokenMarkers.word}
                          spokenSentenceRange={spokenMarkers.sentence}
                          contentRange={assignment?.destination}
                          {...(assignmentBoundarySlot !== undefined
                            ? { boundarySlot: assignmentBoundarySlot }
                            : {})}
                        />
                        {/* 260908-oht: the end-of-article gesture sits at the end of
                  the content — BEFORE the book navigation that follows it
                  (flow placement, calm quiet-button register).
                  Issue #238 — only at the whole-book end (no next chapter);
                  a mid-book chapter's end affordance is the Next chapter
                  link below (the distinction in controls the acceptance
                  names). */}
                        {chapterContext?.nextId === undefined &&
                          (assignment === null || !assignmentWorkContinues) && (
                            <MarkReadAndClose
                              placement="flow"
                              onMarkRead={handleMarkRead}
                              hasAppHistory={hasAppHistory}
                            />
                          )}
                        {/* Issue #247 — the collection end card at the entry's true
                  end IN FLOW (right after the end-of-article gesture): the
                  orientation line + the explicit Next reading action. The
                  reader chooses; nothing advances on its own. */}
                        {chapterContext?.nextId === undefined &&
                          (assignment === null || !assignmentWorkContinues) &&
                          collectionContext !== null && (
                            <CollectionEndNav
                              context={collectionContext}
                              placement="flow"
                              onNext={handleCollectionNext}
                            />
                          )}
                        {/* Plan 12-06 (D12-05): Next chapter exactly at chapter END —
                  after the last block in the article flow; a calm link, not
                  permanent chrome. Issue #244 — a whole-article assignment
                  replaces the crossing link with the assignment's explicit
                  continue-the-work option (same position, same calm
                  register; the crossing is the reader's choice, never the
                  assignment's silent follow-through). */}
                        {chapterContext?.nextId && assignment !== null ? (
                          <>
                            <AssignmentEndNav
                              chapterTitle={assignment.title}
                              workTitle={assignmentWorkTitle}
                              onContinue={handleContinueWork}
                            />
                            {/* Issue #247 — the collection end card beside the
                      continue-the-work option (in flow, at the chapter's
                      end): orientation + the explicit Next reading action. */}
                            {collectionContext !== null && (
                              <CollectionEndNav
                                context={collectionContext}
                                placement="flow"
                                onNext={handleCollectionNext}
                              />
                            )}
                          </>
                        ) : (
                          chapterContext?.nextId && (
                            <nav
                              className="chapter-nav chapter-nav-next"
                              aria-label="Book chapters"
                            >
                              <a
                                className="chapter-next"
                                href={`#/article/${chapterContext.nextId}`}
                                onClick={(event) =>
                                  handleChapterLink(event, chapterContext.nextId, "next")
                                }
                              >
                                Next chapter
                                {chapterContext.nextTitle && (
                                  <span className="chapter-nav-title">
                                    {" "}
                                    {chapterContext.nextTitle}
                                  </span>
                                )}
                              </a>
                            </nav>
                          )
                        )}
                      </>
                    )}
                    {/* Phase 18 Plan 18-03 (ORNT-06): the passive marker — rendered as
              the LAST child of the shared <article> so it never disturbs the
              mode branches; absolutely positioned (zero layout impact) with
              pointer-events none; transient (unmounts itself at 4s). */}
                    {restorationMarker && articleEl && (
                      <RestorationMarker
                        article={article}
                        articleEl={articleEl}
                        offset={restorationMarker.offset}
                        mode={restorationMarker.mode}
                      />
                    )}
                  </article>
                </ReadingActionsProvider>
              </AssetProvider>
              {/* Issue #9: SelectionToolbar renders purely from the
             useSelectionToolbar controller state (issue #177: through
             SelectionToolbarHost, the one subscriber to its view store,
             which also paints the armed hold onto the article). onHighlightAndNote reuses
             the SAME hook create path the N keyboard path uses (ONE capture
             → persist → clear-selection flow); onFocusExit wires the
             toolbar's focusout-driven dismissal (Tab-past / focus-exit) to
             the hook's stable dismissal. Issue #195: slots/onActivateSlot
             render the visible slot row — a fresh selection creates with
             that slot. Issue #222: the generic "Highlight" button is gone
             (the default-slot creation is the default slot's pill); issue
             #220: every creation auto-dismisses the toolbar (undo is the
             Escape grace) and the toolbar mounts on pointer-up only — never
             mid-drag. */}
              <SelectionToolbarHost
                view={toolbarView}
                paintRoot={articleEl}
                onHighlightAndNote={handleHighlightAndNote}
                slots={settings.highlightSlots}
                defaultSlotIndex={defaultSlotPosition}
                bases={highlightBasesMemo}
                onActivateSlot={handleActivateSlot}
                onFocusExit={dismissToolbarFromFocusExit}
                onNewSlot={handleToolbarNewSlot}
                slotsFull={slotEditing?.atMax}
              />
              {/* One annotation panel owns controls, note, tags, and confirmation.
              Native modal focus protects writing and reader shortcuts. */}
              <HighlightControls />
              {/* Issue #258 — the adjusting highlight's handles (only on the
                  reading surface: Printed pages and the Correction view have
                  none, so Adjust is absent there). */}
              <AdjustHandles
                readingRootRef={articleRef}
                paginated={isPaginated}
                revealOffset={revealAdjustOffset}
                turnPage={turnPageWhileAdjusting}
              />
              <BookmarkMarks
                article={article}
                articleEl={articleEl}
                bookmarks={bookmarksApi.bookmarks}
                locatedId={locatedBookmarkId}
                onOpen={setEditingBookmarkId}
              />
              {/* Issue #127 — margin notes: never in the Correction view
                  (this branch), and hidden while the annotations drawer is
                  open. Position:fixed, outside the <article> — the measured
                  column is never touched. */}
              {settings.showMarginNotes && !drawerOpen && !dockedVisible && (
                <MarginNotes mode={isPaginated ? "paginated" : "scrolling"} />
              )}
            </>
          )}
          {/* Reading details (CONTEXT.md) — the one editor for this
            article's tags and display details, the same dialog the library
            row opens (minus its source tools). Opened from the band's
            details trigger; App owns the open state. A save layers the
            saved details over the article for display (savedDetails), so
            the title and byline read the new values at once while the
            reading position and focus stay put. */}
          <ReadingDetailsDialog
            open={detailsOpen}
            article={detailsArticle}
            // Focus returns to the header button even in WebKit, where a
            // click leaves focus on <body>.
            opener={detailsOpen ? document.querySelector<HTMLElement>(".details-trigger") : null}
            onSaved={(saved) => {
              if (saved) setSavedDetails(saved);
              onCloseDetails();
            }}
            onCancel={onCloseDetails}
          />
          {/* Phase 18 Plan 18-02: the TOC panel — popover="manual", NON-modal
            (no dialog role, no modal state, no popup hint — Pitfall 3; the
            first non-dialog overlay, D18-01). The controlled seam above owns
            open/close + focus restore; the panel owns rendering, the shared
            sectionSpy aria-current mapping, open-time focus/scroll, manual
            Esc, and intercepted entry activation (onActivate →
            handleTocJump). The UA hides the closed panel (display:none) so
            it never leaks into the reading flow. */}
          <TocPanel
            ref={tocPanelRef}
            article={article}
            articleEl={articleEl}
            open={tocOpen}
            mode={isPaginated ? "paginated" : "scrolling"}
            isChapter={tocIsChapter}
            book={tocBook}
            // Issue #189: an article's own chapters. A book's chapter and a
            // chapter assignment keep their own Contents.
            structure={tocIsChapter ? null : workStructure.structure}
            onActivate={
              printedEntry !== null
                ? (entry: TocEntry) => {
                    // Issue #234 — Contents jumps to the page.
                    const panel = tocPanelRef.current;
                    if (panel?.matches(":popover-open")) panel.hidePopover();
                    printedViewRef.current?.goToOffset(
                      entry.blockIndex === -1 ? (assignment?.startOffset ?? 0) : entry.offset,
                    );
                  }
                : handleTocJump
            }
          />
          {/* Highlights and notes (CONTEXT.md; ADR 0025): docked in the
            margin band while it sits open and there is room, else the modal
            sheet on request. Rows locate their passage; Open opens the
            annotation panel (docked: clear of the list), which holds Delete.
            An unplaced highlight keeps a direct Delete with the issue #174
            proportionality (no passage to open a panel on). */}
          {correctionEntry === null && (
            <HighlightsAndNotes
              key={article.id}
              articleId={article.id}
              placement={dockedVisible ? "docked" : "sheet"}
              open={dockedVisible || drawerOpen}
              band={dockBandNow}
              currentId={currentHighlightId}
              getReadingOffset={() => currentAnchorOffsetRef.current}
              tintBases={highlightBasesMemo}
              onClose={dockedVisible ? closeDockedPanel : onCloseDrawer}
              onLocate={
                printedEntry !== null
                  ? (id: string) => {
                      if (drawerOpen) onCloseDrawer();
                      if (!printedViewRef.current?.goToHighlight(id)) {
                        setPrintedAnnouncement(`${NOT_SHOWN_ON_PRINTED_PAGE}.`);
                      }
                    }
                  : handleNavigateBack
              }
              onOpen={
                printedEntry !== null
                  ? (id: string) => {
                      printedViewRef.current?.goToHighlight(id);
                      highlightApiRef.current?.setOpenPopoverFor(id);
                    }
                  : handleOpenAnnotation
              }
              notShownOnPrintedPage={printedEntry !== null ? printedNotShown : null}
              onCopy={copyHighlight}
              slots={settings.highlightSlots}
              compact={settings.highlightsAndNotesCompact ?? false}
              onCompactChange={(compact) => update({ highlightsAndNotesCompact: compact })}
              book={annotationsBook}
              onDelete={(id) => {
                const api = highlightApiRef.current;
                if (!api) return;
                const target = api.highlights.find((h) => h.record.id === id);
                if (hasNoteContent(target?.note?.text ?? "")) {
                  // Noted → the panel opens on its inline delete
                  // confirmation (Keep has the default focus).
                  api.setConfirmDeleteFor(id);
                  return;
                }
                // No note → delete at once via the ONE shared routine (it
                // resolves false on a failed write, never rejects).
                void deleteHighlightNearPassage(api.deleteHighlight, id);
              }}
              onStep={(direction) => stepRef.current(direction, true)}
              bookmarks={bookmarksApi.bookmarks}
              onBookmarkHere={() => void bookmarkHere()}
              onGoToBookmark={goToBookmark}
              onEditBookmark={setEditingBookmarkId}
              onDeleteBookmark={(id) => {
                // One with a note is removed in its editor, where the note is
                // in front of the reader; an empty one goes at once.
                const target = bookmarksApi.bookmarks.find((b) => b.record.id === id);
                if (target && target.record.note.trim() !== "") setEditingBookmarkId(id);
                else void removeBookmark(id);
              }}
              onExportHighlights={handleExportHighlights}
              exportingHighlights={exportingHighlights}
              notebookHref={`#/notebook?article=${article.id}`}
            />
          )}
          {editingBookmark !== undefined && (
            <BookmarkEditor
              key={editingBookmark.record.id}
              bookmark={editingBookmark.record}
              anchor={() => bookmarkAnchorRect(editingBookmark.record.id)}
              onSave={(note) => bookmarksApi.setNote(editingBookmark.record.id, note)}
              onRemove={() => removeBookmark(editingBookmark.record.id)}
              onClose={() => setEditingBookmarkId(null)}
            />
          )}
        </HighlightOverlayProvider>
        {/* Issue #40: the fixed compact transport bar — mounted in BOTH
            reading modes (manual turning/scrolling during playback is still
            allowed at this stage). Position:fixed keeps it out of the
            paginated grid flow, so mounting it can never change
            .page-viewport geometry (the chapter-nav-page precedent). The
            primary button's name carries the state as text ("Read aloud"
            idle / "Pause" playing / "Play" paused); idle the bar is the one
            quiet entry (issue #90). The ONE polite transport role=status
            rides inside the bar component. No focus moves on play; the only
            start is the entry button. Issue #43: the skip controls + the
            follow text (O1/O3). Issue #165: the speed is editable on the
            bar (writes through update() — the hook's settings-change seam
            re-tunes the live session), and the voice opens from the Voice
            popover one action away. Issue #166: the article-position seek
            slider (the route owns percent→offset + the at-end finish seam)
            and the previous/next passage steps. */}
        {/* #98 — the Correction view is not a reading mode: no read-aloud. */}
        {correctionEntry === null && printedEntry === null && readAloudBar}
      </main>
      {loadingCardView}
    </>
  );
}
