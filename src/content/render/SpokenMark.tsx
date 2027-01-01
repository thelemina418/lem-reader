// src/content/render/SpokenMark.tsx
// Issue #42 — the ONE rendering anatomy of the synthetic read-aloud markers,
// shared by both render twins (InlineRenderer's prose path and
// BlockRenderer's code-block path): a purely visual, ARIA-HIDDEN,
// non-focusable <mark>. No tabIndex, no label, no DOM id, no
// data-highlight-id — per-word updates never enter the accessibility tree,
// never receive focus, and can never trigger the annotation popover or the
// drawer jump targets. Distinct classes → distinct calm styling
// (app.css mark.spoken-word / mark.spoken-sentence: shape-distinct from
// annotation fills, layout-neutral, animation-free). Issue #197 — the kind
// picks the class: the spoken word (with .in-sentence when the shown spoken
// sentence surrounds it) or a piece of the spoken sentence.
import type { SpokenMarkKind } from "../../annotations/spokenMarker";

const SPOKEN_MARK_CLASS: Record<SpokenMarkKind, string> = {
  word: "spoken-word",
  "word-in-sentence": "spoken-word in-sentence",
  sentence: "spoken-sentence",
};

export function SpokenMark({
  kind,
  children,
}: {
  kind: SpokenMarkKind;
  children: React.ReactNode;
}) {
  return (
    <mark className={SPOKEN_MARK_CLASS[kind]} aria-hidden="true">
      {children}
    </mark>
  );
}
