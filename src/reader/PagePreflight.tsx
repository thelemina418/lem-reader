// src/reader/PagePreflight.tsx
// Issue #205 — the hidden page copies the up-front overflow check reads.
// Each page renders through the SAME PageFragmentView the reader sees, in a
// box with the live page viewport's exact geometry (absolutely inset in
// .page-viewport), so the overflow guard reads the same line boxes it would
// read on screen. The copies are invisible to everyone: visibility hidden,
// aria-hidden, inert, no ids (measurement-projection inline rendering), no
// data-block-index, and outside the measured-element selector — they exist
// only between a layout and its check.
import { useEffect, useRef } from "react";
import type { CanonicalArticle } from "../content/types";
import type { PageFragment } from "../pagination/types";
import { PageFragmentView } from "../pagination/fragmentRenderer";
import { MeasurementProjectionContext } from "../content/render/InlineRenderer";

export interface PagePreflightProps {
  article: CanonicalArticle;
  pages: readonly PageFragment[];
  /** The page indices to lay out in this pass. */
  indices: readonly number[];
  /** Called once per pass, after layout, with each laid-out page's fragment
   * element (keyed by page index) and the pages it was laid out from. */
  onLaidOut: (
    pages: readonly PageFragment[],
    elementFor: (index: number) => HTMLElement | null,
  ) => void;
}

export function PagePreflight({ article, pages, indices, onLaidOut }: PagePreflightProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onLaidOutRef = useRef(onLaidOut);
  onLaidOutRef.current = onLaidOut;
  const indicesKey = indices.join(",");

  useEffect(() => {
    if (indicesKey === "") return;
    // One frame: the copies' layout settles before the guard reads it.
    const rafId = requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      onLaidOutRef.current(pages, (index) =>
        root.querySelector<HTMLElement>(
          `[data-preflight-index="${index}"] > .page-fragment-preflight`,
        ),
      );
    });
    return () => cancelAnimationFrame(rafId);
  }, [pages, indicesKey]);

  if (indices.length === 0) return null;
  return (
    <div ref={rootRef} className="page-preflight" aria-hidden="true" inert>
      <MeasurementProjectionContext.Provider value={true}>
        {indices.map((index) => (
          <div key={index} className="page-preflight-page" data-preflight-index={index}>
            <PageFragmentView
              fragment={pages[index]!}
              pageIndex={index}
              article={article}
              lang={article.lang}
              preflight
            />
          </div>
        ))}
      </MeasurementProjectionContext.Provider>
    </div>
  );
}
