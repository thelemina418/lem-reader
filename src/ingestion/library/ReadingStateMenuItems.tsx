// src/ingestion/library/ReadingStateMenuItems.tsx
// Issue #259 — the reading-state items of a reading's ⋯ menu (the shared
// OverflowMenu): Mark finished (Continue reading cards) and Mark unread
// (cards, article rows, book rows — CONTEXT.md "Mark unread").
//
// Mark unread gives up the reader's place, so it is confirmed in place:
// choosing it opens a short question inside the menu panel itself (the
// highlight-slot Remove precedent — a group labelled by its question, the
// action and a keep-it answer), and only the confirm button writes. Escape
// inside the question keeps the place and returns to the item; it never
// also closes the menu. Mark finished writes at once: it keeps the place
// and Mark unfinished undoes it.
//
// Writes are honest (the #98 law): the menu stays open with the busy
// spinner while a write is in flight, a failure keeps it open with the
// calm error line, and the menu closes only after the write landed —
// focus back on the ⋯ button (OverflowMenu's choose) before `onDone`
// runs, so a host whose reading then leaves can move focus on.
//
// Each item's accessible name starts with its visible words and ends with
// the reading's title (label-in-name), so a run of menus never reads as
// identical items.
import { useEffect, useId, useRef, useState } from "react";
import { BusyButton } from "../../ui/BusyButton";
import { StatusRegion } from "../../ui/StatusRegion";
import type { OverflowMenuApi } from "../../ui/OverflowMenu";

export interface ReadingStateMenuItemsProps {
  /** The reading's effective title (the hidden end of every name). */
  title: string;
  /** Book copy: Mark unread resets every chapter. */
  book?: boolean;
  /** Mark finished — absent, the item is not offered. */
  onMarkFinished?: () => Promise<void>;
  /** Mark unread — absent (an unread reading), the item is not offered. */
  onMarkUnread?: () => Promise<void>;
  /** The menu's api (from the OverflowMenu children render). */
  choose: OverflowMenuApi["choose"];
  /** After a write landed and the menu closed (focus on the ⋯ button). */
  onDone?: (trigger: HTMLButtonElement) => void;
}

type Pending = "finished" | "unread" | null;

export function ReadingStateMenuItems({
  title,
  book = false,
  onMarkFinished,
  onMarkUnread,
  choose,
  onDone,
}: ReadingStateMenuItemsProps) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState(false);
  const itemRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  // Opening the question puts focus on its action (the group's label — the
  // question — is announced with it); closing it returns focus to the item.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) confirmRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    else if (wasConfirming.current) itemRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  const write = async (which: Exclude<Pending, null>, action: () => Promise<void>) => {
    setPending(which);
    setError(false);
    try {
      await action();
    } catch {
      setError(true);
      setPending(null);
      return;
    }
    setPending(null);
    choose((trigger) => onDone?.(trigger));
  };

  const questionId = `mark-unread-question-${useId()}`;
  return (
    <>
      {onMarkFinished && (
        <li>
          <BusyButton
            className="btn overflow-menu-item reading-state-mark-finished"
            busy={pending === "finished"}
            disabled={pending !== null}
            onClick={() => void write("finished", onMarkFinished)}
          >
            Mark finished <span className="visually-hidden">{title}</span>
          </BusyButton>
        </li>
      )}
      {onMarkUnread && (
        <li>
          <button
            ref={itemRef}
            type="button"
            className="btn overflow-menu-item reading-state-mark-unread"
            aria-expanded={confirming}
            disabled={pending !== null}
            onClick={() => {
              setError(false);
              setConfirming((prev) => !prev);
            }}
          >
            Mark unread <span className="visually-hidden">{title}</span>
          </button>
          {confirming && (
            <div
              ref={confirmRef}
              className="overflow-menu-confirm"
              role="group"
              aria-labelledby={questionId}
              onKeyDown={(event) => {
                // Escape keeps the place (the non-destructive answer) and
                // stays in the menu — it never also closes the panel.
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (pending === null) setConfirming(false);
                }
              }}
            >
              <p id={questionId}>
                {book
                  ? "Mark unread? Every chapter goes back to its opening."
                  : "Mark unread? Your place goes back to the opening."}{" "}
                Highlights and notes stay.
              </p>
              <BusyButton
                className="btn btn-destructive reading-state-confirm-unread"
                busy={pending === "unread"}
                onClick={() => void write("unread", onMarkUnread)}
              >
                Mark unread <span className="visually-hidden">{title}</span>
              </BusyButton>
              <button
                type="button"
                className="btn btn-quiet reading-state-keep-place"
                disabled={pending !== null}
                onClick={() => setConfirming(false)}
              >
                Keep my place
              </button>
            </div>
          )}
        </li>
      )}
      {error && (
        <li>
          {/* The polite register (issue #98) — the same words the row's
              toggle uses. */}
          <StatusRegion className="meta">
            Couldn&apos;t save reading status. Try again.
          </StatusRegion>
        </li>
      )}
    </>
  );
}
