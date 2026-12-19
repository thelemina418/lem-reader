// src/routes/collections/ListView.tsx
// Issue #246 — one list (GLOSSARY "List"; stored as a Collection) shown IN
// PLACE on the library page (#/lists/<id>): LibraryView renders this in
// place of its sections, under the masthead and the lists strip, and hands
// it the list resolved from the library's ONE settled snapshot — so opening
// a list never loads the library a second time. The list's own actions
// live here: continue in order, reorder, remove an entry, mark finished,
// add readings, import into the list, rename, and delete.
//
// (Formerly CollectionDetailView, the #/collections/<id> page, issue #242;
// the arrangement rules below are unchanged.)
//
// Locked shapes rendered here:
//   - The h2 IS the list name (the library name keeps the page's h1); it
//     takes focus on an in-app arrival — the focused heading announces the
//     list.
//   - The entries render as an ORDERED list — the list marker is the
//     order; no separate numbering control exists.
//   - Entry rows resolve through the ONE collectionEntryHref derivation
//     (the BookRow resume-chapter pointer for books); a row whose target
//     is absent from the library renders honestly UNLINKED ("No longer in
//     your library") — never a dead link, never a silent omission.
//   - Membership outcomes announce through the view's ONE StatusRegion.
//
// Issue #243 — membership editing (issue #246 — in the library row's
// family: each entry row shows the quiet mark-finished check and one ⋯
// menu, the shared OverflowMenu the library rows use):
//   - Each entry's ⋯ menu carries Move up / Move down / Remove from list —
//     ordinary buttons that work identically by pointer AND keyboard (drag
//     is deliberately NOT offered — it cannot be the only method, and
//     buttons are the one method both inputs share, with the position in
//     the accessible name as the orientation feedback).
//   - Boundary honesty: the first row's menu has no Move up and the last
//     row's no Move down (an unavailable move is absent, not offered).
//   - The move/remove writes go through the store seam's ONE transaction
//     (moveCollectionEntry / removeCollectionEntry) — list-row-only writes
//     (ADR 0011): editing the arrangement can never touch a reading,
//     position, highlight, note, or completion row.
//   - Focus after a MOVE follows the moved entry's ⋯ button (the menu's
//     choose() put it there; the keyed row reorder can drop it, so the
//     handoff re-lands it); focus after a REMOVE hands off to the neighbor
//     row's TITLE LINK (never a destructive control), else the previous
//     row, else — the list just emptied — the stable Add affordance.
//
// Issue #15 — "Import into list…" in the list's ⋯ menu opens the app's ONE
// ordinary import dialog aimed at this list. The landed outcome comes back
// here: this view owns the status announcement and the focus handoff to the
// new entry. A NEW save waits for the invalidated library snapshot before
// it is shown, so the fresh row never flashes the "No longer in your
// library" honesty line it does not deserve.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusRegion } from "../../ui/StatusRegion";
import { captureRowNeighbors, connectedNeighbor, type RowNeighbors } from "../../ui/rowNeighbors";
import type { LibrarySnapshot } from "../../ingestion/library/librarySnapshot";
import type { LibrarySnapshotStatus } from "../../ingestion/library/useLibrarySnapshot";
import {
  CollectionCorruptError,
  getCollection,
  moveCollectionEntry,
  removeCollectionEntry,
} from "../../persistence/collectionsStore";
import type {
  MoveCollectionEntryOutcome,
  RemoveCollectionEntryOutcome,
} from "../../persistence/collectionsStore";
import { entryLookupFromSnapshot, resolveCollectionEntry } from "./collectionEntries";
import type { CollectionEntryLookup } from "./collectionEntries";
import type { Collection, CollectionEntry } from "../../content/schema";
import { collectionProgress, type EntryCompletionInputs } from "../../content/completion";
// Issue #246 — the shared-completion write + the ONE invalidation broadcast:
// the correction persists the target's record and every collection
// referencing the target re-derives through the snapshot.
import { recordCompletion } from "../../persistence/completionsStore";
import { invalidateLibrarySnapshot } from "../../ingestion/library/librarySnapshotBus";
import { ReadingStateButton } from "../../ingestion/library/ReadingStateButton";
import { SourceBadge } from "../../ingestion/library/SourceBadge";
import { OverflowMenu } from "../../ui/OverflowMenu";
import { CheckIcon, EditIcon } from "../../ui/icons";
// Issue #247 — the remembered active entry (navigation context — ADR 0011,
// never a second saved position) and the ONE Continue selection algebra.
import {
  getCollectionActiveEntry,
  setCollectionActiveEntry,
} from "../../persistence/collectionActiveEntriesStore";
import { continueCollectionTarget, entryResolverFrom } from "./continueCollection";
import { collectionContextSuffix } from "../../reader/readerHistory";
import { useNavigationIntent } from "../../reader/useNavigationIntent";
import { AddReadingDialog } from "./AddReadingDialog";
import { RenameCollectionDialog } from "./RenameCollectionDialog";
import { DeleteCollectionConfirm } from "./DeleteCollectionConfirm";
import { collectionImportAnnouncement } from "./collectionImportCopy";
import type { CollectionImportDestination, LandedCollectionImport } from "./importIntoCollection";

