// src/routes/collections/AddToListDialog.tsx
// Issue #246 — "Add to list": one small dialog, reachable from wherever a
// reading appears (an article row's ⋯ menu, a book's ⋯ menu, and the
// reader bar). It lists every list (GLOSSARY "List"; stored as Collection
// rows) with a checkbox — checked means the list already holds this
// reading — and toggling a box adds or removes the reading at once, said
// politely in the dialog's own status line. "New list…" names a new list
// and adds the reading to it in one step; with no list yet, that field is
// the dialog's first control (the first list is born here).
//
// What an entry references follows ADR 0011: the host passes the target —
// a whole article, a whole book, or the chapter being read — and the entry
// points at it; nothing is copied. Removing unticks every entry for exactly
// that target (the store's one target-equality rule); a whole book and one
// of its chapters are different targets, so unticking one leaves the other.
//
// Reads are the lists query alone (listCollections — tiny rows, no library
// load); every landed write broadcasts invalidateLibrarySnapshot() so the
// library's lists strip and any open list view re-derive.
//
// The five-part dialog grammar (RenameCollectionDialog / RemoveConfirm):
// showModal on open, the preventDefault cancel + scrim routing, the
// in-flight dismissal gate, and focus back to the opener on close (the ⋯
// button or the reader-bar button — OverflowMenu.choose puts focus there
// before the dialog opens).
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { StatusRegion } from "../../ui/StatusRegion";
import { BusyButton } from "../../ui/BusyButton";
import {
  addCollectionEntry,
  createCollection,
  listCollections,
  removeCollectionEntry,
  sameCollectionTarget,
} from "../../persistence/collectionsStore";
import type { Collection, CollectionEntryTarget } from "../../content/schema";
import { invalidateLibrarySnapshot } from "../../ingestion/library/librarySnapshotBus";
import { listHolds, orderLists } from "./lists";

/** The reading being added: what the entries reference, and its title. */
export interface AddToListReading {
  target: CollectionEntryTarget;
  title: string;
}

interface AddToListDialogProps {
  open: boolean;
  /** The reading (null while closed). */
  reading: AddToListReading | null;
  /** Done, Esc, or a scrim press. */
  onClose: () => void;
}

type LoadState = "loading" | "ready" | "error";

