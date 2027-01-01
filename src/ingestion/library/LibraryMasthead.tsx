// src/ingestion/library/LibraryMasthead.tsx
// Issue #243 (CONTEXT.md "Library name") — the library page's masthead: the
// h1 names the reader's library ("My library" until they choose a name), and
// a quiet pencil beside it renames it in place.
//
// Interaction (in place, never a dialog):
//   - "Rename library" swaps the h1 for a field labelled "Library name",
//     prefilled and selected, with Save and Cancel.
//   - Enter saves, Escape cancels; either way focus returns to the pencil.
//   - Trimmed; blank resets to the default; the field stops at the cap and
//     says so beside it.
//   - The outcome is announced through a visually-hidden StatusRegion
//     (always mounted — the issue #98 rule); the h1 itself visibly changes.
// The h1 keeps the page's focus-landing contract (tabIndex -1 + the ref the
// view focuses on arrival and on view switches). While the field is open
// the h1 is not rendered, so those focus calls no-op instead of stealing
// focus from the reader's typing.
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { DEFAULT_LIBRARY_NAME, LIBRARY_NAME_MAX_LENGTH } from "../../content/schema";
import { EditIcon } from "../../ui/icons";
import { StatusRegion } from "../../ui/StatusRegion";
import { renameLibrary } from "./libraryName";

interface LibraryMastheadProps {
  /** The name to show; undefined while the first read is in flight (the
   * h1 holds its place empty rather than flash the default). */
  name: string | undefined;
  /** The page's focus-landing ref (LibraryView's h1Ref). */
  h1Ref: RefObject<HTMLHeadingElement | null>;
}

export function LibraryMasthead({ name, h1Ref }: LibraryMastheadProps) {
  const ids = useId();
  const inputId = `${ids}-input`;
  const hintId = `${ids}-hint`;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  // Set when the field closes, so focus lands on the pencil after React has
  // put it back in the DOM.
  const returnFocusRef = useRef(false);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);

  const open = () => {
    setDraft(name ?? DEFAULT_LIBRARY_NAME);
    setAnnouncement("");
    setEditing(true);
  };

  const close = () => {
    returnFocusRef.current = true;
    setEditing(false);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const shown = await renameLibrary(draft);
      setAnnouncement(
        shown === DEFAULT_LIBRARY_NAME && draft.trim() === ""
          ? `Library name reset to ${DEFAULT_LIBRARY_NAME}.`
          : `Library renamed to ${shown}.`,
      );
      close();
    } catch {
      // Storage refused the write: the old name stays, the field stays open
      // with what the reader typed, and the failure is said out loud.
      setAnnouncement("Couldn't save the library name. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  const onFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      // Escape belongs to this field while it is open — nothing behind it
      // should also react.
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <div className="library-masthead">
      {editing ? (
        <form
          className="library-name-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="library-name-label" htmlFor={inputId}>
            Library name
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="library-name-input"
            type="text"
            value={draft}
            maxLength={LIBRARY_NAME_MAX_LENGTH}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={hintId}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onFieldKeyDown}
          />
          <div className="library-name-foot">
            <p id={hintId} className="library-name-hint">
              Up to {LIBRARY_NAME_MAX_LENGTH} characters. Leave it empty to use “
              {DEFAULT_LIBRARY_NAME}”.
            </p>
            <div className="library-name-actions">
              <button type="submit" className="btn btn-quiet" disabled={saving}>
                Save
              </button>
              <button type="button" className="btn btn-quiet" onClick={close}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="library-name">
          <h1 ref={h1Ref} tabIndex={-1}>
            {name ?? ""}
          </h1>
          {name !== undefined && (
            <button
              ref={editButtonRef}
              type="button"
              className="btn btn-icon library-name-edit"
              onClick={open}
              aria-label="Rename library"
            >
              <EditIcon />
            </button>
          )}
        </div>
      )}
      <StatusRegion className="visually-hidden">
        {announcement !== "" && <p>{announcement}</p>}
      </StatusRegion>
    </div>
  );
}
