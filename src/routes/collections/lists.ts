// src/routes/collections/lists.ts
// Issue #246 — the small pure helpers every list surface shares (the lists
// strip, the in-place list view, and the Add to list dialog). A list
// (GLOSSARY "List") is stored as a Collection row; these helpers never
// read storage.
import type { Collection, CollectionEntryTarget } from "../../content/schema";
import { sameCollectionTarget } from "../../persistence/collectionsStore";

/**
 * The order lists are shown in, everywhere: oldest first, so a new list
 * joins at the end and nothing already on screen moves. (The store lists
 * most-recently-updated first; following that order here would shuffle the
 * strip every time an entry moved — the opposite of a stable place.) Ties
 * fall back to the name, then the id, so the order is total.
 */
export function orderLists(lists: readonly Collection[]): Collection[] {
  return [...lists].sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * The lists to show while a write's fresh row is newer than the settled
 * snapshot's copy: the snapshot's lists with `fresh` swapped in (or added,
 * for a list the snapshot has not seen yet), and `goneId` left out. The
 * snapshot catches up on its next load; whichever copy has the later
 * `updatedAt` wins, so a stale write never shadows a newer reload.
 */
export function listsWithFresh(
  lists: readonly Collection[],
  fresh: Collection | null,
  goneId: string | null,
): Collection[] {
  const kept = lists.filter((list) => list.id !== goneId);
  if (fresh === null || fresh.id === goneId) return kept;
  const at = kept.findIndex((list) => list.id === fresh.id);
  if (at === -1) return [...kept, fresh];
  const current = kept[at]!;
  if (current.updatedAt > fresh.updatedAt) return kept;
  const next = kept.slice();
  next[at] = fresh;
  return next;
}

/** Whether `list` already holds an entry for exactly this target (the
 * store's one target-equality rule). */
export function listHolds(list: Collection, target: CollectionEntryTarget): boolean {
  return list.entries.some((entry) => sameCollectionTarget(entry.target, target));
}

/** "1 reading" / "3 readings" — the lists strip's count. */
export function readingCount(n: number): string {
  return `${n} ${n === 1 ? "reading" : "readings"}`;
}
