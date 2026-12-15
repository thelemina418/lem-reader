// src/reader/prefetch/useChapterPrefetch.tsx
// Issue #205 — prepare the next chapter ahead, so the turn past a chapter's
// last page usually shows no loading state.
//
// Once the reader is on the last three pages of a book chapter, the next
// chapter in book order is read from the library during idle time and its
// first pages are measured offscreen (ChapterPreparation). The open that
// follows takes the chapter from here without a database read, and its
// surface starts from the prepared measurement when the text and layout
// inputs still match. At most the previous, current and next chapters are
// kept; a settings change or resize drops every measured view (the data
// stays), and a library change re-checks each kept chapter's revision.
//
// A Contents jump to a chapter that was not prepared still loads as before.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { CanonicalArticle, Correction, ReaderSettings } from "../../content/schema";
import { applyCorrections } from "../../content/corrections/engine";
import { openArticle } from "../../content/repository";
import { loadCorrections } from "../../persistence/correctionsStore";
import { onLibrarySnapshotInvalidated } from "../../ingestion/library/librarySnapshotBus";
import type { MeasurementResult } from "../../measurement/types";
import {
  blockWindowForOffset,
  canUseBlockWindows,
  coldMountChunks,
  readingWindows,
  type BlockWindow,
} from "../../pagination/blockWindow";
import { ChapterPreparation } from "./ChapterPreparation";
import { PreparedChapters, layoutKey, whenIdle, type PreparedChapter } from "./preparedChapters";

interface Options {
  /** The chapter being read, as stored, and its corrections. */
  original: CanonicalArticle | null;
  corrections: readonly Correction[];
  prevId: string | undefined;
  nextId: string | undefined;
  /** The reader is on the chapter's last pages. */
  nearEnd: boolean;
  /** Paged reading of a book chapter on the windowed surface. */
  enabled: boolean;
  settings: Pick<ReaderSettings, "font" | "size" | "measure" | "spacing">;
}

interface Target {
  id: string;
  article: CanonicalArticle;
  fingerprint: string;
  scope: BlockWindow;
  key: string;
}

export interface ChapterPrefetch {
  /** The stored chapter, when it was kept or prepared (no read needed). */
  take: (articleId: string) => PreparedChapter | undefined;
  /** The prepared first-scope measurement for this text under the current
   * layout inputs, or null. */
  preparedView: (
    article: CanonicalArticle | null,
    fingerprint: string | undefined,
  ) => MeasurementResult | null;
  /** The offscreen measurement, to mount inside the page viewport. */
  preparation: ReactNode;
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** The scope a chapter opened at its start reads first — or null when the
 * chapter is not read on the windowed surface or mounts cooperatively
 * (#303: measuring it offscreen would cost the long tasks that path avoids). */
function firstScope(article: CanonicalArticle): BlockWindow | null {
  if (!canUseBlockWindows(article)) return null;
  const scope = blockWindowForOffset(article, 0, readingWindows(article));
  return coldMountChunks(article, scope) === null ? scope : null;
}

export function useChapterPrefetch({
  original,
  corrections,
  prevId,
  nextId,
  nearEnd,
  enabled,
  settings,
}: Options): ChapterPrefetch {
  const cacheRef = useRef<PreparedChapters | null>(null);
  if (cacheRef.current === null) cacheRef.current = new PreparedChapters();
  const cache = cacheRef.current;
  const [target, setTarget] = useState<Target | null>(null);

  const [viewport, setViewport] = useState(viewportSize);
  useEffect(() => {
    const onResize = () =>
      setViewport((current) => {
        const next = viewportSize();
        return next.width === current.width && next.height === current.height ? current : next;
      });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const key = layoutKey(settings, viewport);

  // New layout inputs: every measured view is stale, and a preparation under
  // the old inputs is abandoned (the prefetch effect below starts again).
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    cache.dropLayouts();
    setTarget(null);
  }, [cache, key]);

  // The current chapter is always kept (it becomes "previous" after a turn
  // forward), with the corrections it is read with now.
  const currentId = original?.id;
  useEffect(() => {
    if (original) cache.put(original, corrections);
  }, [cache, original, corrections]);
  useEffect(() => {
    if (currentId !== undefined) cache.retain([prevId, currentId, nextId]);
  }, [cache, prevId, currentId, nextId]);

  // A library change may have replaced a kept chapter: re-read each one and
  // drop it if its text moved on (a stale chapter is reloaded on open).
  useEffect(
    () =>
      onLibrarySnapshotInvalidated(() => {
        for (const id of cache.ids()) {
          if (id === currentId) continue;
          const kept = cache.get(id);
          void Promise.all([openArticle(id), loadCorrections(id)]).then(([row, fresh]) => {
            if (cache.get(id) !== kept || !kept) return;
            if (
              !row ||
              row.revision !== kept.original.revision ||
              JSON.stringify(fresh) !== JSON.stringify(kept.corrections)
            )
              cache.delete(id);
          });
        }
      }),
    [cache, currentId],
  );

  // Near the end of a chapter: read the next one in idle time, then measure
  // its first scope offscreen.
  const want = enabled && nearEnd && nextId !== undefined ? nextId : null;
  useEffect(() => {
    if (want === null) return;
    let live = true;
    const cancel = whenIdle(() => {
      const kept = cache.get(want);
      const ready = kept
        ? Promise.resolve(kept)
        : Promise.all([openArticle(want), loadCorrections(want)]).then(([row, loaded]) => {
            if (!live || !row || row.id !== want) return undefined;
            cache.put(row, loaded);
            return cache.get(want);
          });
      void ready.then((entry) => {
        if (!live || !entry) return;
        const result = applyCorrections(entry.original, entry.corrections);
        const fingerprint = result.fingerprint ?? "";
        if (cache.layoutFor(want, entry.original.revision, fingerprint, key)) return;
        const scope = firstScope(result.article);
        if (scope === null) return;
        setTarget({ id: want, article: result.article, fingerprint, scope, key });
      });
    });
    return () => {
      live = false;
      cancel();
    };
  }, [cache, want, key]);
  // Leaving the chapter's end (or paged reading) abandons a preparation.
  useEffect(() => {
    if (want === null) setTarget(null);
  }, [want]);

  const targetRef = useRef(target);
  targetRef.current = target;
  const onPrepared = useCallback(
    (view: MeasurementResult) => {
      const current = targetRef.current;
      if (current && current.key === keyRef.current) {
        cache.setLayout(current.id, {
          view,
          revision: current.article.revision,
          fingerprint: current.fingerprint,
          key: current.key,
        });
      }
      setTarget(null);
    },
    [cache],
  );

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    // DEV-only: lets the e2e wait until the next chapter is prepared.
    (window as unknown as Record<string, unknown>).__lemChapterPrefetch = {
      kept: () => cache.ids(),
      prepared: (id: string) => cache.get(id)?.layout !== undefined,
    };
  }, [cache]);

  const take = useCallback((articleId: string) => cache.get(articleId), [cache]);
  const preparedView = useCallback(
    (article: CanonicalArticle | null, fingerprint: string | undefined) =>
      article ? cache.layoutFor(article.id, article.revision, fingerprint, key) : null,
    [cache, key],
  );

  return {
    take,
    preparedView,
    preparation: target ? (
      <ChapterPreparation
        key={`${target.id}:${target.key}`}
        article={target.article}
        scope={target.scope}
        onPrepared={onPrepared}
      />
    ) : null,
  };
}
