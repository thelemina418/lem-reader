// src/reader/prefetch/ChapterPreparation.tsx
// Issue #205 — measures the next chapter's first pages offscreen, while the
// reader is still on the last pages of this one. It mounts the same hidden
// measurement projection the reading surface uses (same width: it sits in
// the same page viewport), waits for fonts and images, and runs one
// measurement pass with the reader's own engine wiring. The result is handed
// to the host, which seeds the next chapter's surface with it.
//
// It never touches the live reading surface: its own asset URLs, its own
// diagnostics (a stray diagnostic here must not flip the reader to
// scrolling), and its projection carries `.article-body-measurement` (every
// visible-surface query already skips that) plus `.chapter-prefetch` (the
// live measurement's image-load trigger skips it).
import { useEffect, useRef } from "react";
import type { CanonicalArticle } from "../../content/schema";
import { AssetProvider, useAssetsResolved } from "../../content/assets/AssetProvider";
import { ArticleBody } from "../../content/render/BlockRenderer";
import { createMeasurementEngine } from "../../measurement/createEngine";
import { DiagnosticBus } from "../../measurement/diagnostics";
import { whenMeasurementInputsReady } from "../../measurement/measurementInputs";
import { readConstraints } from "../../measurement/triggers";
import type { MeasurementResult } from "../../measurement/types";
import type { BlockWindow } from "../../pagination/blockWindow";
import { useSettings } from "../../settings/SettingsContext";

const NO_HIGHLIGHTS = Object.freeze([]);

interface Props {
  /** The chapter as it will be read (corrections applied). */
  article: CanonicalArticle;
  /** The scope its surface opens on (its first reading window). */
  scope: BlockWindow;
  onPrepared: (view: MeasurementResult) => void;
}

export function ChapterPreparation(props: Props) {
  return (
    <AssetProvider article={props.article}>
      <PreparationProjection {...props} />
    </AssetProvider>
  );
}

function PreparationProjection({ article, scope, onPrepared }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resolved = useAssetsResolved();
  const { settings } = useSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onPreparedRef = useRef(onPrepared);
  onPreparedRef.current = onPrepared;

  useEffect(() => {
    const root = rootRef.current;
    if (!resolved || !root) return;
    let live = true;
    const engine = createMeasurementEngine({
      article,
      blockWindow: scope,
      articleEl: root,
      diagnostics: new DiagnosticBus(),
      getReaderSettings: () => settingsRef.current,
    });
    const unsubscribe = engine.onTrusted((view) => {
      if (live) onPreparedRef.current(view);
    });
    void whenMeasurementInputsReady(root).then(() => {
      if (live) void engine.run(readConstraints(root, settingsRef.current));
    });
    return () => {
      live = false;
      unsubscribe();
      engine.cancel();
    };
  }, [article, scope, resolved]);

  return (
    <div
      ref={rootRef}
      className="article-body-measurement chapter-prefetch"
      lang={article.lang}
      aria-hidden="true"
      inert
    >
      <ArticleBody
        article={article}
        highlights={NO_HIGHLIGHTS}
        blockWindow={scope}
        measurementProjection
      />
    </div>
  );
}
