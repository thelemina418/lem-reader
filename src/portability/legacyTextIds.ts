// src/portability/legacyTextIds.ts
// Issue #144 — give an imported legacy record the text identity it was
// saved against.
//
// A record saved before #144 carries no textId, so on its own device it is
// compared by revision alone (src/content/sameText.ts). Imported onto
// another device, that is unsound: the receiving device's copy of the same
// address can sit at the same revision number with different words. The
// exporting device's article travels in the same bundle, so the record's
// text is known: a record at that article's revision was saved against it
// (or against corrections over it, which its fingerprint already names).
// Stamping the record with that article's textId means a record imported
// against a different local text is never trusted directly — highlights
// re-match by quote, and a position opens at the top.
//
// Records at another revision, or whose article is not in the bundle, are
// left as they are: their text isn't in the bundle to identify. A highlight
// still re-matches by quote; a position can't, so the import plan refuses
// it and the preview counts it (`isUnidentifiedLocation` in conflicts.ts).

import { textIdOf } from "../content/sameText";
import type { ExportBundle } from "./bundle";

export function stampLegacyTextIds(bundle: ExportBundle): ExportBundle {
  const articleById = new Map(bundle.articles.map((a) => [a.id, a]));
  const stamp = <R extends { articleId: string; revision: number; textId?: string }>(
    record: R,
  ): R => {
    if (record.textId !== undefined) return record;
    const article = articleById.get(record.articleId);
    if (article === undefined || article.revision !== record.revision) return record;
    return { ...record, textId: textIdOf(article) };
  };
  return {
    ...bundle,
    locations: bundle.locations.map(stamp),
    highlights: bundle.highlights.map(stamp),
  };
}
