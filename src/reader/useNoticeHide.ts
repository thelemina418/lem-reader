// src/reader/useNoticeHide.ts
// Issue #124 — "Hide" on an unsupported-content notice while reading.
// Hiding a notice IS a hide correction (the block becomes a hidden block:
// listed, re-applied on reprocessing, dimmed in the Correction view), so it
// takes the one correction change path (useCorrectionChanges) — preview,
// consequences when not clean, apply. There is no inline Undo: the hidden
// notice comes back from the Correction view, and the announcement says so.
import { useCallback, useMemo, useRef } from "react";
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

export const NOTICE_HIDDEN = "Notice hidden. You can bring it back from the Correction view.";

interface Options {
  readonly result: CorrectionsResult | null;
  readonly corrections: readonly Correction[];
  /** The shared change path (useCorrectionChanges().run). */
  readonly run: (change: CorrectionChange) => unknown;
}

export function useNoticeHide({ result, corrections, run }: Options): UnsupportedNoticeActions {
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
      // Where the notice stood, so focus can land on what takes its place
      // (the pressed control is about to leave the page).
      const index = noticeIndex(document.activeElement);
      const described = describeCorrection(correction);
      void run({
        next: [...correctionsRef.current, correction],
        title: "Hide this notice?",
        confirmLabel: "Hide notice",
        announce: NOTICE_HIDDEN,
        undoAnnounce: `Undone: ${described}.`,
        redoAnnounce: `Redone: ${described}.`,
        applied: () => focusAfterHide(index),
      });
    },
    [run],
  );
  return useMemo(() => ({ canHide, hide }), [canHide, hide]);
}

const SURFACE_BLOCKS =
  ".article-body [data-block-index]:not(.article-body-measurement [data-block-index])";

function noticeIndex(el: Element | null): number | null {
  const raw = el?.closest<HTMLElement>("[data-unsupported-notice]")?.dataset.blockIndex;
  return raw === undefined ? null : Number(raw);
}

/** After the re-render: the first block at or after the notice's place on
 * the reading surface, else the one before it, else the page's start. */
function focusAfterHide(index: number | null): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const blocks = Array.from(document.querySelectorAll<HTMLElement>(SURFACE_BLOCKS));
      const at = (el: HTMLElement) => Number(el.dataset.blockIndex);
      const target =
        (index === null ? undefined : blocks.find((el) => at(el) >= index)) ??
        (index === null ? undefined : blocks.filter((el) => at(el) < index).at(-1)) ??
        document.querySelector<HTMLElement>(".page-start-heading") ??
        document.getElementById("main");
      if (!target) return;
      if (!target.hasAttribute("tabindex")) {
        target.setAttribute("tabindex", "-1");
        target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
      }
      target.focus({ preventScroll: true });
    }),
  );
}
