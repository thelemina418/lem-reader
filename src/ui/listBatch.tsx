// src/ui/listBatch.tsx
// Long lists (Library, Notebook) render in batches: the first LIST_BATCH
// rows, then a "Show more" button at the list's end that reveals the next
// batch. Search, filters and counts still cover the whole set — only the
// rows drawn are limited, so opening a large library or notebook stays
// quick. No numbered pages (the reader keeps one continuous list to scroll
// back through) and no infinite scroll (the end of the page stays
// reachable, and nothing loads behind a screen reader's back).
import { useCallback, useEffect, useRef, useState } from "react";

/** Rows per batch. */
export const LIST_BATCH = 50;

/**
 * useListBatch — the number of rows to draw, reset to one batch whenever
 * `resetKey` changes (a new view, search, filter or sort is a new list).
 * `initialLimit` seeds the first render only (a restored return visit).
 *
 * `showMore` reveals the next batch and records where it starts;
 * `revealFrom` is that index for the caller's focus handoff (null when no
 * reveal is pending), cleared by `revealHandled`.
 */
export function useListBatch(resetKey: string, initialLimit: number = LIST_BATCH) {
  const [state, setState] = useState({ key: resetKey, limit: initialLimit });
  const [revealFrom, setRevealFrom] = useState<number | null>(null);
  // Reset during render (not in an effect) so a new list never paints with
  // the previous list's expanded limit.
  let limit = state.limit;
  if (state.key !== resetKey) {
    limit = LIST_BATCH;
    setState({ key: resetKey, limit });
  }
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const showMore = useCallback(() => {
    setRevealFrom(limitRef.current);
    setState((s) => ({ ...s, limit: s.limit + LIST_BATCH }));
  }, []);
  const revealHandled = useCallback(() => setRevealFrom(null), []);
  return { limit, showMore, revealFrom, revealHandled };
}

/**
 * useRevealFocus — after "Show more", move focus to the first newly drawn
 * row's link so a keyboard reader carries on from where the list grew
 * (the button they pressed has moved to the new end). `find` locates that
 * row's focus target by index.
 */
export function useRevealFocus(
  revealFrom: number | null,
  revealHandled: () => void,
  find: (index: number) => HTMLElement | null,
): void {
  const findRef = useRef(find);
  findRef.current = find;
  useEffect(() => {
    if (revealFrom === null) return;
    findRef.current(revealFrom)?.focus();
    revealHandled();
  }, [revealFrom, revealHandled]);
}

/** The "Show more" control at a batched list's end; renders nothing when
 * every row is already drawn. */
export function ShowMoreButton({
  remaining,
  onShowMore,
  className,
}: {
  remaining: number;
  onShowMore: () => void;
  className?: string;
}) {
  if (remaining <= 0) return null;
  const next = Math.min(LIST_BATCH, remaining);
  return (
    <div className={className !== undefined ? `list-show-more ${className}` : "list-show-more"}>
      <button type="button" className="btn btn-quiet" onClick={onShowMore}>
        {remaining > next ? `Show ${next} more (${remaining} left)` : `Show ${next} more`}
      </button>
    </div>
  );
}
