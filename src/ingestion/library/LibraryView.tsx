// src/ingestion/library/LibraryView.tsx
// Plan 08-03 Task 3 — LibraryView. The default route component at `#/`,
// replacing FixtureList per RESEARCH §Pattern 5. SUPERSET of FixtureList
// (Pitfall 8-5 + UI-SPEC §Regression Targets — byte-stable structure):
//
//   - `<main id="main">`                        (byte-stable — skip-link target)
//   - `<h1>` naming the library                 (issue #243 — the Library name,
//     "My library" until the reader renames it in place: LibraryMasthead)
//   - `.status` live region                     (aria contract via StatusRegion;
//     copy names the LIBRARY — issue #96)
//   - `<ContinueReadingStrip />`                (NEW — returns null when empty)
//   - `<LibrarySearch />` + `<TagFilter />`     (NEW — D8-06 + D8-07)
//   - `<ul className="library-list">` of `<LibraryRow />`  (renamed class; row
//     structure byte-stable via LibraryRow)
//   - Empty-state block (D8-04 — calm voice)
//
// Plan 13-03 (POLISH-06 / D13-16) bounded tidy — the same components,
// regrouped into a header row plus calm ordered regions: (1) the h1 row,
// (2) continue reading, (3) the library list (search, tag filter, rows).
// Structure-only reorg: no new features, no new data loading, every
// byte-stable anchor preserved.
//
// Plan 16-03 (D16-02/D16-03/D16-04/D16-12) — the focused Add workflow:
// the three permanently-mounted ingestion forms LEAVE this page (the
// retiring three-form control is deleted); an "Add to Library" button
// BESIDE the h1 opens the AddDialog modal (the shell header stays exactly
// two destinations). The `.status` load live region SURVIVES the add-
// section dissolution byte-stable (Pitfall 7 — it is the list's
// "Opening article…" / "Couldn't open this article" surface, not an
// ingest surface), re-homed as a direct child of main after the list
// region. Article success navigates from INSIDE the dialog (D16-12);
// book success invalidates the library snapshot via onSaved so the new
// book row appears (the RemoveConfirm onConfirm precedent).
//
// Issue #67 (locked IA, variant A — decision recorded 2026-09-21, verdict
// on the live prototype branch prototype/library-ia-issue-67) — the page
// IA: header row (h1 + Add) with the stats line merged into the header
// block → the ONE toolbar band (view switcher + search + tags) → the
// continue-reading rail (slim cards; richer since issue #242) → the
// single-column library list.
// Every row (article, chapter sub-row, book) shares ONE anatomy: a main
// column (title → metaline → tags → progress/Finished) plus a
// right-aligned icon action cluster. The prototype variants + switcher
// live ONLY on the throwaway branch — main keeps the validated decision.
//
// Issue #241 (CONTEXT.md "Library section") — the page body is three
// headed, collapsible sections: Continue reading, Books, Articles. The
// toolbar's view, search and tag apply to every section, except that
// Continue reading ignores the view (it always holds the in-progress
// readings). Books and Articles each sort from their own header. A section
// with nothing in the view is not drawn (spare-chrome silence); one whose
// readings the search or tag hides keeps its heading with a filtered miss.
//
// The hash router (App.tsx) is unchanged — only the list-view component
// import swaps (`FixtureList` → `LibraryView`). parseHash + hashchange + the
// Gap 3 fragment guard stay byte-stable.
//
// State (Issue #3 — the LibrarySnapshot migration): the per-field load
// state (items / allTags / locationsByArticle / allLocations / books), the
// totalsById memo, the [refreshKey] load effect, and the
// "loading | ready | error" machine are DELETED — this component renders
// from the ONE useLibrarySnapshot mount, and every write path (remove,
// edit, add, read-state) follows up with the ONE invalidateLibrarySnapshot()
// call instead of bumping a local refreshKey.
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { CanonicalArticle } from "../../content/types";
import { LibrarySearch } from "./LibrarySearch";
import { TagFilter } from "./TagFilter";
import { LibraryRow } from "./LibraryRow";
import { BookRow } from "./BookRow";
// Issue #207 — the shelf of book covers (Covers mode) and its setting.
import { Shelf } from "./Shelf";
import { booksShownAs } from "./booksShownAs";
import { shelfCoverSize } from "./shelfCoverSize";
import { ShelfCoverSizeSlider } from "./ShelfCoverSizeSlider";
import { ContinueReadingStrip } from "./ContinueReadingStrip";
import { deriveResumeTargets } from "./resumeTarget";
// Issue #38 — the ambient reading-stats strip + its pure derivations.
import { ReadingStatsStrip } from "./ReadingStatsStrip";
import {
  deriveLibraryReadingStats,
  estimatedReadingTimeLabel,
  timeReadLabels,
} from "./readingStats";
import { filterLibrary, filterBooks, type LibraryFilter } from "./libraryFilter";
// Issue #241 — each section's order and its groups (Author, Source).
import {
  articleGroups,
  bookGroups,
  orderArticles,
  orderBooks,
  type LibraryGroup,
} from "./libraryOrder";
import { LibrarySortSelect } from "./LibrarySortSelect";
import { CountedName, LibrarySection, SectionFilteredMiss } from "./LibrarySection";
import {
  ARTICLE_SORT_OPTIONS,
  BOOK_SORT_OPTIONS,
  articleSort,
  bookSort,
  isSectionCollapsed,
  toggleSectionCollapsed,
} from "./librarySections";
// The section sorts and collapsed sections are reader settings: the context
// lives at the app root (AppInner is inside SettingsProvider), so they
// survive visits and ride the export/import bundle (D9-12).
import { useSettings } from "../../settings/SettingsContext";
import { effectiveBookTitle, effectiveTitle } from "./effectiveMetadata";
import {
  articleReadingState,
  bookReadingState,
  countByState,
  type ReadingState,
} from "./readingState";
import type { LibraryViewName } from "../../App";
import { setDocumentTitle } from "./pageMeta";
// Issue #243 — the reader-named masthead and the live Library name.
import { LibraryMasthead } from "./LibraryMasthead";
import { useLibraryName } from "./libraryName";
import { recordCompletion } from "../../persistence/completionsStore";
import { markArticleUnread, markBookUnread } from "../../persistence/markUnread";
import { orderedLiveChapters } from "./bookProgress";
import { completionTargetKey } from "../../content/completion";
// Issue #3 — the ONE whole-library read model + its invalidation call.
import { invalidateLibrarySnapshot } from "./librarySnapshot";
import { useLibrarySnapshot } from "./useLibrarySnapshot";
import { LoadingAnnouncement } from "../../ui/loading/LoadingAnnouncement";
import { LoadingCard } from "../../ui/loading/LoadingCard";
import { useLoadingCard } from "../../ui/loading/useLoadingCard";
import { onLegacyDomain } from "../../channel/channel";
import { backupItemCount, holdsReaderContent } from "./readerContent";
import { LegacyDomainNotice } from "./LegacyDomainNotice";
import { RetiredThemeNotice } from "./RetiredThemeNotice";
import { dismissLegacyNotice, isLegacyNoticeDismissed } from "./legacyNoticeDismissal";
import { BackupReminder } from "./BackupReminder";
import { isBackupReminderDue, snoozeBackupReminder } from "./backupReminderPolicy";
import { readPersistentStorage } from "../../persistence/persistentStorage";
// Issue #245 — the affected-collections disclosure feed: the delete-time
// reference query + the complete book-deletion shape, asked BEFORE either
// destructive dialog opens so the reader consents to a named consequence.
import {
  deletedBookWork,
  findCollectionsReferencingWork,
} from "../../persistence/collectionReferenceCleanup";
import type {
  Book,
  Collection,
  CollectionEntryTarget,
  LibrarySectionId,
} from "../../content/schema";
// Issue #75 (decision #71) — the count-returning tag fold feeding the ONE
// shared TagPicker's suggestions on this page (and the row-tags popover).
// Plan 15-03 (D15-11..14) — the session-scoped return-context seam. PURE
// module (zero React, zero storage imports); this component owns the IO:
// lazy-initializer reads at mount (filters always restore — D15-13), ONE
// unmount-cleanup write at departure (live ref values + live scrollY +
// the launched row id — StrictMode-idempotent, Pitfall 8), and the
// ready-gated restore below (scroll + focus only on view match).
import {
  captureLibraryContext,
  peekLibraryContext,
  viewMatches,
  clampScroll,
} from "./librarySession";
// Plan 08-04 (LIB-02 + D8-13/D8-14) — RemoveConfirm gates the cascade
// dexieLibrarySource.remove(id) behind a native <dialog>/alertdialog.
import { RemoveConfirm } from "./RemoveConfirm";
// Plan 12-05 — BookRemoveConfirm gates the book cascade booksStore.removeBook
// behind its own structural clone (Pitfall 8 isolation — two dialogs, two
// call sites, no shared ConfirmDialog).
import { BookRemoveConfirm } from "./BookRemoveConfirm";
// Plan 16-03 (D16-01/D16-02/D16-03) — the focused Add-to-library dialog
// (built in Plan 16-02) moved to the APP SHELL (issue #84, decision #70):
// the ONE session is now shared with the Highlights header Add icon, so
// LibraryView keeps only the h1-row trigger (D16-03) wired through the
// addOpen/onOpenAdd props. Book-success refresh rides the app-level
// invalidation; article success still navigates inside the dialog.
// Plan 17-02 (D17-01..D17-04) — the reader-owned metadata edit dialog: a
// structural RemoveConfirm/AddDialog clone (Pitfall 8 — no shared dialog
// abstraction) hosting the single override write (the Dexie articles-table
// put).
import { ReadingDetailsDialog } from "./ReadingDetailsDialog";
import { ReprocessBookDialog } from "./ReprocessBookDialog";
// Issue #98 (decision #96) — the ONE polite status-region primitive; this
// page's load region renders through it (the state-kind table's error kind).
import { StatusRegion } from "../../ui/StatusRegion";
import { LIST_BATCH, ShowMoreButton, useListBatch, useRevealFocus } from "../../ui/listBatch";
// Issue #246 — lists (GLOSSARY "List"; stored as Collection rows) live on
// this page: the strip under the masthead, the in-place list view, and the
// Add to list dialog the rows' ⋯ menus open. All of them read the ONE
// snapshot below (snapshot.collections) — no second library load.
import { ListsStrip } from "../../routes/collections/ListsStrip";
import { ListView } from "../../routes/collections/ListView";
import { listsWithFresh, orderLists } from "../../routes/collections/lists";
import { RenameCollectionDialog } from "../../routes/collections/RenameCollectionDialog";
import { AddToListDialog, type AddToListReading } from "../../routes/collections/AddToListDialog";
import type { CollectionImportDestination } from "../../routes/collections/importIntoCollection";