export function AddToListDialog({ open, reading, onClose }: AddToListDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const ids = useId();
  const nameId = `${ids}-name`;
  const [load, setLoad] = useState<LoadState>("loading");
  const [lists, setLists] = useState<Collection[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  // One write at a time: every control waits while a write runs (a list
  // put is a few milliseconds; no reader-visible queue).
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  pendingRef.current = pending;
  const [naming, setNaming] = useState(false);
  const [nameValue, setNameValue] = useState("");
  const nameInputRef = useRef<HTMLInputElement>(null);
  const newListButtonRef = useRef<HTMLButtonElement>(null);
  // Focus lands once per open, after the lists have loaded.
  const focusPendingRef = useRef(false);

  const reload = async (isCurrent: () => boolean = () => true): Promise<Collection[] | null> => {
    const result = await listCollections();
    if (!isCurrent()) return null;
    if (!result.ok) {
      setLoad("error");
      return null;
    }
    const ordered = orderLists(result.collections);
    setLists(ordered);
    setLoad("ready");
    return ordered;
  };

  // Mirror `open` onto the <dialog>; each open starts fresh.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal();
      setMessage(null);
      setPending(false);
      setNameValue("");
      setNaming(false);
      setLoad("loading");
      focusPendingRef.current = true;
      // Until the lists arrive, the dialog itself holds focus (inside the
      // modal, never the inert page behind it).
      dlg.focus();
      let current = true;
      void reload(() => current).then((loaded) => {
        if (loaded !== null && loaded.length === 0) setNaming(true);
      });
      return () => {
        current = false;
      };
    } else if (!open && dlg.open) {
      dlg.close();
    }
    return undefined;
  }, [open]);

  // The first focus of an open: the first checkbox, or — with no list yet —
  // the new list's name field; on a failed read, Done.
  useEffect(() => {
    if (!focusPendingRef.current || load === "loading") return;
    const dlg = ref.current;
    if (!dlg) return;
    focusPendingRef.current = false;
    const first =
      (naming ? nameInputRef.current : null) ??
      dlg.querySelector<HTMLElement>('input[type="checkbox"]') ??
      dlg.querySelector<HTMLElement>(".add-to-list-done");
    first?.focus();
  }, [load, naming, lists]);

  // Focus follows the name field as it opens, and returns to "New list…"
  // when it closes without a create.
  const namingFocusRef = useRef<"field" | "button" | null>(null);
  useEffect(() => {
    if (namingFocusRef.current === "field") nameInputRef.current?.focus();
    if (namingFocusRef.current === "button") newListButtonRef.current?.focus();
    namingFocusRef.current = null;
  }, [naming]);

  // After a create the field closes; land focus on the new list's box so
  // the reader sees (and can undo) what happened.
  const createdFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (createdFocusRef.current === null) return;
    const box = ref.current?.querySelector<HTMLInputElement>(
      `input[data-list-id="${createdFocusRef.current}"]`,
    );
    createdFocusRef.current = null;
    box?.focus();
  }, [lists]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      triggerRef.current?.focus();
    };
    const handleCancel = (e: Event) => {
      e.preventDefault(); // the open-prop mirror owns every close path
      if (pendingRef.current) return;
      onClose();
    };
    const handleScrim = (e: MouseEvent) => {
      if (e.target !== dlg) return;
      if (pendingRef.current) return;
      onClose();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("cancel", handleCancel);
    dlg.addEventListener("click", handleScrim);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("cancel", handleCancel);
      dlg.removeEventListener("click", handleScrim);
    };
  }, [onClose]);

  const replaceList = (updated: Collection) =>
    setLists((current) => current.map((list) => (list.id === updated.id ? updated : list)));

  /** Add the reading to `list`. Refusals are calm outcomes; a storage
   * failure says so and leaves the box as it was. */
  async function addTo(list: Collection, target: CollectionEntryTarget, title: string) {
    const result = await addCollectionEntry(list.id, target);
    switch (result.outcome) {
      case "added":
        replaceList(result.collection);
        invalidateLibrarySnapshot();
        setMessage(`Added “${title}” to ${list.name}.`);
        return;
      case "duplicate":
        // Another tab got there first: the reading is in the list already.
        await reload();
        setMessage(`“${title}” is already in ${list.name}.`);
        return;
      case "collection-missing":
        await reload();
        setMessage(`${list.name} no longer exists.`);
        return;
      case "missing-target":
        setMessage(`“${title}” is no longer in your library.`);
        return;
      case "invalid-target":
        setMessage(`Couldn't add “${title}” to a list.`);
        return;
    }
  }

  /** Remove every entry for exactly this target from `list`. */
  async function removeFrom(list: Collection, target: CollectionEntryTarget, title: string) {
    let latest: Collection | null = null;
    for (const entry of list.entries.filter((e) => sameCollectionTarget(e.target, target))) {
      const result = await removeCollectionEntry(list.id, entry.id);
      if (result.outcome === "removed") latest = result.collection;
      if (result.outcome === "collection-missing") {
        await reload();
        setMessage(`${list.name} no longer exists.`);
        return;
      }
    }
    if (latest !== null) {
      replaceList(latest);
      invalidateLibrarySnapshot();
    } else {
      await reload();
    }
    setMessage(`Removed “${title}” from ${list.name}. It stays in your library.`);
  }

  async function toggle(list: Collection, checked: boolean) {
    if (!reading || pendingRef.current) return;
    setPending(true);
    try {
      if (checked) await addTo(list, reading.target, reading.title);
      else await removeFrom(list, reading.target, reading.title);
    } catch {
      setMessage(
        checked
          ? `Couldn't add “${reading.title}” to ${list.name}. Try again.`
          : `Couldn't remove “${reading.title}” from ${list.name}. Try again.`,
      );
    } finally {
      setPending(false);
    }
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = nameValue.trim();
    if (!reading || pendingRef.current || name.length === 0) return;
    setPending(true);
    let created: Collection | null = null;
    try {
      created = await createCollection(name);
      const result = await addCollectionEntry(created.id, reading.target);
      const landed = result.outcome === "added" ? result.collection : created;
      createdFocusRef.current = landed.id;
      setLists((current) => orderLists([...current, landed]));
      invalidateLibrarySnapshot();
      setNameValue("");
      setNaming(false);
      setMessage(
        result.outcome === "added"
          ? `Created ${landed.name} and added “${reading.title}”.`
          : `Created ${landed.name}, but couldn't add “${reading.title}” to it.`,
      );
    } catch {
      if (created !== null) {
        // The list landed; only the add failed.
        createdFocusRef.current = created.id;
        setLists((current) => orderLists([...current, created!]));
        invalidateLibrarySnapshot();
        setNaming(false);
        setMessage(`Created ${created.name}, but couldn't add “${reading.title}” to it.`);
      } else {
        // Nothing landed: the typed name stays for a retry.
        setMessage("Couldn't create the list. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  const title = reading?.title ?? "";

  return (
    <dialog
      ref={ref}
      className="add-to-list"
      aria-labelledby={`${ids}-heading`}
      aria-describedby={`${ids}-reading`}
      tabIndex={-1}
    >
      <div className="add-to-list-inner">
        <h2 id={`${ids}-heading`}>Add to list</h2>
        <p id={`${ids}-reading`} className="add-to-list-reading">
          “{title}”
        </p>
        {load === "loading" && <p className="add-to-list-state">Opening your lists…</p>}
        {load === "error" && (
          <p className="add-to-list-state">Couldn&apos;t open your lists. Close and try again.</p>
        )}
        {load === "ready" && lists.length > 0 && reading !== null && (
          <fieldset className="add-to-list-lists">
            <legend className="visually-hidden">Lists</legend>
            <ul>
              {lists.map((list) => {
                const boxId = `${ids}-list-${list.id}`;
                return (
                  <li key={list.id}>
                    <input
                      id={boxId}
                      type="checkbox"
                      data-list-id={list.id}
                      checked={listHolds(list, reading.target)}
                      // aria-disabled, not disabled: a disabled control
                      // drops keyboard focus, and the reader toggling
                      // with Space must stay on the box. toggle() ignores
                      // presses while a write is pending.
                      aria-disabled={pending || undefined}
                      onChange={(event) => void toggle(list, event.currentTarget.checked)}
                    />
                    <label htmlFor={boxId}>{list.name}</label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}
        {load === "ready" &&
          (naming ? (
            <form className="add-to-list-new" onSubmit={(event) => void handleCreate(event)}>
              <label htmlFor={nameId}>
                {lists.length === 0 ? "Name your first list" : "New list"}
              </label>
              <div className="add-to-list-new-controls">
                <input
                  ref={nameInputRef}
                  id={nameId}
                  type="text"
                  autoComplete="off"
                  placeholder="Essays to reread, …"
                  value={nameValue}
                  readOnly={pending}
                  onChange={(event) => setNameValue(event.target.value)}
                  onKeyDown={(event) => {
                    // Escape closes the field, not the whole dialog — when
                    // there are lists to fall back on.
                    if (event.key === "Escape" && lists.length > 0) {
                      event.preventDefault();
                      event.stopPropagation();
                      namingFocusRef.current = "button";
                      setNaming(false);
                    }
                  }}
                />
                <BusyButton
                  type="submit"
                  busy={pending}
                  className="btn btn-primary"
                  disabled={nameValue.trim().length === 0}
                >
                  Create and add
                </BusyButton>
              </div>
            </form>
          ) : (
            <button
              ref={newListButtonRef}
              type="button"
              className="btn btn-quiet add-to-list-new-button"
              disabled={pending}
              onClick={() => {
                namingFocusRef.current = "field";
                setNaming(true);
              }}
            >
              New list…
            </button>
          ))}
        <StatusRegion className="add-to-list-status">
          {message !== null && <p>{message}</p>}
        </StatusRegion>
        <div className="dialog-actions add-to-list-actions">
          <button
            type="button"
            className="btn btn-quiet add-to-list-done"
            disabled={pending}
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}