interface ListViewProps {
  /** The list, resolved by LibraryView from its ONE snapshot (or the fresh
   * row a write just returned, until the snapshot catches up). */
  collection: Collection;
  /** The library's ONE settled snapshot — titles, book resume pointers,
   * completion, and the add-picker's rows all read it. */
  snapshot: LibrarySnapshot;
  libraryStatus: LibrarySnapshotStatus;
  /** Focus the list heading on mount (an in-app arrival). */
  focusHeadingOnMount: boolean;
  /** A write landed (the fresh row), or the list is gone (null). The
   * caller shows the fresh row until its snapshot catches up. */
  onCollectionChange: (updated: Collection | null) => void;
  /** The list was deleted (the write has landed). */
  onDeleted: (name: string) => void;
  /** Issue #15 — opens the app's import dialog aimed at this list. */
  onImportIntoCollection?: (destination: CollectionImportDestination) => void;
}

export function ListView({
  collection,
  snapshot,
  libraryStatus,
  focusHeadingOnMount,
  onCollectionChange,
  onDeleted,
  onImportIntoCollection,
}: ListViewProps) {
  const collectionId = collection.id;
  // Swap in a landed write's row and tell every surface (the strip's
  // counts, other mounted readers) to re-derive.
  const setCollection = useCallback(
    (updated: Collection) => {
      onCollectionChange(updated);
      invalidateLibrarySnapshot();
    },
    [onCollectionChange],
  );

  /** Re-read the row after the store says this view's copy is stale
   * (another tab edited or removed the list). */
  const reload = async (): Promise<void> => {
    try {
      const loaded = await getCollection(collectionId);
      onCollectionChange(loaded);
    } catch {
      setAnnouncement("Couldn't refresh this list. Reload the page to try again.");
    }
  };

  // Issue #247 — the REMEMBERED active entry (navigation context — ADR
  // 0011, never a second saved position). Loaded once per collection mount
  // (and after the mount-load settles); the Continue selection re-derives
  // from the CURRENT row + snapshot AT PRESS TIME, so a memory completed or
  // removed elsewhere is filtered by the algebra, not by this effect.
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getCollectionActiveEntry(collectionId).then((record) => {
      if (!cancelled) setActiveEntryId(record?.entryId ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [collectionId]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  // Focus ONCE per mount (the view is keyed by list id): the focused
  // heading announces the list. Later re-renders (adds, renames) must not
  // steal focus mid-task.
  useEffect(() => {
    if (focusHeadingOnMount) headingRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);

  // The lookup the ONE entry derivation consumes (pure maps over the ONE
  // snapshot — no re-fold, the BookRow input discipline).
  const lookup = useMemo<CollectionEntryLookup>(
    () => entryLookupFromSnapshot(snapshot),
    [snapshot],
  );

  /** The ONE correction write (issue #246): persists the shared record
   * (source "reader"), fires the ONE invalidation broadcast (the snapshot
   * re-derives every collection referencing the target), and announces the
   * landed outcome. Storage failures REJECT into the control's honest
   * error line (the optimistic label reverts — never a success lie). The
   * canonical location store is untouched: the correction moves nothing. */
  async function handleCompletionToggle(
    entry: CollectionEntry,
    rowTitle: string,
    read: boolean,
  ): Promise<void> {
    await recordCompletion(entry.target, read, "reader");
    invalidateLibrarySnapshot();
    setAnnouncement(read ? `Marked “${rowTitle}” finished.` : `Marked “${rowTitle}” unfinished.`);
  }

  // ── Add-dialog state ───────────────────────────────────────────────────
  const [addOpen, setAddOpen] = useState(false);

  // ── Membership-editing state (issue #243) ─────────────────────────────
  // The ONE polite register for membership outcomes (moves, removals,
  // failures) — the same region the load states use (it pre-exists, so
  // the announcement is heard; idle it collapses via :empty).
  // Issue #15 — an import announcement is several lines (the outcome, then
  // any visible-limit notes), so the register holds one or more lines.
  const [announcement, setAnnouncement] = useState<string | readonly string[] | null>(null);
  // The in-flight register: while ONE membership write runs, every row's
  // edit controls are disabled (a calm, serial editing session — a
  // collection put is a few milliseconds; no reader-visible queueing).
  const [editPending, setEditPending] = useState(false);
  // The post-commit focus handoff. A move re-lands focus on the moved
  // entry's ⋯ button (the keyed row reorder moves its <li>, which can drop
  // focus to the body). Removal hands to the captured neighbor's title
  // link. Set after the write lands; consumed by the effect BELOW once
  // React commits the reorder (effects run after the DOM update — never a
  // race against the keyed row swap).
  type FocusHandoff =
    | { kind: "move"; entryId: string }
    | { kind: "removed" }
    | { kind: "imported"; entryId: string }
    | { kind: "retry"; trigger: HTMLButtonElement };
  const [focusHandoff, setFocusHandoff] = useState<FocusHandoff | null>(null);
  // The removal focus handoff (the ReviewView removedRowNeighborsRef
  // shape, via the SHARED captureRowNeighbors helper): the neighbor rows
  // captured BEFORE the write — the keyed <li>s survive the state swap,
  // so a neighbor is still connected after the removal re-render lands.
  const removedNeighborsRef = useRef<RowNeighbors>({ after: null, before: null });
  // The stable add affordance — the focus fallback when the removal
  // empties the collection (the honest empty state's invitation).
  const addButtonRef = useRef<HTMLButtonElement>(null);

  /** The removal handoff target: the neighbor's TITLE — the reading the
   * reader is now oriented on — never a destructive control (an accidental
   * Enter must not remove the next entry). Unlinked neighbors carry
   * tabIndex=-1 on their honesty line so the handoff lands uniformly.
   * Refs-only body → stable across renders (the effect consumes it). */
  const focusNearRemovedEntry = useCallback((): void => {
    const neighbor = connectedNeighbor(removedNeighborsRef.current);
    removedNeighborsRef.current = { after: null, before: null };
    const target = neighbor?.querySelector<HTMLElement>(
      "a.collection-entry-link, .collection-entry-unavailable",
    );
    if (target) {
      target.focus();
      return;
    }
    addButtonRef.current?.focus();
  }, []);

  // Consume the handoff AFTER the commit. The move branch lands on the
  // moved entry's ⋯ button — the same control the reader pressed through,
  // so a second Enter reopens the menu for the next step of travel.
  useEffect(() => {
    if (focusHandoff === null) return;
    if (focusHandoff.kind === "move") {
      document
        .querySelector<HTMLButtonElement>(
          `li.collection-entry[data-entry-id="${focusHandoff.entryId}"] .collection-entry-more-toggle`,
        )
        ?.focus();
    } else if (focusHandoff.kind === "removed") {
      focusNearRemovedEntry();
    } else if (focusHandoff.kind === "imported") {
      // Issue #15 — the newly imported entry: its title link (or, when the
      // library could not be read, its honest unlinked line).
      document
        .querySelector<HTMLElement>(
          `li.collection-entry[data-entry-id="${focusHandoff.entryId}"] :is(a.collection-entry-link, .collection-entry-unavailable)`,
        )
        ?.focus();
    } else {
      const { trigger } = focusHandoff;
      // Disabling the pressed control can blur it to body. Restore only
      // that lost focus, never a reader's deliberate move elsewhere.
      if (document.activeElement === document.body && trigger.isConnected && !trigger.disabled) {
        trigger.focus();
      }
    }
    setFocusHandoff(null);
  }, [focusHandoff, focusNearRemovedEntry]);

  /** One membership write, shared by both controls: runs the seam call,
   * swaps the collection in ONLY on a landed write (issue #98 — never a
   * success lie), announces the outcome, and re-syncs the view when the
   * store says the view's copy is stale (another tab edited the same
   * collection). Storage failures announce the honest error and leave
   * the persisted row — and this view's copy of it — untouched (AC:
   * "save failures leave valid persisted state intact"). Returns the
   * outcome (null on a storage failure) so the caller can act on a
   * LANDED removal only — the focus handoff must not fire for a failed
   * or stale-path write. The store's discriminated unions pass through
   * INTACT — callers compare typed outcomes, never strings. */
  async function runMembershipEdit(
    write: () => Promise<MoveCollectionEntryOutcome | RemoveCollectionEntryOutcome>,
    announceMoved: (collection: Collection) => string,
    failureCopy: string,
  ): Promise<MoveCollectionEntryOutcome | RemoveCollectionEntryOutcome | null> {
    if (editPending) return null;
    const trigger = document.activeElement;
    let landed = false;
    setEditPending(true);
    try {
      const result = await write();
      if (result.outcome === "moved" || result.outcome === "removed") {
        landed = true;
        setCollection(result.collection);
        setAnnouncement(announceMoved(result.collection));
      } else if (result.outcome === "no-move") {
        // The boundary moves are absent at the edges, so this path is
        // defensive — honesty still: a calm already-there line, and
        // NO write (the seam never bumped updatedAt for it).
        setAnnouncement("That reading is already at that position.");
      } else {
        // The view's copy is stale (another tab removed the collection or
        // the entry). Re-read the store — the reload routes an absent
        // collection to the honest missing state.
        setAnnouncement("This list changed in another tab. Refreshing.");
        await reload();
      }
      return result;
    } catch (e) {
      // Two honest failures with different next steps (the AC's "calm next
      // step"): a T-242a corrupt row can NEVER succeed on retry — the calm
      // step is reloading (the reload routes the unparseable row to the
      // honest missing state) — while a storage failure keeps the retry
      // loop honest. Neither claims a write that did not land.
      if (e instanceof CollectionCorruptError) {
        setAnnouncement("This list's data couldn't be read. Reload the page.");
      } else {
        setAnnouncement(failureCopy);
      }
      return null;
    } finally {
      setEditPending(false);
      if (!landed && trigger instanceof HTMLButtonElement) {
        setFocusHandoff({ kind: "retry", trigger });
      }
    }
  }

  function handleMove(entry: CollectionEntry, toIndex: number): void {
    const before = collection;
    if (editPending) return;
    const title = resolveCollectionEntry(entry, lookup).title ?? "this reading";
    const direction = toIndex < before.entries.findIndex((e) => e.id === entry.id) ? "up" : "down";
    void runMembershipEdit(
      () => moveCollectionEntry(before.id, entry.id, toIndex),
      (updated) => {
        const index = Math.max(
          0,
          updated.entries.findIndex((e) => e.id === entry.id),
        );
        return `Moved ${direction} — “${title}” is now position ${index + 1} of ${updated.entries.length}.`;
      },
      `Couldn't move “${title}”. Try again.`,
    ).then((result) => {
      // Only a LANDED move hands focus (see the FocusHandoff effect): the
      // keyed reorder can drop focus from the moved entry's ⋯ button.
      if (result?.outcome === "moved") {
        setFocusHandoff({ kind: "move", entryId: entry.id });
      }
    });
  }

  function handleRemove(entry: CollectionEntry, trigger: HTMLButtonElement): void {
    const before = collection;
    if (editPending) return;
    const title = resolveCollectionEntry(entry, lookup).title ?? "this reading";
    // Capture the neighbor rows BEFORE the write (the shared helper — the
    // ReviewView shape): the keyed <li> elements survive the state swap,
    // so a neighbor stays connected for the focus handoff after the
    // removal re-render.
    removedNeighborsRef.current = captureRowNeighbors(trigger, "li.collection-entry");
    void runMembershipEdit(
      () => removeCollectionEntry(before.id, entry.id),
      () => `Removed “${title}” from this list. It stays in your library.`,
      `Couldn't remove “${title}”. Try again.`,
    ).then((result) => {
      // The focus handoff fires for a LANDED removal only — a failed or
      // stale-path write keeps the pressed control (retry stays put).
      if (result?.outcome === "removed") setFocusHandoff({ kind: "removed" });
    });
  }

  // ── Import into collection (issue #15) ────────────────────────────────
  // A landed import waits here until the library snapshot can show it: a
  // NEW save is shown once the invalidated snapshot lands (or resolves the
  // target already); an existing reading is resolvable at once. A library
  // read failure shows it anyway (the page's own error line explains it).
  type PendingImport = { outcome: LandedCollectionImport; snapshotAtLanding: typeof snapshot };
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  // The snapshot CURRENT when the import lands (a live mirror, rewritten
  // every render — the dialog session may span other snapshot reloads).
  const liveSnapshotRef = useRef(snapshot);
  liveSnapshotRef.current = snapshot;
  // The collection this mount currently shows: the app-level dialog can
  // outlive a hash change (browser Back mid-import), so a landing for the
  // collection the import was opened from is dropped on any other page.
  const liveCollectionIdRef = useRef(collectionId);
  liveCollectionIdRef.current = collectionId;
  useEffect(() => {
    if (pendingImport === null) return;
    const { outcome } = pendingImport;
    if (outcome.outcome === "added") {
      const entry = outcome.collection.entries.find((e) => e.id === outcome.entryId);
      const showable =
        !outcome.saved ||
        libraryStatus === "error" ||
        snapshot !== pendingImport.snapshotAtLanding ||
        (entry !== undefined && resolveCollectionEntry(entry, lookup).href !== null);
      if (!showable) return;
      setCollection(outcome.collection);
      setFocusHandoff({ kind: "imported", entryId: outcome.entryId });
    }
    setAnnouncement(collectionImportAnnouncement(outcome, collection.name));
    setPendingImport(null);
  }, [pendingImport, collection, snapshot, lookup, libraryStatus, setCollection]);

  function handleOpenImport(): void {
    if (!onImportIntoCollection) return;
    const openedFor = collection.id;
    onImportIntoCollection({
      collectionId: openedFor,
      collectionName: collection.name,
      onImported: (outcome) => {
        if (liveCollectionIdRef.current !== openedFor) return;
        setPendingImport({ outcome, snapshotAtLanding: liveSnapshotRef.current });
      },
    });
  }

  // The memo keeps the array identity stable across announcement re-renders
  // (the progress useMemo below lists it — the exhaustive-deps rule).
  const entries = useMemo(() => collection.entries, [collection]);
  // Spec #68 / #71 — the chapter picker offers the chapters as READ.
  const readingStandalone = useMemo(
    () => snapshot.standaloneArticles.map((a) => snapshot.readingArticleById?.get(a.id) ?? a),
    [snapshot],
  );

  // ── Shared completion (issue #246) ────────────────────────────────────
  // The progress metric is finished ENTRIES over total entries (the AC's
  // only collection-progress definition — never length-, time-, or
  // page-weighted), computed through the ONE shared algebra
  // (content/completion.ts) with the same snapshot folds the row
  // resolutions render from — the line and the rows cannot disagree.
  const completionInputs = useMemo<EntryCompletionInputs>(
    () => ({
      completionByKey: lookup.completionByKey,
      latestLocationByArticleId: lookup.latestLocationByArticleId,
      textLengthOf: lookup.textLengthOf,
      chapterArticleIdsOf: (bookId) => lookup.booksById.get(bookId)?.chapterArticleIds ?? [],
    }),
    [lookup],
  );
  const progress = useMemo(
    () => collectionProgress(entries, completionInputs),
    [entries, completionInputs],
  );

  // ── Continue collection (issue #247) ──────────────────────────────────
  // The ONE entry resolver over the settled snapshot (rows, progress line,
  // and Continue can never disagree about finished/openable), and the
  // selection re-derived from the CURRENT entries + the remembered active
  // entry. The button reads it AT PRESS TIME — reordering, membership
  // edits, shared completion, and reading elsewhere are all absorbed.
  const resolveEntry = useMemo(() => entryResolverFrom(lookup), [lookup]);
  const planComplete =
    entries.length > 0 && progress.total > 0 && progress.finished === progress.total;

  /** The Continue press: re-derive at press time, remember the target entry
   * (navigation context — ADR 0011, never a passage position), then navigate
   * to its resolved route (the established whole-work/chapter resume rules)
   * carrying the /col/<collectionId>/<entryId> context. Non-navigation
   * outcomes announce through the page's ONE StatusRegion (completion,
   * blocked). A failed memory write STILL navigates — the lost memory
   * degrades to Continue's first-unfinished fallback, never blocks
   * reading. */
  const beginNavigation = useNavigationIntent();
  async function handleContinue(): Promise<void> {
    if (editPending) return;
    const isCurrent = beginNavigation();
    // Re-derive from a FRESH row at press time (a stale view must not
    // navigate into an arrangement that no longer exists); the snapshot
    // folds are the settled broadcast state.
    let currentEntries = entries;
    try {
      const fresh = await getCollection(collectionId);
      if (!isCurrent()) return;
      if (fresh === null) {
        onCollectionChange(null);
        return;
      }
      if (fresh.updatedAt !== collection.updatedAt) onCollectionChange(fresh);
      currentEntries = fresh.entries;
    } catch {
      // The fresh read failing keeps the mounted row's entries — the
      // snapshot folds still filter unopenable/finished targets.
    }
    if (!isCurrent()) return;
    const target = continueCollectionTarget(currentEntries, activeEntryId, resolveEntry);
    if (target.kind === "resume" || target.kind === "first") {
      const routeContext = { collectionId: collectionId, entryId: target.entry.id };
      setActiveEntryId(target.entry.id);
      try {
        await setCollectionActiveEntry(routeContext.collectionId, target.entry.id);
      } catch {
        // The lost memory degrades to the first-unfinished fallback next
        // time; navigation proceeds.
      }
      if (isCurrent()) {
        window.location.hash = `${target.href}${collectionContextSuffix(routeContext)}`;
      }
      return;
    }
    if (target.kind === "complete") {
      setAnnouncement(
        `You’ve finished this list — ${target.finished} of ${target.total} readings done.`,
      );
      return;
    }
    if (target.kind === "blocked") {
      const resolution = resolveEntry(target.entry);
      setAnnouncement(
        resolution.title !== null
          ? `“${resolution.title}” is no longer in your library, so there is nothing open to continue.`
          : "The next unfinished reading is no longer in your library.",
      );
      return;
    }
    // empty — the button is hidden for empty collections; defensive honesty.
    setAnnouncement("No readings in this list yet.");
  }

  // ── Rename + delete (issue #246 — the list's own actions, in place) ──
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  return (
    <section className="list-view" aria-labelledby="list-view-heading">
      {/* Issue #246 — the list's own head in the masthead's voice: the name
          as the heading, a quiet pencil to rename it (the masthead's Rename
          library glyph), and one ⋯ menu for the less frequent actions. */}
      <div className="list-view-head">
        <h2 id="list-view-heading" ref={headingRef} tabIndex={-1}>
          {collection.name}
        </h2>
        <button
          type="button"
          className="btn btn-icon list-rename-button"
          onClick={() => setRenameOpen(true)}
          aria-haspopup="dialog"
          aria-label="Rename list"
          title="Rename list"
        >
          <EditIcon />
        </button>
        <OverflowMenu
          label={`List actions for ${collection.name}`}
          className="list-view-more"
          triggerClassName="list-view-more-toggle"
        >
          {({ choose }) => (
            <>
              {/* Issue #15 — bring something new straight into this list
                  (the ordinary import flow, aimed here). */}
              {onImportIntoCollection !== undefined && (
                <li>
                  <button
                    type="button"
                    className="btn overflow-menu-item collection-import-button"
                    aria-haspopup="dialog"
                    onClick={() => choose(handleOpenImport)}
                  >
                    Import into list…
                  </button>
                </li>
              )}
              {/* The deleteCollection write is grep-isolated inside
                  DeleteCollectionConfirm (Pitfall 8). choose() returns
                  focus to the ⋯ button first, so the confirm restores
                  focus to a control that still exists. */}
              <li>
                <button
                  type="button"
                  className="btn overflow-menu-item overflow-menu-item-destructive list-delete-button"
                  aria-haspopup="dialog"
                  onClick={() => choose(() => setDeleteOpen(true))}
                >
                  Delete list
                </button>
              </li>
            </>
          )}
        </OverflowMenu>
      </div>
      <StatusRegion>
        {announcement !== null &&
          (typeof announcement === "string" ? [announcement] : announcement).map((line, i) => (
            <p key={i}>{line}</p>
          ))}
      </StatusRegion>
      {libraryStatus === "ready" ? (
        <>
          {/* Keep ONE opener mounted as the first add changes the list
              from empty to populated, so dialog close can restore focus. */}
          <div className="collection-entries-head">
            <div className="collection-entries-heading">
              <h3 id="collection-entries-heading">Readings in order</h3>
              {/* Issue #246 — the collection's completion progress: finished
                  entries over total entries, resolved through the ONE entry
                  derivation (the same truth the row marks render). */}
              <p className="collection-progress">
                {progress.finished} of {progress.total} finished
              </p>
            </div>
            <div className="collection-add-actions">
              {/* Issue #247 — the Continue control: the list's ONE primary
                  action (the resume rules re-derive at press time). A
                  COMPLETED list shows completion instead of silently
                  restarting; an EMPTY list shows neither — the no-content
                  state below is its answer (distinct outcomes, #247 AC). */}
              {entries.length > 0 ? (
                planComplete ? (
                  <p className="collection-complete">You’ve finished this list.</p>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary collection-continue-button"
                    aria-label="Continue this list"
                    onClick={() => void handleContinue()}
                  >
                    Continue
                  </button>
                )
              ) : null}
              <button
                type="button"
                ref={addButtonRef}
                className="btn btn-quiet collection-add-button"
                onClick={() => setAddOpen(true)}
                aria-haspopup="dialog"
              >
                Add readings
              </button>
            </div>
          </div>
          {entries.length === 0 ? (
            /* No-content state — the stable Add affordance above invites
               the collection's first reading. */
            <StatusRegion className="collections-empty">
              <h3>No readings in this list yet.</h3>
              <p>Add an article or a book to start the order.</p>
            </StatusRegion>
          ) : (
            <div className="list-view-entries">
              <ol className="collection-entries" aria-labelledby="collection-entries-heading">
                {entries.map((entry, i) => {
                  // The ONE resolution — title, kind line, link, author,
                  // and the shared finished truth derive together (issues
                  // #244/#246; chapter entries carry their parent work/book
                  // in the kind line, stale destinations their own honesty
                  // line).
                  const { href, title, kindLine, finished, author, sourceArticle } =
                    resolveCollectionEntry(entry, lookup);
                  // The accessible-name title: entries whose target left
                  // the library still deserve a named control.
                  const rowTitle = title ?? "this reading";
                  const position = `position ${i + 1} of ${entries.length}`;
                  return (
                    <li
                      key={entry.id}
                      className="library-row collection-entry"
                      data-entry-id={entry.id}
                    >
                      {/* Issue #246 — the library row's anatomy (LibraryRow):
                          the title over ONE quiet metaline, the action
                          cluster on the inline end. The ordered list's
                          marker (a quiet counter) is the order. */}
                      <article>
                        <div className="library-row-main collection-entry-main">
                          <h4>
                            {href !== null ? (
                              <a
                                className="library-card-link collection-entry-link"
                                href={`${href}${collectionContextSuffix({
                                  collectionId: collection.id,
                                  entryId: entry.id,
                                })}`}
                                onClick={() => {
                                  // Issue #247 — opening a row IS reading
                                  // within the list: remember the entry
                                  // (navigation context — ADR 0011, never a
                                  // passage position). Fire-and-forget: a
                                  // failed write degrades Continue to its
                                  // first-unfinished fallback.
                                  void setCollectionActiveEntry(collection.id, entry.id).catch(
                                    () => {},
                                  );
                                }}
                              >
                                {title ?? "Untitled"}
                              </a>
                            ) : (
                              // tabIndex=-1 — the removal focus handoff's
                              // honest neighbor target (focusable when
                              // handed focus, out of the Tab order
                              // otherwise).
                              <span className="collection-entry-unavailable" tabIndex={-1}>
                                {title ?? "No longer in your library"}
                              </span>
                            )}
                          </h4>
                          {/* The library row's metaline: author, then the
                              source badge for a whole article (its kind
                              needs no word — the library rows say none),
                              else the honest kind line (Book, the chapter's
                              parent work/book, or the stale-target line). */}
                          <div className="library-card-meta">
                            {href !== null && author && (
                              <p className="meta library-row-author">{author}</p>
                            )}
                            {href !== null && sourceArticle ? (
                              <SourceBadge article={sourceArticle} />
                            ) : (
                              <p className="meta collection-entry-kind">{kindLine}</p>
                            )}
                          </div>
                          {/* Issue #246 — the shared completion mark: the
                              library rows' quiet "Finished" pill on finished
                              rows; unfinished rows stay silent here (their
                              check's name says the action). */}
                          {finished && (
                            <p className="meta finished-mark collection-entry-finished">
                              <CheckIcon />
                              Finished
                            </p>
                          )}
                        </div>
                        <div className="library-row-actions collection-entry-actions">
                          {/* Issue #246 — the explicit finished/unfinished
                              correction (THE ONE shared record — the
                              correction propagates to every list
                              referencing the target by construction), as
                              the library row's quiet check. Linked rows
                              only: a target absent from the library has
                              nothing to correct. */}
                          {href !== null && (
                            <ReadingStateButton
                              labels={{ mark: "Mark finished", unmark: "Mark unfinished" }}
                              title={rowTitle}
                              isRead={finished}
                              onChange={(read) => handleCompletionToggle(entry, rowTitle, read)}
                            />
                          )}
                          {/* The per-entry membership actions (issue #243)
                              behind one ⋯: each name starts with its visible
                              words (label-in-name — the reading-state
                              check's "Mark finished: <title>" shape), then
                              the entry title AND its position
                              (the orientation feedback, in the ONE name the
                              screen reader speaks). A move the boundary
                              rules out is absent. */}
                          <OverflowMenu
                            label={`More actions for ${rowTitle}`}
                            className="library-row-more"
                            triggerClassName="library-row-more-toggle collection-entry-more-toggle"
                            menuClassName="library-row-more-list"
                          >
                            {({ choose }) => (
                              <>
                                {i > 0 && (
                                  <li>
                                    <button
                                      type="button"
                                      className="btn overflow-menu-item collection-entry-move"
                                      disabled={editPending}
                                      aria-label={`Move up: ${rowTitle}, ${position}`}
                                      onClick={() => choose(() => handleMove(entry, i - 1))}
                                    >
                                      Move up
                                    </button>
                                  </li>
                                )}
                                {i < entries.length - 1 && (
                                  <li>
                                    <button
                                      type="button"
                                      className="btn overflow-menu-item collection-entry-move"
                                      disabled={editPending}
                                      aria-label={`Move down: ${rowTitle}, ${position}`}
                                      onClick={() => choose(() => handleMove(entry, i + 1))}
                                    >
                                      Move down
                                    </button>
                                  </li>
                                )}
                                <li>
                                  <button
                                    type="button"
                                    className="btn overflow-menu-item overflow-menu-item-destructive collection-entry-remove"
                                    disabled={editPending}
                                    aria-label={`Remove from list: ${rowTitle}`}
                                    onClick={() =>
                                      choose((trigger) => handleRemove(entry, trigger))
                                    }
                                  >
                                    Remove from list
                                  </button>
                                </li>
                              </>
                            )}
                          </OverflowMenu>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
          <AddReadingDialog
            open={addOpen}
            collection={collection}
            articles={readingStandalone}
            books={snapshot.books}
            chaptersByBook={snapshot.chaptersByBook}
            onOutcome={(outcome) => {
              if (outcome.outcome === "added") setCollection(outcome.collection);
            }}
            onCancel={() => setAddOpen(false)}
          />
        </>
      ) : null}
      <RenameCollectionDialog
        open={renameOpen}
        collection={renameOpen ? collection : null}
        onSaved={(updated) => {
          setRenameOpen(false);
          setCollection(updated);
          setAnnouncement(`Renamed to “${updated.name}”.`);
        }}
        onCancel={() => setRenameOpen(false)}
      />
      <DeleteCollectionConfirm
        open={deleteOpen}
        collection={deleteOpen ? collection : null}
        onConfirm={() => {
          setDeleteOpen(false);
          onDeleted(collection.name);
        }}
        onCancel={() => setDeleteOpen(false)}
      />
    </section>
  );
}
