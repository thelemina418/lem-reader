// src/reader/HiddenNoticeStatus.tsx
// Issue #124 — "Hide this notice" while reading, and the visible status
// region that reports it. Hiding a notice IS a hide correction (the block
// becomes a hidden block: undoable, listed, re-applied on reprocessing,
// dimmed in the Correction view), so it takes the one correction change
// path (useCorrectionChanges) — preview, consequences when not clean,
// apply. "Notice hidden." with Undo stays while the corrections list is
// the one that hide made: any other correction (anywhere — including
// Ctrl+Z in the Correction view) or leaving the article ends it for good,
// and undo then lives in the Correction view.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Block } from "../content/types";
import type { Correction } from "../content/schema";
import {
  noticeHideAvailable,
  noticeHideCorrection,
  type CorrectionsResult,
} from "../content/corrections/engine";
import { describeCorrection } from "../content/corrections/describe";
import type { UnsupportedNoticeActions } from "../content/render/UnsupportedNoticeActionsContext";
import type { CorrectionChange } from "./useCorrectionChanges";
import { StatusRegion } from "../ui/StatusRegion";

export const NOTICE_HIDDEN = "Notice hidden.";
export const NOTICE_RESTORED = "Notice restored.";

/** What the status region reports, and the corrections list it is about. */
export type NoticeHideState =
  | {
      readonly kind: "hidden";
      readonly correction: Correction;
      readonly list: readonly Correction[];
    }
  | { readonly kind: "restored"; readonly list: readonly Correction[] };

interface Options {
  readonly articleId: string | null;
  readonly result: CorrectionsResult | null;
  readonly corrections: readonly Correction[];
  /** The shared change path (useCorrectionChanges().run). */
  readonly run: (change: CorrectionChange) => unknown;
}

export function useNoticeHide({ articleId, result, corrections, run }: Options): {
  actions: UnsupportedNoticeActions;
  state: NoticeHideState | null;
  undo: () => void;
} {
  const [state, setState] = useState<NoticeHideState | null>(null);
  useEffect(() => setState(null), [articleId]);
  // Any other change to the list ends the report (and its Undo) for good.
  useEffect(() => {
    if (state !== null && corrections !== state.list) setState(null);
  }, [state, corrections]);

  const resultRef = useRef(result);
  resultRef.current = result;
  const correctionsRef = useRef(corrections);
  correctionsRef.current = corrections;

  const canHide = useCallback(
    (block: Block) => result !== null && noticeHideAvailable(result, block),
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
      const next = [...correctionsRef.current, correction];
      void run({
        next,
        title: "Hide this notice?",
        confirmLabel: "Hide notice",
        // The visible region below reports it; the Correction view's
        // visually-hidden region stays quiet so it is heard once.
        announce: "",
        undoAnnounce: `Undone: ${described}.`,
        redoAnnounce: `Redone: ${described}.`,
        applied: () => setState({ kind: "hidden", correction, list: next }),
      });
    },
    [run],
  );
  const undo = useCallback(() => {
    if (state?.kind !== "hidden") return;
    const described = describeCorrection(state.correction);
    const next = correctionsRef.current.filter((c) => c.id !== state.correction.id);
    void run({
      next,
      title: "Undo this correction?",
      confirmLabel: "Undo correction",
      announce: "",
      undoAnnounce: `Brought back: ${described}.`,
      redoAnnounce: `Undone: ${described}.`,
      reinstate: true,
      applied: () => setState({ kind: "restored", list: next }),
    });
  }, [state, run]);

  const actions = useMemo(() => ({ canHide, hide }), [canHide, hide]);
  return { actions, state, undo };
}

/** The visible status region. Always mounted (a live region must exist
 * before its text changes); idle, it is empty and takes no space. Each
 * report takes focus once — the control the reader pressed has gone (the
 * notice with "Hide this notice", or Undo itself): Undo after a hide, the
 * message after an undo. Never again on the same report, so returning
 * from the Correction view (where the host passes null) never steals focus. */
export function HiddenNoticeStatus({
  state,
  onUndo,
}: {
  state: NoticeHideState | null;
  onUndo: () => void;
}) {
  const undoRef = useRef<HTMLButtonElement>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);
  const focused = useRef<NoticeHideState | null>(null);
  useEffect(() => {
    if (state === null || focused.current === state) return;
    focused.current = state;
    (state.kind === "hidden" ? undoRef : messageRef).current?.focus({ preventScroll: true });
  }, [state]);
  return (
    <div className="transcript-notice-card" data-idle={state === null ? "" : undefined}>
      <StatusRegion className="hidden-notice-status">
        {state === null ? null : (
          <p ref={messageRef} tabIndex={-1}>
            {state.kind === "hidden" ? NOTICE_HIDDEN : NOTICE_RESTORED}
          </p>
        )}
      </StatusRegion>
      {state?.kind === "hidden" ? (
        <button ref={undoRef} type="button" className="btn btn-quiet" onClick={onUndo}>
          Undo
        </button>
      ) : null}
    </div>
  );
}