/** A book pending destructive confirmation (Plan 12-05 — BookRow's Remove
 * book trigger is the only setter caller; BookRemoveConfirm consumes it). */
interface BookRemoveTarget {
  id: string;
  title: string;
  chapterCount: number;
  /** Chapter article ids — used to fall back to #/ if the reader is viewing
   * a chapter of the removed book at confirm time. */
  chapterIds: string[];
  /** Issue #245 — collections holding entries that reference this book or
   * one of its chapters, localeCompare-sorted (the disclosure feed). */
  affectedCollections: string[];
  /** Issue #245 — the collections read failed: the dialog must show its
   * couldn't-check line instead of silently omitting the disclosure. */
  collectionsCheckFailed: boolean;
}

interface LibraryViewProps {
  /** The active reading-state view (Plan 14-02 D14-12 — real hash routes). */
  view: LibraryViewName;
  /** Issue #246 — the list shown in place (#/lists/<id>), replacing the
   * sections; undefined on the library's sections. */
  listId?: string;
  /** Issue #15 / #246 — opens the app's import dialog aimed at a list. */
  onImportIntoList?: (destination: CollectionImportDestination) => void;
  /** App-owned view switch (D14-13 — replaceState + direct router update). */
  onSwitchView: (next: LibraryViewName) => void;
  /** True only when this mount followed an in-app navigation (D14-03 —
   * cold loads and reloads keep natural browser focus; threaded from
   * App's hasAppHistory). */
  warmMount: boolean;
  /** Issue #84 (decision #70) — the app-level AddDialog's open state;
   * drives the h1-row trigger's aria-expanded. */
  addOpen: boolean;
  /** Issue #84 (decision #70) — opens the ONE app-level AddDialog (the
   * same session the Highlights header icon opens). */
  onOpenAdd: () => void;
  /** Issue #163 — the quiet-save confirmation ("Saved to your library.",
   * books appending the D12-11 skip sentence) handed over by the
   * app-level AddDialog's unchecked-success landing. Rendered through the
   * notice StatusRegion below; the app shell clears it when the reader
   * leaves the Library destination or reopens the dialog. */
  savedNotice: string | null;
  /** Issue #46 — opens Settings with focus on "Export library bundle" (the
   * Legacy-domain notice's and the #156 back-up reminder's action; never
   * starts an export itself). */
  onOpenExport: () => void;
}

// Plan 14-02 (D14-22) — the switcher links, in order. hrefs stay the
// template constants (same grammar parseHash allows); labels are sentence
// case per the UI-SPEC voice rule. Issue #240 — the views are Unfinished ·
// Finished · All; the retired #/unread and #/in-progress routes redirect to
// Unfinished (routes/legacyHash.ts).
const VIEW_LINKS: ReadonlyArray<{
  view: LibraryViewName;
  href: string;
  label: string;
}> = [
  { view: "unfinished", href: "#/", label: "Unfinished" },
  { view: "finished", href: "#/finished", label: "Finished" },
  { view: "all", href: "#/all", label: "All" },
];

/** Whether a reading in `state` belongs to `view` — the ONE membership
 * rule the list and the switcher counts share. Unfinished is every state
 * but finished; All is every state. */
function inView(view: LibraryViewName, state: ReadingState): boolean {
  if (view === "all") return true;
  if (view === "unfinished") return state !== "finished";
  return state === "finished";
}

// Plan 14-02 (D14-26) — per-view empty-state copy (calm D8-04 voice). All
// keeps the byte-stable D8-04 pair; the previous filtered-empty copy render
// is intentionally superseded (nothing pins that copy — verified by repo
// grep): an empty view is membership-driven, a filtered-out view is not.
const EMPTY_COPY: Record<LibraryViewName, { heading: string; body: string }> = {
  unfinished: {
    heading: "Nothing unfinished",
    body: "Add something new, or revisit a finished reading.",
  },
  all: {
    heading: "Your library is empty",
    // Plan 16-03 (D16-04) — the empty All view routes readers to Add via
    // COPY ONLY: the words point at the header-row button; no second
    // inline button is added (one trigger, one behavior).
    body: "Nothing saved yet. Use the Add to Library button to begin.",
  },
  finished: {
    heading: "Nothing finished yet",
    body: "Read to the end and finished items will collect here.",
  },
};

