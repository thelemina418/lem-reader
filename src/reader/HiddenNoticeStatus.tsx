// src/reader/HiddenNoticeStatus.tsx
// Issue #124 — "Hide this notice" while reading, and the visible status
// region that reports it. Hiding a notice IS a hide correction (the block
// becomes a hidden block: undoable, listed, re-applied on reprocessing,
// dimmed in the Correction view), so it takes the one correction change
// path (useCorrectionChanges) — preview, consequences when not clean,
// apply. "Notice hidden." with Undo stays while that hide is the
// article's latest correction: another correction (anywhere) or leaving
// the article ends it, and undo then lives in the Correction view.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Block } from "../content/types";
import type { Correction } from "../content/schema";
import { noticeHideCorrection, type CorrectionsResult } from "../content/corrections/engine";
import { describeCorrection } from "../content/corrections/describe";
import type { UnsupportedNoticeActions } from "../content/render/UnsupportedNoticeActionsContext";
import type { CorrectionChange } from "./useCorrectionChanges";
import { StatusRegion } from "../ui/StatusRegion";

export const NOTICE_HIDDEN = "Notice hidden.";

const PROBE = { id: "probe", createdAt: "1970-01-01T00:00:00.000Z" };

interface Options {
  readonly articleId: string | null;
  readonly result: CorrectionsResult | null;
  readonly corrections: readonly Correction[];
  /** The shared change path (useCorrectionChanges().run). */
  readonly run: (change: CorrectionChange) => unknown;
}

export function useNoticeHide({ articleId, result, corrections, run }: Options): {
  actions: UnsupportedNoticeActions;
  /** The hide the status region offers to undo; null when there is none. */
  hidden: Correction | null;
  undo: () => void;
} {
  const [hiddenId, setHiddenId] = useState<string | null>(null);
  useEffect(() => setHiddenId(null), [articleId]);
  const latest = corrections.at(-1);
  const hidden = hiddenId !== null && latest?.id === hiddenId ? latest : null;

  const resultRef = useRef(result);
  resultRef.current = result;
  const correctionsRef = useRef(corrections);
  correctionsRef.current = corrections;

  const canHide = useCallback(
    (block: Block) => result !== null && noticeHideCorrection(result, block, PROBE) !== null,
    [result],
  );
  const hide = useCallback(
    (block: Block) => {
      const current = resultRef.current;
      if (!current) return;
      const correction = noticeHideCorrection(current, block, {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      });
      if (!correction) return;
      const described = describeCorrection(correction);
      void run({
        next: [...correctionsRef.current, correction],
        title: "Hide this notice?",
        confirmLabel: "Hide notice",
        // The visible region below announces it; the Correction view's
        // visually-hidden region stays quiet so it is heard once.
        announce: "",
        undoAnnounce: `Undone: ${described}.`,
        redoAnnounce: `Redone: ${described}.`,
        applied: () => setHiddenId(correction.id),
      });
    },
    [run],
  );
  const undo = useCallback(() => {
    if (!hidden) return;
    const described = describeCorrection(hidden);
    void run({
      next: correctionsRef.current.filter((c) => c.id !== hidden.id),
      title: "Undo this correction?",
      confirmLabel: "Undo correction",
      announce: "Notice restored.",
      undoAnnounce: `Brought back: ${described}.`,
      redoAnnounce: `Undone: ${described}.`,
      reinstate: true,
    });
  }, [hidden, run]);

  const actions = useMemo(() => ({ canHide, hide }), [canHide, hide]);
  return { actions, hidden, undo };
}

/** The visible status region. Always mounted (a live region must exist
 * before its text changes); idle, it is empty and takes no space. Undo
 * takes focus when it appears: the button the reader pressed has gone
 * with its notice. */
export function HiddenNoticeStatus({
  hidden,
  onUndo,
}: {
  hidden: Correction | null;
  onUndo: () => void;
}) {
  const undoRef = useRef<HTMLButtonElement>(null);
  const shown = hidden?.id;
  useEffect(() => {
    if (shown !== undefined) undoRef.current?.focus({ preventScroll: true });
  }, [shown]);
  return (
    <div className="transcript-notice-card" data-idle={hidden === null ? "" : undefined}>
      <StatusRegion className="hidden-notice-status">
        {hidden === null ? null : <p>{NOTICE_HIDDEN}</p>}
      </StatusRegion>
      {hidden !== null ? (
        <button ref={undoRef} type="button" className="btn btn-quiet" onClick={onUndo}>
          Undo
        </button>
      ) : null}
    </div>
  );
}
