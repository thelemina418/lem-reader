// src/reader/annotations/BookmarkEditor.tsx
// One bookmark's note (CONTEXT.md "Bookmark"): a small modal beside the mark,
// or beside its entry in Highlights and notes. Every way out saves the note;
// a note that couldn't be saved keeps the editor open with the words in it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BookmarkRecord } from "../../content/schema";
import { ActionButton } from "../../ui/ActionButton";
import { CheckIcon, TrashIcon } from "../../ui/icons";
import { StatusRegion } from "../../ui/StatusRegion";
import { effectiveZoom } from "./anchorPosition";
import { bookmarkExcerpt } from "./bookmarks";
import { currentViewportRect } from "./notePlacement";

const EDGE = 8;

export function BookmarkEditor({
  bookmark,
  anchor,
  onSave,
  onRemove,
  onClose,
}: {
  bookmark: BookmarkRecord;
  /** What it opens beside; centered when that is not on screen. */
  anchor: () => DOMRect | null;
  onSave: (note: string) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
  onClose: () => void;
}): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState(bookmark.note);
  const [failure, setFailure] = useState("");
  const busyRef = useRef(false);

  const place = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const viewport = currentViewportRect();
    const zoom = effectiveZoom();
    dialog.style.maxHeight = `${(viewport.height - 2 * EDGE) / zoom}px`;
    const box = dialog.getBoundingClientRect();
    const beside = anchor();
    const within = (at: number, from: number, room: number, size: number) =>
      Math.max(from + EDGE, Math.min(at, from + room - EDGE - size));
    const left = beside?.left ?? viewport.left + (viewport.width - box.width) / 2;
    const below = beside ? beside.bottom + EDGE : viewport.top + (viewport.height - box.height) / 2;
    // Above when there isn't room below, so the marked words stay in sight.
    const top =
      beside && below + box.height > viewport.top + viewport.height - EDGE
        ? beside.top - EDGE - box.height
        : below;
    dialog.style.left = `${within(left, viewport.left, viewport.width, box.width) / zoom}px`;
    dialog.style.top = `${within(top, viewport.top, viewport.height, box.height) / zoom}px`;
  }, [anchor]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    const opener = document.activeElement;
    dialog.showModal();
    place();
    const field = dialog.querySelector("textarea")!;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    return () => {
      // WebKit restores no focus of its own after a pointer opened it.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        if (opener instanceof HTMLElement && opener.isConnected) {
          opener.focus({ preventScroll: true });
        }
      });
    };
    // Opened once per mount: the host keys it by bookmark.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
    };
  }, [place]);

  const leave = async (work: () => Promise<boolean>, failed: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const ok = await work();
    busyRef.current = false;
    if (!ok) {
      setFailure(failed);
      return;
    }
    dialogRef.current?.close();
    onClose();
  };
  const done = () =>
    void leave(
      async () => note.trim() === bookmark.note || (await onSave(note.trim())),
      "Couldn't save the note. Try again.",
    );

  return (
    <dialog
      ref={dialogRef}
      className="bookmark-editor"
      aria-labelledby="bookmark-editor-title"
      aria-describedby="bookmark-editor-place"
      onCancel={(event) => {
        event.preventDefault();
        done();
      }}
      onClick={(event) => {
        // A press on the backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) done();
      }}
    >
      <div className="bookmark-editor-body">
        <h2 id="bookmark-editor-title">Bookmark</h2>
        <p id="bookmark-editor-place" className="bookmark-editor-place">
          {bookmarkExcerpt(bookmark)}
        </p>
        <textarea
          aria-label="Bookmark note, optional"
          placeholder="Note (optional)"
          rows={3}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              done();
            }
          }}
        />
        <StatusRegion className="bookmark-editor-status">{failure}</StatusRegion>
        <div className="bookmark-editor-actions">
          <ActionButton
            label="Remove bookmark"
            text="Remove"
            icon={<TrashIcon />}
            onActivate={() => void leave(onRemove, "Couldn't remove the bookmark. Try again.")}
          />
          <ActionButton label="Done" icon={<CheckIcon />} align="end" onActivate={done} />
        </div>
      </div>
    </dialog>
  );
}