export function LibraryView({
  view,
  listId,
  onImportIntoList,
  onSwitchView,
  warmMount,
  addOpen,
  onOpenAdd,
  savedNotice,
  onOpenExport,
}: LibraryViewProps) {
  // Plan 14-02 Task 3 — the h1 focus target (tabindex=-1 pattern; text and
  // level byte-stable per D14-25) + the previous-view ref for the
  // view-switch effect below.
  const h1Ref = useRef<HTMLHeadingElement>(null);
  // Rule 1 fix (14-04): a boolean first-run flag is NOT StrictMode-safe —
  // the double-invoked [view] effect's second pass saw firstRun already
  // flipped and focused the h1 on every COLD load (D14-03 violation, real
  // browsers only: jsdom tests never wrap in StrictMode). Compare the
  // PREVIOUS view instead: null = the mount run, view-unchanged = the
  // StrictMode twin — neither announces; only a genuine view change does.
  const lastViewRef = useRef<LibraryViewName | null>(null);
  // Plan 15-03 (D15-11) — the Articles section's rows. Doubles as the
  // restore row-lookup container (constant-template selector, ready-gated
  // below) and the delegated launch-capture surface (onClick below).
  const listRef = useRef<HTMLDivElement>(null);
  // Issue #207 — the Books section (shelf or rows): a second launch surface
  // the restore lookup and the launch capture search alongside the list.
  const shelfRef = useRef<HTMLDivElement>(null);
  // Plan 15-03 (Pitfall 8) — live-values refs so the unmount capture is
  // byte-identical under a StrictMode twin pass. liveContextRef is
  // rewritten EVERY render with the current { view, query, activeTag };
  // lastLaunchedRef holds the article id whose Open-article link launched
  // this visit's departure (null until a launch click — a Highlights
  // round-trip captures null, the §Interaction 8 branch).
  const liveContextRef = useRef<{
    view: LibraryViewName;
    query: string;
    activeTag: string | null;
    shownLimit?: number;
  }>({ view, query: "", activeTag: null });
  const lastLaunchedRef = useRef<string | null>(null);
  // Plan 15-03 (Pitfall 8) — StrictMode separation for the capture below.
  // dev StrictMode simulates an unmount/remount on EVERY mount: effect →
  // cleanup → effect, synchronously in the commit phase. A capture at that
  // simulated cleanup would (a) poison a COLD load (peek turns non-null →
  // the ready gate would restore/focus on a load that never had a prior
  // library — D14-03 violation) and (b) clobber a REAL departure snapshot
  // with fresh-mount values (a new lastLaunchedRef is null — the launched
  // row id would be lost). The simulated cleanup can NEVER see this flag
  // true: it runs before the async Promise.all resolves, and only the
  // load's completion sets it. Real departures (post-ready hashchange
  // swaps) always pass the gate. A pre-ready REAL departure (reader leaves
  // before rows paint) also skips — the previous snapshot stays, which is
  // the last fully-known context (truthful, D15-14).
  const reachedReadyRef = useRef(false);
  // Plan 15-03 (Rule 1 fix — the live-scroll truth) — the departure scroll
  // CANNOT be read from window.scrollY at unmount: every in-page link
  // departure (row open, shell link, brand) navigates to an unmatched
  // fragment, and the browser's synchronous scroll-to-fragment resets
  // scrollY to 0 BEFORE the hashchange handler runs (probed on chromium:
  // ["hashchange:0","scroll:0"]). So this ref tracks the reader's real
  // scroll via a PASSIVE listener (mounted below) and the capture reads
  // the REF. Issue #125 re-probe: the reset scroll EVENT now reliably
  // lands BETWEEN the hashchange and this component's unmount commit (the
  // poisoned 0 reaches the ref before the cleanup reads it), so the
  // tracker freezes at the ACTIVATION offset instead: a capture-phase
  // click on a destination-leaving link snapshots scrollY before the
  // browser's fragment scroll can run, the passive listener ignores
  // events while the lock holds, and the lock releases on a hashchange
  // that stays within the library's list views (brand-link view switch —
  // no unmount, tracking resumes from the post-navigation truth).
  // Modifier-activations (Cmd/Ctrl/Shift/Alt-click) never navigate this
  // tab and never lock. Non-click departures (browser Back from the
  // library) do not fragment-scroll at all; their events keep the ref
  // live too.
  const scrollTopRef = useRef(0);
  const navLockRef = useRef(false);
  // Issue #3 — the ONE library read model. status + snapshot come from the
  // hook (the ONE loading/status machine); the old per-field useState set,
  // the totalsById memo, the [refreshKey] load effect, and the render-body
  // partition loop are deleted — the snapshot module owns the load, the
  // partition (standaloneArticles/chaptersByBook, D12-01), and both folds
  // (latest-location, grapheme totals).
  const { status: loadStatus, snapshot } = useLibrarySnapshot();
  // The loading card (CONTEXT.md) while the library opens — a cold start;
  // later visits start from the session snapshot. Once up it stays its
  // minimum time, and the page reads as still loading under it, so the rows
  // never flicker in beside it.
  const loadingCardShown = useLoadingCard(loadStatus === "loading", "library", true) !== null;
  const status = loadingCardShown && loadStatus === "ready" ? "loading" : loadStatus;
  // Issue #46 — the Legacy-domain notice: host rule × content rule (a pure
  // fold over THIS snapshot — no separate load) × the origin-only dismissal.
  const [legacyNoticeDismissed, setLegacyNoticeDismissed] = useState(isLegacyNoticeDismissed);
  const showLegacyNotice =
    status === "ready" &&
    !legacyNoticeDismissed &&
    onLegacyDomain() &&
    holdsReaderContent(snapshot);
  // Issue #156 — the back-up reminder: due by the origin-only reminder
  // record (growth since the last export, or time) × this visit's "Not now".
  // It waits for #155's persisted state so its wording is settled before the
  // polite region announces it, and stands aside while the Legacy-domain
  // notice — itself an export prompt — shows. It only READS the state
  // (review P6): the request itself follows a save and never comes from
  // here. Re-read when the library changes, since a save may have just
  // been granted persistence.
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void readPersistentStorage().then((value) => {
      if (live) setPersisted(value);
    });
    return () => {
      live = false;
    };
  }, [snapshot]);
  const [backupSnoozed, setBackupSnoozed] = useState(false);
  const backupReminderDue = useMemo(
    () =>
      status === "ready" &&
      persisted !== null &&
      !backupSnoozed &&
      !showLegacyNotice &&
      isBackupReminderDue(backupItemCount(snapshot)),
    [status, persisted, backupSnoozed, showLegacyNotice, snapshot],
  );
  // Issue #241 — the section orders and collapsed sections. The context
  // hydrates from the localStorage mirror on first paint and Dexie on
  // mount; changes write through SettingsContext.update (debounced Dexie
  // save + mirror + bundle travel).
  const { settings, update } = useSettings();
  const booksSort = bookSort(settings);
  const articlesSort = articleSort(settings);
  const collapsed = (section: LibrarySectionId) => isSectionCollapsed(settings, section);
  const toggleSection = (section: LibrarySectionId) =>
    update({ collapsedLibrarySections: toggleSectionCollapsed(settings, section) });
  // Plan 15-03 (D15-13) — filters restore on ALL return paths (view match
  // gates ONLY scroll + row focus). Lazy initializers read the session
  // snapshot ONCE at mount; cold loads (null peek) keep today's defaults.
  const [query, setQuery] = useState(() => peekLibraryContext()?.query ?? "");
  const [activeTag, setActiveTag] = useState<string | null>(
    () => peekLibraryContext()?.activeTag ?? null,
  );
  // The Articles section draws in batches ("Show more"). A new view,
  // search, tag or sort is a new list and starts at one batch; a return
  // visit to the SAME view redraws as many rows as it left with, so the
  // launched row and the restored scroll are there to land on.
  const batch = useListBatch(
    `${view}|${query}|${activeTag ?? ""}|${articlesSort}`,
    (() => {
      const session = peekLibraryContext();
      return session !== null && viewMatches(view, session.view) && session.shownLimit !== undefined
        ? session.shownLimit
        : LIST_BATCH;
    })(),
  );
  // Plan 08-04 — row-level trash trigger state. When non-null, RemoveConfirm
  // is open; the reader confirms or cancels. invalidateLibrarySnapshot()
  // re-derives the list from Dexie after a successful remove. Issue #245 —
  // the target carries the pre-resolved affected-collections names so the
  // dialog's disclosure is pure render (no async inside the alertdialog).
  const [removeTarget, setRemoveTarget] = useState<{
    id: string;
    title: string;
    affectedCollections: string[];
    collectionsCheckFailed: boolean;
  } | null>(null);
  // Plan 17-02 — the captured article row whose metadata the reader is
  // editing (D17-01). Non-null ⇒ EditMetadataDialog is open; onSaved closes
  // it and invalidates the library snapshot (the removeTarget onConfirm
  // precedent) so the list re-derives the row with the effective values.
  const [editTarget, setEditTarget] = useState<CanonicalArticle | null>(null);
  // Issue #221 — the book whose Reading details are open (the book row's
  // details button or the shelf tile's book actions). The same dialog.
  const [editBook, setEditBook] = useState<Book | null>(null);
  // The row button that opened Reading details (focus returns there).
  const [editOpener, setEditOpener] = useState<HTMLElement | null>(null);
  // Plan 12-05 — book-level Remove trigger state. BookRemoveConfirm consumes
  // it (the BookRow onRemove callback below is its sole setter caller).
  const [bookRemoveTarget, setBookRemoveTarget] = useState<BookRemoveTarget | null>(null);
  // Issue #64 — the book whose whole-book Reprocessing dialog is open.
  const [reprocessBook, setReprocessBook] = useState<Book | null>(null);

  // Issue #245 — resolve the affected-collections disclosure BEFORE either
  // destructive dialog opens (ADR 0011: deleting the work explicitly
  // confirms affected collections). Both helpers ask the ONE reference rule
  // (findCollectionsReferencingWork → entryReferencesDeletedWork) that the
  // transactional cleanup runs, so what the dialog names is exactly what
  // the confirm strips. Reads are tiny local IndexedDB queries — the dialog
  // opens within a tick of the trigger; every read failure is contained
  // AND VISIBLE: findCollectionsReferencingWork answers {ok:false} and the
  // flag rides the target so the dialog renders its couldn't-check line
  // (silence would masquerade as "nothing references this work" — the
  // issue #98 honest-failure posture); deletedBookWork falls back to the
  // declared TOC. The destructive writes still fire only inside the
  // dialogs' destructive onClick handlers (Pitfall 8 — untouched).
  //
  // sortedCollectionNames orders the disclosure localeCompare-stable
  // (duplicate names stay — two collections may share a name, and each
  // loses entries).
  const sortedCollectionNames = (affected: Collection[]): string[] =>
    affected.map((collection) => collection.name).sort((a, b) => a.localeCompare(b));
  const openArticleRemoveConfirm = async (id: string, title: string): Promise<void> => {
    const found = await findCollectionsReferencingWork({ kind: "article", articleId: id });
    setRemoveTarget({
      id,
      title,
      affectedCollections: found.ok ? sortedCollectionNames(found.collections) : [],
      collectionsCheckFailed: !found.ok,
    });
  };
  const openBookRemoveConfirm = async (
    book: Pick<Book, "id" | "title" | "readerTitle" | "chapterArticleIds">,
  ): Promise<void> => {
    // The live-truth chapter set (declared TOC ∪ live bookId carriers) —
    // the same shape removeBook deletes, so the disclosure covers chapter
    // entries even under a partial import.
    const deleted = await deletedBookWork(book.id, book.chapterArticleIds);
    const found = await findCollectionsReferencingWork(deleted);
    setBookRemoveTarget({
      id: book.id,
      title: effectiveBookTitle(book),
      chapterCount: book.chapterArticleIds.length,
      chapterIds: book.chapterArticleIds,
      affectedCollections: found.ok ? sortedCollectionNames(found.collections) : [],
      collectionsCheckFailed: !found.ok,
    });
  };
  // Plan 16-03 (D16-03) — the Add dialog's open state moved to the APP
  // shell (issue #84, decision #70 — the dialog is ONE session shared with
  // the Highlights header icon); this view keeps only the h1-row trigger,
  // wired through the addOpen/onOpenAdd props (the settingsOpen pattern).
  // Issue #163 — the quiet-save confirmation lands one tick AFTER the
  // notice arrives (mount or prop change): a live region announces a
  // CHANGE, not content present at its own mount, and the
  // cross-destination landing remounts this whole surface with the notice
  // already in props. The deferred fill guarantees the region exists
  // (idle/empty) before the copy lands in it.
  const [noticeShown, setNoticeShown] = useState(false);
  useEffect(() => {
    if (savedNotice === null) {
      setNoticeShown(false);
      return;
    }
    const t = window.setTimeout(() => setNoticeShown(true), 0);
    return () => window.clearTimeout(t);
  }, [savedNotice]);

  // Plan 15-03 (Pitfall 8) — rewrite EVERY render so the unmount cleanup
  // below always reads the CURRENT context. A StrictMode double render
  // rewrites byte-identical values; the initial value above only exists
  // for the very first render (before any assignment).
  liveContextRef.current = { view, query, activeTag, shownLimit: batch.limit };

  // Plan 14-02 Task 3 (D14-02/D14-25/D14-03) — the library title, set once
  // on mount and CONSTANT across views (the URL carries the view); h1 focus
  // fires only when this mount followed an in-app navigation (warmMount —
  // cold deep-links and reloads keep natural browser focus; D14-08:
  // return-to-library uses this same uniform h1 rule). No cleanup function
  // — focusing twice is idempotent and StrictMode-safe (Pitfall 9).
  //
  // Plan 15-03 (D15-11; UI-SPEC §Interaction 7) — when a session snapshot
  // EXISTS (an in-session return), skip the early warmMount h1 focus and
  // defer the h1-vs-row decision to the ONE ready gate below (rows must
  // paint before the row lookup — Pitfall 4). No snapshot (cold load, or
  // the cold→article→Back edge where the library never mounted this
  // session) → today's warmMount h1 behavior, byte-unchanged.
  useEffect(() => {
    // Issue #246 — a list arrival focuses the list's own heading instead
    // (ListView's autoFocus).
    if (listId !== undefined) return;
    if (warmMount && peekLibraryContext() === null) h1Ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);
  // Issue #243 — the page's title is the Library name, and follows a rename.
  // Set once the name is read (the app shell preloads it, so an in-app
  // arrival already has it).
  const libraryName = useLibraryName();

  // Plan 15-03 (D15-12) — the ONE capture write point, unmount-only ([]),
  // plus the passive scroll tracker that feeds it (see scrollTopRef — the
  // live-ref discipline mirrors useScrollSave's articleRef pattern). Refs
  // hold live values, so re-running against the same mounted instance
  // captures a byte-identical snapshot (Pitfall 8). Gated on reachedReadyRef
  // — see that ref's declaration comment for the StrictMode
  // simulated-unmount discipline. Nothing is persisted; the snapshot is
  // session-scoped in module state only.
  useEffect(() => {
    const onScroll = () => {
      if (navLockRef.current) return; // frozen at the activation offset
      scrollTopRef.current = window.scrollY;
    };
    // Capture phase — BEFORE the browser's default fragment navigation
    // scrolls to the (unmatched) target. The LIST-view hashes below are
    // the ones that keep this instance mounted; every other "#/" hash
    // unmounts the library, so the frozen offset is the capture.
    const onNavActivate = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      const href = target?.getAttribute("href") ?? null;
      if (href === null) return;
      if (
        href !== "#/notebook" &&
        href !== "#/feed" &&
        !href.startsWith("#/article/") &&
        // Issue #207 — the book page leaves the library too.
        !href.startsWith("#/book/")
      ) {
        return;
      }
      navLockRef.current = true;
      scrollTopRef.current = window.scrollY;
    };
    // A hashchange that stays on a list view did NOT unmount this
    // instance (brand-link view switch) — release the lock so tracking
    // resumes from the post-navigation truth.
    // The retired #/unread and #/in-progress (issue #240) still land on a
    // list view (redirected to Unfinished), so they release it too.
    const LIST_HASHES = new Set(["", "#/", "#/unread", "#/in-progress", "#/finished", "#/all"]);
    const onHash = () => {
      const hash = window.location.hash;
      // Issue #246 — a list opens in place: this instance stays mounted.
      if (LIST_HASHES.has(hash) || /^#\/(?:lists|collections)\/[a-z0-9-]+$/.test(hash)) {
        navLockRef.current = false;
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("click", onNavActivate, true);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("click", onNavActivate, true);
      window.removeEventListener("hashchange", onHash);
      if (!reachedReadyRef.current) return; // simulated/pre-ready unmount
      captureLibraryContext({
        ...liveContextRef.current,
        scrollTop: scrollTopRef.current,
        lastArticleId: lastLaunchedRef.current,
      });
    };
  }, []);

  // Plan 15-03 (D15-11..14; UI-SPEC §Interaction 6-9) — the ONE restore
  // decision point, gated on status === "ready" (rows painted — Pitfall 4:
  // an earlier scrollTo would clamp against zero height and the row
  // lookup would run against an unpainted list; T-15-09). [status]-keyed
  // so it fires on the loading→ready transition only — an in-session
  // snapshot invalidation never re-enters "ready" from another value, so a
  // mid-session remove cannot replay a stale restore. Idempotent: a
  // StrictMode double-run re-restores identical values.
  //
  // reachedReadyRef (Issue #3): the load callback that used to set it is
  // gone with the load effect — the ref flips in its own ready-gated
  // effect, a frame later (see there), so the capture cleanup stays gated
  // on "this mount painted a settled list" and the StrictMode simulated
  // unmount still skips — even when the list is ready on the first commit.
  //
  // Ordering (Pitfall 5): scroll FIRST (clamped to the CURRENT list
  // height), THEN focus — never focus an off-screen row.
  //   - view match + launched row found: row-link focus with
  //     preventScroll IFF the row intersects the restored viewport (the
  //     captured scroll stays authoritative); else default focus (the
  //     row scrolls into view).
  //   - view match + null launched row (departure was not an article
  //     open — e.g. a Highlights round-trip): h1 focus with
  //     preventScroll:true so the focus does not reset the just-restored
  //     scroll (§Interaction 8).
  //   - view match + row GONE (removed or filtered out): h1 focus with
  //     DEFAULT scroll (reset-to-top) — the D14-05 fallback and the
  //     truthful D15-14 degrade (the launched row is gone; holding the
  //     old offset over unfamiliar rows would restore something untrue).
  //   - view MISMATCH (D15-14): filters already applied via the lazy
  //     initializers; the fresh warm-arrival default — plain h1 focus,
  //     scroll stays at top. Never restore mismatched scroll.
  //   - null peek (cold load): nothing — natural focus (D14-03).
  //
  // NO live-region announcement (D14-09 — focus landing IS the
  // communication). Row lookup uses the constant-template selector over
  // ids from validated records only (T-15-08) — used as a lookup key,
  // never interpolated into URLs or DOM.
  // reachedReadyRef flips a frame after the list is ready, not in the same
  // effects pass: a mount that starts from the session library snapshot is
  // ready on its FIRST commit, and StrictMode's simulated unmount — which
  // runs straight after that commit's effects — must not capture over the
  // departure context this mount is about to restore.
  useEffect(() => {
    if (status !== "ready") return;
    const frame = requestAnimationFrame(() => {
      reachedReadyRef.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [status]);
  useEffect(() => {
    if (status !== "ready") return;
    // Issue #246 — a list shown in place owns its own arrival focus; the
    // sections' scroll + row restore does not apply to it.
    if (listId !== undefined) return;
    // `session` (not `snapshot`) — the hook's LibrarySnapshot owns the
    // component-level `snapshot` name now; this local is the librarySession
    // departure context.
    const session = peekLibraryContext();
    if (session === null) return; // cold load — natural focus (D14-03)
    if (!viewMatches(view, session.view)) {
      // D15-14 mismatch degrade: fresh reset (h1 default, scroll at top).
      h1Ref.current?.focus();
      return;
    }
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, clampScroll(session.scrollTop, maxScroll));
    if (session.lastArticleId === null) {
      // §Interaction 8 — the restored scroll stays authoritative.
      h1Ref.current?.focus({ preventScroll: true });
      return;
    }
    const rowSelector = `a[href="#/article/${session.lastArticleId}"]`;
    const rowLink =
      listRef.current?.querySelector<HTMLAnchorElement>(rowSelector) ??
      shelfRef.current?.querySelector<HTMLAnchorElement>(rowSelector);
    if (rowLink) {
      const rect = rowLink.getBoundingClientRect();
      const intersectsViewport = rect.bottom > 0 && rect.top < window.innerHeight;
      rowLink.focus({ preventScroll: intersectsViewport });
      restoredRowRef.current = rowSelector;
    } else {
      // Row gone — the truthful degrade (D14-05/D15-14).
      h1Ref.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore-on-ready arrival only; a mid-session view switch must not replay it (the [view] effect owns switches)
  }, [status]);

  // A return starts from the session library snapshot, and the restore
  // above lands on it at once; the fresh read behind it can still find the
  // launched row gone (changed outside this page — another tab). Should the
  // re-read take away the row the restore focused, and focus fall to the
  // page with it, the row-gone degrade applies after all: h1 focus, default
  // scroll. Focus the reader has moved on is never touched.
  const restoredRowRef = useRef<string | null>(null);
  useEffect(() => {
    const rowSelector = restoredRowRef.current;
    if (rowSelector === null) return;
    const rowLink =
      listRef.current?.querySelector(rowSelector) ?? shelfRef.current?.querySelector(rowSelector);
    if (rowLink) return;
    restoredRowRef.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) {
      h1Ref.current?.focus();
    }
  }, [snapshot]);

  // Plan 14-02 Task 3 (D14-15) — the uniform h1 rule at its second trigger
  // point: every view switch announces via h1 focus. LibraryView does NOT
  // remount on view switches (Pitfall 3 — the direct setView path keeps the
  // same component instance), so this MUST be a [view]-keyed effect that
  // skips the mount run (the mount effect above owns it). StrictMode-safe
  // (Pitfall 9): the previous-view comparison treats the double-invoke's
  // second pass as "no change" — no focus, cold loads stay calm (D14-03).
  // focus() is called WITHOUT preventScroll — its default scroll-into-view
  // delivers the reset-to-list-top behavior because the h1 sits at content
  // top (UI-SPEC Interaction 10; no scrollTo choreography). No live-region
  // announcement is added — the focused h1 IS the announcement (D14-09).
  // No cleanup function (idempotent, StrictMode-safe — Pitfall 9).
  useEffect(() => {
    const prev = lastViewRef.current;
    lastViewRef.current = view;
    if (prev === null) return; // the mount run
    if (prev === view) return; // StrictMode twin — same view, not a switch
    // Issue #246 — a list route carries no view of its own; its heading
    // owns the arrival focus (ListView).
    if (listId !== undefined) return;
    h1Ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view switches only
  }, [view]);

  // ── Issue #246 — lists, in place ────────────────────────────────────────
  // The list shown in place resolves from the ONE snapshot. A write in the
  // list view (or a create from the strip) hands back the fresh row; it is
  // shown until the invalidated snapshot catches up (listsWithFresh keeps
  // whichever copy is newer). A deleted list is left out the same way.
  const [freshList, setFreshList] = useState<Collection | null>(null);
  const [goneListId, setGoneListId] = useState<string | null>(null);
  const lists = useMemo(
    () => orderLists(listsWithFresh(snapshot.collections, freshList, goneListId)),
    [snapshot.collections, freshList, goneListId],
  );
  const currentList =
    listId !== undefined ? (lists.find((list) => list.id === listId) ?? null) : null;
  // The page title follows what is showing: the list's name in place, else
  // the Library name.
  useEffect(() => {
    if (currentList !== null) setDocumentTitle(currentList.name);
    else if (libraryName !== undefined) setDocumentTitle(libraryName);
  }, [currentList, libraryName]);
  // The list heading takes focus on an in-app arrival: a chip press (the
  // list changed under this instance) or a warm mount onto a list route.
  const [initialListId] = useState(listId);
  const listAutoFocus = warmMount || listId !== initialListId;
  // Leaving a list for the sections lands focus on the h1 (the view-switch
  // rule above, for the list ↔ sections switch).
  const lastListIdRef = useRef(listId);
  useEffect(() => {
    const prev = lastListIdRef.current;
    lastListIdRef.current = listId;
    if (prev !== undefined && listId === undefined) h1Ref.current?.focus();
  }, [listId]);
  // The strip's "New list" dialog, and the list notices that outlive the
  // list view (a delete lands back on the sections).
  const [newListOpen, setNewListOpen] = useState(false);
  const [listNotice, setListNotice] = useState<string | null>(null);
  useEffect(() => {
    // A notice belongs to the moment it was made: opening a list or
    // switching views retires it (landing back on the sections keeps it —
    // that is where a delete's notice is read).
    if (listId !== undefined) setListNotice(null);
  }, [listId]);
  useEffect(() => setListNotice(null), [view]);
  // Add to list (the rows' ⋯ menus): the reading, while the dialog is open.
  const [addToList, setAddToList] = useState<AddToListReading | null>(null);

  // Issue #3 — render-body aliases over the snapshot (the old per-field
  // state set + totalsById memo + [refreshKey] load effect are deleted;
  // the snapshot module owns the load, the partition, and both folds).
  //   - totalsById — THE grapheme-total fold (one Intl.Segmenter pass per
  //     load, keyed on article id — the 260819-tld lesson, now behind the
  //     module).
  //   - locationsByArticle — THE latest-location fold (max savedAt — D8-10;
  //     readingPosition's latestLocationByArticle applied at load). Issue
  //     #8: the book-state derivations read THIS map too — no consumer
  //     re-folds the raw rows.
  //   - books — Book rows (listBooks fail-quiet routes to [] behind the
  //     module — a books-load failure leaves the standalone library usable).
  //   - allTags — article tags ∪ book tags, localeCompare-sorted (D12-04
  //     chip list; loadAllTags keeps its persisted-rows-only derivation).
  const totalsById = snapshot.totalsByArticleId;
  const locationsByArticle = snapshot.latestLocationByArticleId;
  const books = snapshot.books;
  const allTags = snapshot.tags;
  // Plan 12-05 — the book/article partition (D12-01): articles carrying
  // ingestionMeta.bookId are CHAPTER members (grouped under their Book;
  // never top-level rows); everything else is standalone and renders as
  // today. Chapter rows whose Book record is absent (orphaned by a partial
  // import) do not render — the live-truth cascade in booksStore.removeBook
  // makes orphans unreachable through normal flows.
  const standaloneArticles = snapshot.standaloneArticles;
  const chaptersByBook = snapshot.chaptersByBook;

  // Issue #38 — the per-article "time read here" labels (the card meta
  // line). The whole fold lives in readingStats.ts (deriveLibraryReadingStats
  // + timeReadLabels) — the SAME fold the strip runs, with the
  // under-one-minute suppression and orphan discipline behind the module, so
  // this map carries labels ONLY for articles whose quiet line may render.
  // Recomputes on snapshot identity change only — an invalidation reload
  // keeps the settled map mounted until the fresh snapshot lands
  // (stale-while-revalidate).
  const timeReadByArticleId = useMemo(
    () => timeReadLabels(deriveLibraryReadingStats(snapshot)),
    [snapshot],
  );

  // Plan 14-02 (D14-20/23/24) — per-view membership from the ONE policy
  // module, derived in the SAME render body as the switcher counts below
  // (agreement is structural, never copy-synchronized). Standalone articles
  // via articleReadingState; books via bookReadingState (ONE item per book —
  // chapters never top-level, D12-01/D14-24). The state filter runs BEFORE
  // the query/tag composition (filters narrow WITHIN the selected view).
  const viewArticles =
    view === "all"
      ? standaloneArticles
      : standaloneArticles.filter((a) =>
          inView(
            view,
            articleReadingState(
              locationsByArticle.get(a.id),
              totalsById.get(a.id) ?? 0,
              snapshot.completionByTargetKey.get(
                completionTargetKey({ kind: "article", articleId: a.id }),
              ),
              snapshot.inProgressSecondsByArticleId.get(a.id) ?? 0,
            ),
          ),
        );
  const viewBooks =
    view === "all"
      ? books
      : books.filter(
          // Rule 1 fix (14-04): NEVER pass totalsById.get detached —
          // Map.prototype.get requires its receiver; a bare .get reference
          // throws "called on incompatible receiver undefined" the moment a
          // book row exists (the render crashed with any located book).
          (book) =>
            inView(
              view,
              bookReadingState(
                book,
                locationsByArticle,
                (id) => totalsById.get(id),
                snapshot.completionByTargetKey,
                snapshot.inProgressSecondsByArticleId,
              ),
            ),
        );

  // Plan 14-02 (D14-23/D14-24) — switcher counts fold through countByState
  // (the same policy functions membership uses, in this same render body);
  // All = standalone + book count (one item per book). Computed inline —
  // the fold is cheap against the memoized totalsById map, and the
  // in-render partition arrays are fresh each render anyway.
  const stateCounts = countByState(
    standaloneArticles.map((a) => ({
      id: a.id,
      location: locationsByArticle.get(a.id),
      total: totalsById.get(a.id) ?? 0,
      secondsRead: snapshot.inProgressSecondsByArticleId.get(a.id) ?? 0,
    })),
    books,
    locationsByArticle,
    // Rule 1 fix (14-04): arrow wrapper — same detached-Map.get hazard as
    // viewBooks above (the count fold crashed identically).
    (id) => totalsById.get(id),
    snapshot.completionByTargetKey,
    snapshot.inProgressSecondsByArticleId,
  );
  const allCount = standaloneArticles.length + books.length;
  const viewCount = (v: LibraryViewName): number =>
    v === "all"
      ? allCount
      : v === "unfinished"
        ? stateCounts.unread + stateCounts["in-progress"]
        : stateCounts.finished;

  // The search/tag composition (D8-06 + D8-07) narrows WITHIN the selected
  // view (the state filter already ran above — LIB-09 interplay). Chapter
  // members are partitioned out above (filterLibrary excludes stragglers
  // defensively); searching a chapter title surfaces its book.
  const filter: LibraryFilter = { query, activeTag };
  const chapterTitlesByBook = new Map<string, string[]>();
  for (const [bookId, chapters] of chaptersByBook) {
    chapterTitlesByBook.set(
      bookId,
      chapters.map((c) => c.provenance.title),
    );
  }
  const visibleItems = filterLibrary(viewArticles, filter);
  const visibleBooks = filterBooks(viewBooks, filter, chapterTitlesByBook);
  const clearFilters = () => {
    setQuery("");
    setActiveTag(null);
  };

  // Issue #241 — each section's own order over its filtered readings, and
  // its groups under the Author / Source orders (null otherwise). The
  // Recently-read order consumes the snapshot's ONE latest-location fold;
  // filters upstream preserve relative order, so narrowing never changes
  // the chosen order's shape.
  const opened = { latestLocationByArticleId: locationsByArticle };
  const orderedArticles = orderArticles(visibleItems, articlesSort, opened);
  const orderedBooks = orderBooks(visibleBooks, booksSort, opened);
  const groupedArticles = articleGroups(orderedArticles, articlesSort);
  const groupedBooks = bookGroups(orderedBooks, booksSort);
  // Issue #207 — Covers mode (the per-device default) shows the Books
  // section as the shelf; Rows mode as book rows.
  const showCovers = booksShownAs(settings.booksShownAs) === "covers";
  // Issue #244 — the shelf's cover size step (a device setting).
  const coverSize = shelfCoverSize(settings.shelfCoverSize);

  // Issue #241 — Continue reading: every in-progress reading, most recently
  // read first (the ONE resume-target derivation), whatever the view —
  // narrowed only by the search and tag. Memoized on the snapshot identity,
  // so an invalidation reload keeps the settled entries until the fresh
  // snapshot lands (stale-while-revalidate).
  const inProgress = useMemo(
    () => (status === "ready" ? deriveResumeTargets(snapshot) : []),
    [status, snapshot],
  );
  // Issue #242 — every one of them: no cap, so the section count is the
  // number of cards shown.
  const continueEntries = inProgress.filter((entry) =>
    entry.kind === "article"
      ? filterLibrary([entry.article], filter).length > 0
      : filterBooks([entry.book], filter, chapterTitlesByBook).length > 0,
  );

  // Issue #259 — the ⋯ menus' reading-state writes. Mark finished keeps the
  // place (the row toggle's correction); Mark unread is offered only for a
  // begun reading (in progress or finished — CONTEXT.md "Mark unread"), so
  // each *For helper returns the handler only then. Every write follows up
  // with the ONE invalidation, as the row toggle does.
  const markFinished = async (target: CollectionEntryTarget) => {
    await recordCompletion(target, true, "reader");
    invalidateLibrarySnapshot();
  };
  const articleBegun = (article: CanonicalArticle) =>
    articleReadingState(
      locationsByArticle.get(article.id),
      totalsById.get(article.id) ?? 0,
      snapshot.completionByTargetKey.get(
        completionTargetKey({ kind: "article", articleId: article.id }),
      ),
      snapshot.inProgressSecondsByArticleId.get(article.id) ?? 0,
    ) !== "unread";
  const bookBegun = (book: Book) =>
    bookReadingState(
      book,
      locationsByArticle,
      (id) => totalsById.get(id),
      snapshot.completionByTargetKey,
      snapshot.inProgressSecondsByArticleId,
    ) !== "unread";
  const markArticleUnreadFor = (article: CanonicalArticle) =>
    articleBegun(article)
      ? async () => {
          await markArticleUnread(article.id);
          invalidateLibrarySnapshot();
        }
      : undefined;
  const markBookUnreadFor = (book: Book) =>
    bookBegun(book)
      ? async () => {
          // The opening row is written against the first chapter AS READ
          // (the corrected article when corrections apply).
          const first = orderedLiveChapters(book, chaptersByBook.get(book.id) ?? [])[0];
          await markBookUnread(
            book,
            first === undefined ? undefined : (snapshot.readingArticleById?.get(first.id) ?? first),
          );
          invalidateLibrarySnapshot();
        }
      : undefined;

  // The batched Articles list: draw `batch.limit` rows, then "Show more".
  // Under a grouped order each group keeps its full count in its heading;
  // a group past the limit waits for "Show more".
  const shownArticleCount = Math.min(orderedArticles.length, batch.limit);
  const shownArticleGroups: Array<{
    group: LibraryGroup<CanonicalArticle>;
    shown: CanonicalArticle[];
  }> = [];
  {
    let budget = shownArticleCount;
    for (const group of groupedArticles ?? [{ key: "all", label: "", items: orderedArticles }]) {
      if (budget <= 0) break;
      shownArticleGroups.push({ group, shown: group.items.slice(0, budget) });
      budget -= group.items.length;
    }
  }
  useRevealFocus(batch.revealFrom, batch.revealHandled, (index) => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>(".library-list > li");
    return rows?.[index]?.querySelector<HTMLElement>(".library-card-link") ?? null;
  });

  // Plan 15-03 (D15-11) — the delegated launch capture (see the list ul).
  const recordLaunch = (event: ReactMouseEvent<HTMLElement>) => {
    const anchor = (event.target as HTMLElement).closest('a[href^="#/article/"]');
    if (!anchor) return;
    const m = /^#\/article\/([a-z0-9-]+)$/.exec(anchor.getAttribute("href") ?? "");
    if (m) lastLaunchedRef.current = m[1]!;
  };

  return (
    <main id="main" className="library-main">
      {/* Issue #67 (locked IA, variant A) — the library home reads as: the
          header row (h1 + Add) with the stats line merged into the header
          block → the ONE toolbar band (switcher + search + tags) → the
          library sections (issue #241: Continue reading, Books, Articles).
          Byte-stable
          anchors preserved: main#main, the h1 (its text is the Library
          name since issue #243), the .status live
          region, the row title headings + `#/article/` launch links, and
          the hash-assignment fallbacks below. */}
      <header className="library-header">
        {/* The page heading (SC#1 regression target — Pitfall 8-5).
            Plan 14-02 Task 3: gains ONLY tabIndex={-1} + the focus ref —
            text and level stay stable across ALL views (D14-25). Issue
            #243: its text is the reader's Library name, renamed in place
            from the masthead (LibraryMasthead owns the h1 now).
            Plan 15-02 (OQ1 / UI-SPEC auto-resolution #5): the in-page
            Highlights button (D10-02) is REMOVED — the shell's Highlights
            link (Header nav Primary) is the sole library→highlights entry.
            Plan 16-03 (D16-02/D16-03): the header row gains the Add to
            Library trigger BESIDE the h1 (the old Review-highlights button
            position) — the ONLY way into the focused Add dialog. The
            shell header keeps its fixed links plus the data-driven Read
            destination (three text links when a target exists — D15-08,
            revised by decision #68). The
            trigger mirrors the Header gear-button shape: aria-haspopup
            dialog + an aria-expanded reflection of the open state. */}
        <LibraryMasthead name={libraryName} h1Ref={h1Ref} />
        {/* Issue #246 — the former Collections link left this row: lists
            live in the strip below the masthead. */}
        <div className="library-header-actions">
          <button
            type="button"
            className="btn btn-primary library-add-button"
            onClick={onOpenAdd}
            aria-haspopup="dialog"
            aria-expanded={addOpen}
          >
            Add to Library
          </button>
        </div>
      </header>
      {/* (1) Issue #67 (locked IA, variant A) — the reading-stats line is
          merged INTO the header block: a quiet right-aligned line directly
          under the h1+Add row (no longer a standalone strip between
          sections). Plain text in document order — no heading, no
          destination, no interactive elements (zero new keyboard stops);
          silent at zero visits (no backfill — silence IS the empty state).
          The finished count rides from the SAME countByState fold the view
          switcher uses (D14-23/D14-24 — the "{N} finished." sentence cannot
          disagree with the Finished view's count). Renders null while
          loading/failed — spare chrome, the strip discipline. */}
      <ReadingStatsStrip
        snapshot={snapshot}
        ready={status === "ready"}
        finishedCount={stateCounts.finished}
      />
      {/* Issue #246 (CONTEXT.md "Lists strip") — the lists, under the
          masthead and above the toolbar band. Spare-chrome silence: not
          drawn while loading or while no list exists (the first list is
          made from a reading's "Add to list…"). */}
      {status === "ready" && lists.length > 0 && (
        <ListsStrip lists={lists} currentId={listId} onNewList={() => setNewListOpen(true)} />
      )}
      {/* Issue #46 — the Legacy-domain notice: at the top of Library, after
          the header block (h1 row + stats line) and before the list
          (Library only — never Reader, Highlights or Collections). Dismiss
          moves focus to the h1. */}
      {showLegacyNotice && (
        <LegacyDomainNotice
          onExport={onOpenExport}
          onDismiss={() => {
            dismissLegacyNotice();
            setLegacyNoticeDismissed(true);
            h1Ref.current?.focus();
          }}
        />
      )}
      {/* Issue #156 — the back-up reminder, in the same Library-only slot.
          Its polite region is always mounted (empty until due). "Not now"
          snoozes it and moves focus to the h1, as the Legacy notice does. */}
      <BackupReminder
        due={backupReminderDue}
        persisted={persisted === true}
        onExport={onOpenExport}
        onDismiss={() => {
          snoozeBackupReminder();
          setBackupSnoozed(true);
          h1Ref.current?.focus();
        }}
      />
      {/* Issue #169 — the one-time retired-theme notice (Trans / Bi pride
          moved to Reading Room): same place and register as the
          Legacy-domain notice. Dismiss clears the settings flag (persisted
          with the next save) and moves focus to the h1. */}
      {settings.retiredThemeNotice !== undefined && (
        <RetiredThemeNotice
          retired={settings.retiredThemeNotice}
          onDismiss={() => {
            update({ retiredThemeNotice: undefined });
            h1Ref.current?.focus();
          }}
        />
      )}
      {listId !== undefined ? (
        // Issue #246 — a list in place of the sections (and of the toolbar
        // band, whose view/search/tag govern only the sections). Resolved
        // from the ONE snapshot: while it loads the page's load region
        // speaks; a list that is not there says so calmly with a way back.
        status === "ready" ? (
          currentList !== null ? (
            <ListView
              key={currentList.id}
              collection={currentList}
              snapshot={snapshot}
              libraryStatus={status}
              focusHeadingOnMount={listAutoFocus}
              onCollectionChange={(updated) => {
                if (updated === null) setGoneListId(listId);
                else setFreshList(updated);
              }}
              onDeleted={(name) => {
                setGoneListId(listId);
                invalidateLibrarySnapshot();
                setListNotice(`Deleted “${name}”. Its readings stay in your library.`);
                window.location.hash = "#/";
              }}
              onImportIntoCollection={onImportIntoList}
            />
          ) : (
            <StatusRegion className="list-view-missing">
              <h2>This list doesn&apos;t exist.</h2>
              <p>
                It may have been deleted. <a href="#/">Back to all readings</a>
              </p>
            </StatusRegion>
          )
        ) : null
      ) : (
        <>
          {/* (2) Issue #67 — the ONE toolbar band: the view switcher, search,
          and tag filter grouped in a single bordered container directly
          under the header. The switcher governs the Books and Articles
          sections (D14-22:
          real links — views ARE routes — inside a labeled nav landmark;
          exactly one aria-current="page"); D8-06 search + D8-07 tag filter
          are always mounted (the reader can type/click even before items
          finish loading; the filter runs over whatever items are
          available). */}
          <div className="library-toolbar">
            <nav className="view-switcher" aria-label="Library views">
              {VIEW_LINKS.map(({ view: linkView, href, label }) => (
                <a
                  key={linkView}
                  href={href}
                  aria-current={view === linkView ? "page" : undefined}
                  onClick={(e) => {
                    // Unmodified left clicks only (D14-13): middle/cmd/ctrl/
                    // shift/alt fall through to native fragment navigation
                    // (push + hashchange handled by the existing onHash path).
                    if (
                      e.defaultPrevented ||
                      e.button !== 0 ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey
                    ) {
                      return;
                    }
                    e.preventDefault();
                    onSwitchView(linkView);
                  }}
                >
                  {/* D14-23 — counts live in the accessible names, rendered ONLY
                  at status ready (loading shows bare labels — never a
                  parenthetical zero lie). */}
                  {status === "ready" ? `${label} (${viewCount(linkView)})` : label}
                </a>
              ))}
            </nav>
            <LibrarySearch query={query} onQueryChange={setQuery} />
            <TagFilter tags={allTags} activeTag={activeTag} onSelect={setActiveTag} />
          </div>
          {/* (3) Continue reading (issue #241 — a library section). Mounted
          ONCE per LibraryView lifetime while anything is in progress, on
          every view (its membership never depends on the view — the
          2026-09-08 chrome-stability rule), and re-derived through the
          LibrarySnapshot (Issue #3) — never remounted by key, which was the
          library flash (commit 109fb3d). Silent while loading, failed, or
          with nothing in progress. Its resume links are not recorded as
          launches: a return from one restores scroll with h1 focus. */}
          {inProgress.length > 0 && (
            <LibrarySection
              id="continue-reading"
              title="Continue reading"
              count={continueEntries.length}
              collapsed={collapsed("continue-reading")}
              onToggle={() => toggleSection("continue-reading")}
            >
              {continueEntries.length > 0 ? (
                <ContinueReadingStrip
                  entries={continueEntries}
                  onMarkFinished={(entry) =>
                    markFinished(
                      entry.kind === "article"
                        ? { kind: "article", articleId: entry.article.id }
                        : { kind: "book", bookId: entry.book.id },
                    )
                  }
                  onMarkUnread={(entry) =>
                    // A card is always in progress, so the handler exists.
                    (entry.kind === "article"
                      ? markArticleUnreadFor(entry.article)
                      : markBookUnreadFor(entry.book))?.() ?? Promise.resolve()
                  }
                />
              ) : (
                <SectionFilteredMiss onClear={clearFilters} />
              )}
            </LibrarySection>
          )}
          {/* (4) Books and Articles — drawn only when the view holds some
          (spare-chrome silence); a section whose readings the search or
          tag hides keeps its heading (count 0) and a filtered miss. Group
          headings (Author, Source orders) are h3s, each over its own list,
          with the rows' titles one level below.

          Plan 15-03 (D15-11) — the delegated launch capture: ONE onClick
          per section body records the launched article id into
          lastLaunchedRef (consumed by the unmount capture above); the plain
          anchors still navigate NATIVELY — the handler only records, never
          preventDefaults. The id parses from the constant-template href via
          the parseHash article charset (ids from validated records —
          T-10-02c/T-15-08), used only as the restore lookup key. Book
          chapter links and shelf resume links match the same template (a
          chapter open is a launch too; on return an unexpanded book row
          degrades to h1 — D15-14). */}
          {viewBooks.length > 0 && status === "ready" && (
            <LibrarySection
              id="books"
              title="Books"
              count={orderedBooks.length}
              collapsed={collapsed("books")}
              onToggle={() => toggleSection("books")}
              controls={
                <>
                  <LibrarySortSelect
                    id="library-sort-books"
                    label="Sort books by"
                    options={BOOK_SORT_OPTIONS}
                    sort={booksSort}
                    onSortChange={(next) => update({ bookSort: next })}
                  />
                  {/* Issue #244 — only the shelf has covers to size. */}
                  {showCovers && (
                    <ShelfCoverSizeSlider
                      size={coverSize}
                      onSizeChange={(next) => update({ shelfCoverSize: next })}
                    />
                  )}
                </>
              }
            >
              {orderedBooks.length === 0 ? (
                <SectionFilteredMiss onClear={clearFilters} />
              ) : (
                <div className="library-section-readings" ref={shelfRef} onClick={recordLaunch}>
                  {(groupedBooks ?? [{ key: "all", label: "", items: orderedBooks }]).map(
                    (group) => (
                      <div key={group.key} className="library-group">
                        {groupedBooks !== null && (
                          <h3 className="library-group-heading">
                            <CountedName name={group.label} count={group.items.length} />
                          </h3>
                        )}
                        {showCovers ? (
                          <Shelf
                            books={group.items}
                            headingLevel={groupedBooks !== null ? 4 : 3}
                            coverSize={coverSize}
                            snapshot={snapshot}
                            onReprocess={(book) => setReprocessBook(book)}
                            onEdit={(book, opener) => {
                              setEditOpener(opener);
                              setEditBook(book);
                            }}
                            // Issue #259 — Mark unread while begun.
                            markUnreadFor={markBookUnreadFor}
                            onRemove={(book) => {
                              void openBookRemoveConfirm(book);
                            }}
                            onAddToList={(book) =>
                              setAddToList({
                                target: { kind: "book", bookId: book.id },
                                title: effectiveBookTitle(book),
                              })
                            }
                          />
                        ) : (
                          <ul className="library-list">
                            {group.items.map((book) => (
                              <BookRow
                                key={book.id}
                                book={book}
                                headingLevel={groupedBooks !== null ? 4 : 3}
                                chapters={chaptersByBook.get(book.id) ?? []}
                                snapshot={snapshot}
                                onReprocess={() => setReprocessBook(book)}
                                // Issue #245 — the disclosure resolves BEFORE the
                                // dialog opens (openBookRemoveConfirm, the
                                // live-truth chapter set); the write still fires
                                // only inside the dialog's destructive onClick
                                // (Pitfall 8).
                                onRemove={() => {
                                  void openBookRemoveConfirm(book);
                                }}
                                // Issue #221 — the book's Reading details.
                                onEdit={(opener) => {
                                  setEditOpener(opener);
                                  setEditBook(book);
                                }}
                                // Issue #259 — Mark unread while begun.
                                onMarkUnread={markBookUnreadFor(book)}
                                // Issue #246 — Add to list… for the whole book.
                                onAddToList={() =>
                                  setAddToList({
                                    target: { kind: "book", bookId: book.id },
                                    title: effectiveBookTitle(book),
                                  })
                                }
                              />
                            ))}
                          </ul>
                        )}
                      </div>
                    ),
                  )}
                </div>
              )}
            </LibrarySection>
          )}
          {viewArticles.length > 0 && status === "ready" && (
            <LibrarySection
              id="articles"
              title="Articles"
              count={orderedArticles.length}
              collapsed={collapsed("articles")}
              onToggle={() => toggleSection("articles")}
              controls={
                <LibrarySortSelect
                  id="library-sort-articles"
                  label="Sort articles by"
                  options={ARTICLE_SORT_OPTIONS}
                  sort={articlesSort}
                  onSortChange={(next) => update({ articleSort: next })}
                />
              }
            >
              {orderedArticles.length === 0 ? (
                <SectionFilteredMiss onClear={clearFilters} />
              ) : (
                <>
                  <div className="library-section-readings" ref={listRef} onClick={recordLaunch}>
                    {shownArticleGroups.map(({ group, shown }) => (
                      <div key={group.key} className="library-group">
                        {groupedArticles !== null && (
                          <h3 className="library-group-heading">
                            <CountedName name={group.label} count={group.items.length} />
                          </h3>
                        )}
                        <ul className="library-list">
                          {shown.map((article) => (
                            <LibraryRow
                              key={article.id}
                              article={article}
                              headingLevel={groupedArticles !== null ? 4 : 3}
                              location={locationsByArticle.get(article.id)}
                              completion={snapshot.completionByTargetKey.get(
                                completionTargetKey({ kind: "article", articleId: article.id }),
                              )}
                              total={totalsById.get(article.id) ?? 0}
                              timeReadLabel={timeReadByArticleId.get(article.id)}
                              estimatedReadingTime={estimatedReadingTimeLabel(
                                totalsById.get(article.id) ?? 0,
                              )}
                              highlightCount={snapshot.highlightCountByArticleId.get(article.id)}
                              onReadingStateChange={async (read) => {
                                await recordCompletion(
                                  { kind: "article", articleId: article.id },
                                  read,
                                  "reader",
                                );
                                invalidateLibrarySnapshot();
                              }}
                              // Issue #259 — Mark unread in the row's ⋯ menu
                              // while the reading is begun.
                              onMarkUnread={markArticleUnreadFor(article)}
                              // Issue #245 — the disclosure resolves BEFORE the
                              // dialog opens (openArticleRemoveConfirm); the
                              // write still fires only inside the dialog's
                              // destructive onClick (Pitfall 8). Plan 17-02
                              // (D17-09) — the dialog names the ONE effective
                              // title.
                              onRemove={() => {
                                void openArticleRemoveConfirm(article.id, effectiveTitle(article));
                              }}
                              // Issue #246 — Add to list… for the whole article.
                              onAddToList={() =>
                                setAddToList({
                                  target: { kind: "article", articleId: article.id },
                                  title: effectiveTitle(article),
                                })
                              }
                              // Plan 17-02 (D17-01) — the edit affordance is
                              // gated to Dexie-persisted rows ONLY (bundled
                              // Sample rows have nowhere to persist an
                              // override — OQ1 resolved via gate).
                              onEdit={
                                article.ingestionMeta !== undefined
                                  ? (opener) => {
                                      setEditOpener(opener);
                                      setEditTarget(article);
                                    }
                                  : undefined
                              }
                            />
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                  <ShowMoreButton
                    className="library-show-more"
                    remaining={orderedArticles.length - shownArticleCount}
                    onShowMore={batch.showMore}
                  />
                </>
              )}
            </LibrarySection>
          )}
          {viewArticles.length === 0 && viewBooks.length === 0 && status === "ready" && (
            // Plan 14-02 (D14-26) — per-view empty states keyed on VIEW
            // MEMBERSHIP, not filtered visibility: a view whose membership is
            // zero shows its own calm copy (All keeps the byte-stable D8-04
            // pair). A view whose search/tag hides everything keeps its
            // sections and their filtered misses instead — filtered-out is not
            // an empty view. The copy renders through the ONE StatusRegion
            // primitive (issue #98 — the no-content state announces politely);
            // its per-surface CSS strips the shared card chrome so it stays
            // page copy on the shared 1100px measure.
            <StatusRegion className="library-empty">
              {/* An empty library reads as empty on every view that shows
              everything it could — the Unfinished landing included. */}
              <h2>{EMPTY_COPY[allCount === 0 ? "all" : view].heading}</h2>
              <p>{EMPTY_COPY[allCount === 0 ? "all" : view].body}</p>
            </StatusRegion>
          )}
        </>
      )}
      {/* Plan 16-03 (D16-03, Pitfall 7) — the re-homed library-load status
          region: byte-stable classes and aria contract (now via the ONE
          StatusRegion primitive, issue #98), copy honestly named for the
          surface it reports on (issue #96): the LIBRARY's load says
          "Opening your library…" / "Couldn't open your library." — the
          article route keeps its own byte-stable "Opening article…"
          copies. Direct child of main following the list region. */}
      <StatusRegion>
        {status === "error" && (
          <>
            <h2>Couldn&apos;t open your library.</h2>
            <p>
              Your library could not be loaded. Reload the page to try again; if it still fails,
              check that this browser can use local storage.
            </p>
          </>
        )}
      </StatusRegion>
      {/* Issue #163 — the quiet-save confirmation: the add form's unchecked
          success closes onto THIS region (the ONE StatusRegion primitive,
          always mounted, polite + atomic), so the save is announced even
          though the dialog that saved is already gone — a live region
          inside the closing <dialog> could not announce (display:none on
          close). Copy arrives from the app shell (savedNotice); the shell
          retires it when the reader leaves the Library destination or
          reopens the dialog. Distinct from the load region above (its copy
          names the LIBRARY's load, issue #96); the deferred noticeShown
          fill guarantees the announcement is a genuine content change. */}
      {/* The open's one announcement, made when the loading card appears
          (a quick open announces nothing — the rows are the news). */}
      <LoadingAnnouncement text={loadingCardShown ? "Opening your library…" : null} />
      {loadingCardShown && <LoadingCard text="Opening your library…" />}
      <StatusRegion className="library-add-notice">
        {savedNotice !== null && noticeShown && <p>{savedNotice}</p>}
      </StatusRegion>
      {/* Issue #246 — list outcomes that land back on the sections (a
          deleted list, a new list made from the strip). */}
      <StatusRegion className="library-list-notice">
        {listNotice !== null && <p>{listNotice}</p>}
      </StatusRegion>
      {/* Quick 260908-nk2 — during the initial load the page is short enough
          (header row, switcher, search, tag filter, empty list) that this
          aside sat INSIDE the viewport and the feedback link flashed on
          screen until the rows loaded and pushed it below the fold — a
          flash of wrong content. The gate mounts the aside only after the
          load settles (ready OR error — a failed load may be exactly when a
          reader wants to file an issue); an invalidation re-load
          (remove/add/edit) never returns status to "loading", so the aside
          never unmounts/remounts on refreshes. Markup is byte-stable — only
          mount timing changes. */}
      {status !== "loading" && (
        <aside className="project-feedback" aria-label="Project feedback">
          <p>
            Help shape Keepbook.{" "}
            <a
              href="https://github.com/thelemina418/lem-reader/issues/new?template=feature-request.yml&title=%5BFeedback%5D%3A%20"
              target="_blank"
              rel="noreferrer"
              aria-label="Share feedback on GitHub (opens in a new tab)"
            >
              Share feedback<span className="visually-hidden"> on GitHub (opens in a new tab)</span>
            </a>
          </p>
        </aside>
      )}
      {/* Plan 08-04 — row-level trash → cascade-remove confirmation (LIB-02).
          D8-13: the destructive onClick calls dexieLibrarySource.remove(id)
          which atomically removes the article + highlights + notes + location
          in one Dexie transaction (Phase 7 Plan 07-06). On confirm, invalidate
          the library snapshot (Issue #3) to re-trigger the load and navigate
          to #/ if the reader was viewing the removed article (the hash router
          handles the unknown-article-id case gracefully by falling back to
          the list). */}
      <RemoveConfirm
        open={removeTarget !== null}
        articleId={removeTarget?.id ?? ""}
        articleTitle={removeTarget?.title ?? ""}
        affectedCollectionNames={removeTarget?.affectedCollections ?? []}
        collectionsCheckFailed={removeTarget?.collectionsCheckFailed ?? false}
        onConfirm={() => {
          const removedId = removeTarget?.id;
          setRemoveTarget(null);
          invalidateLibrarySnapshot();
          // If the reader was viewing the removed article, fall back to the
          // library list. The hash router's parseHash handles #/ gracefully.
          if (removedId !== undefined && window.location.hash === `#/article/${removedId}`) {
            window.location.hash = "#/";
          }
        }}
        onCancel={() => setRemoveTarget(null)}
      />
      {/* Plan 17-02 — the reader-owned metadata edit dialog (D17-01..D17-04).
          open mirrors editTarget; the dialog's Save handler owns the ONE
          override write on the articles table (Pitfall 8). onSaved closes the
          dialog and invalidates the library snapshot so the row re-derives
          with the effective values (the removeTarget onConfirm precedent);
          every calm close path (Cancel, Esc) routes through onCancel. */}
      <ReadingDetailsDialog
        open={editTarget !== null || editBook !== null}
        article={editTarget}
        book={editBook}
        opener={editOpener}
        sourceTools
        onSaved={() => {
          setEditTarget(null);
          setEditBook(null);
          invalidateLibrarySnapshot();
        }}
        onCancel={() => {
          setEditTarget(null);
          setEditBook(null);
        }}
      />
      {/* Issue #64 — whole-book Reprocessing (spec #66 story 59). Apply is
          the dialog's only write; onSaved closes it and re-derives the list. */}
      <ReprocessBookDialog
        open={reprocessBook !== null}
        book={reprocessBook}
        onSaved={() => {
          setReprocessBook(null);
          invalidateLibrarySnapshot();
        }}
        onCancel={() => setReprocessBook(null)}
      />
      {/* Plan 12-05 — book-level cascade-remove confirmation. The Proceed
          onClick inside BookRemoveConfirm is the SOLE executable
          booksStore.removeBook call site (Pitfall 8 isolation); on confirm,
          invalidate the library snapshot so the list re-derives from Dexie,
          and fall back to #/ if the reader was viewing one of the removed
          book's chapters (the hash router handles the unknown-article-id
          fallback). */}
      <BookRemoveConfirm
        open={bookRemoveTarget !== null}
        bookId={bookRemoveTarget?.id ?? ""}
        bookTitle={bookRemoveTarget?.title ?? ""}
        chapterCount={bookRemoveTarget?.chapterCount ?? 0}
        affectedCollectionNames={bookRemoveTarget?.affectedCollections ?? []}
        collectionsCheckFailed={bookRemoveTarget?.collectionsCheckFailed ?? false}
        onConfirm={() => {
          const removedChapterIds = bookRemoveTarget?.chapterIds ?? [];
          setBookRemoveTarget(null);
          invalidateLibrarySnapshot();
          if (removedChapterIds.some((id) => window.location.hash === `#/article/${id}`)) {
            window.location.hash = "#/";
          }
        }}
        onCancel={() => setBookRemoveTarget(null)}
      />
      {/* Issue #246 — Add to list (the rows' ⋯ menus) and the strip's New
          list. A new list opens in place. */}
      <AddToListDialog
        open={addToList !== null}
        reading={addToList}
        onClose={() => setAddToList(null)}
      />
      <RenameCollectionDialog
        open={newListOpen}
        mode="create"
        collection={null}
        onSaved={(created) => {
          setNewListOpen(false);
          setFreshList(created);
          invalidateLibrarySnapshot();
          window.location.hash = `#/lists/${created.id}`;
        }}
        onCancel={() => setNewListOpen(false)}
      />
      {/* Issue #84 (decision #70) — the AddDialog moved to the app shell
          (ONE session shared with the Highlights header icon); the h1-row
          Add trigger above opens it through the addOpen/onOpenAdd props.
          The librarySession capture/restore seam above is structurally
          unaffected (D15-11..14) — do NOT touch it. */}
    </main>
  );
}
