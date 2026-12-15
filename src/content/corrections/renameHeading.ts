// src/content/corrections/renameHeading.ts
// Issue #208 (ADR 0023) — the "rename-heading" correction: Contents review's
// "Rename" saved as an ordinary correction over the preserved original, so
// it shows in the correction view and "Restore original" undoes it. The one
// correction kind that changes words (ADR 0014 left text fixes for later;
// this is limited to a heading's own text). The heading is found by its old
// words, like every target; its inline runs give way to one plain run of the
// new words.

import { normalizeRunText } from "../normalizeText";
import type { Correction } from "../schema";
import { blockPathKey } from "../correctionView";
import {
  HIDE_REASONS,
  isHiddenUnder,
  notFoundReason,
  resolveBlockTarget,
  runsHoldReference,
  type EngineState,
  type Step,
} from "./engine";
import { replaceAt } from "./splitMerge";

export const RENAME_REASONS = {
  hidden: "This heading is hidden. Unhide it first.",
  notHeading: "This block is no longer a heading, so its name wasn't changed.",
  footnote:
    "This heading holds a footnote reference, and renaming it would lose it: its note needs somewhere to return to.",
  sameText: "This heading already has these words.",
} as const;

type RenameHeading = Extract<Correction, { kind: "rename-heading" }>;

export function renameHeading(state: EngineState, correction: RenameHeading): Step {
  const found = resolveBlockTarget(state.article, correction.target);
  if (found === "orphan") {
    return { ok: false, reason: notFoundReason(state.article, correction.target) };
  }
  if (found === "ambiguous") return { ok: false, reason: HIDE_REASONS.ambiguous };
  if (state.hidden.has(blockPathKey(found.path)) || isHiddenUnder(state.hidden, found.path)) {
    return { ok: false, reason: RENAME_REASONS.hidden };
  }
  const block = found.block;
  if (block.kind !== "heading") return { ok: false, reason: RENAME_REASONS.notHeading };
  if (runsHoldReference(block.content)) return { ok: false, reason: RENAME_REASONS.footnote };
  const text = correction.text.trim();
  if (normalizeRunText(text) === normalizeRunText(block.content.map((r) => r.text).join(""))) {
    return { ok: false, reason: RENAME_REASONS.sameText };
  }
  return {
    ok: true,
    state: {
      article: replaceAt(state.article, found.path, 1, [
        { ...block, content: [{ text, marks: [] }] },
      ]),
      hidden: state.hidden,
    },
  };
}
