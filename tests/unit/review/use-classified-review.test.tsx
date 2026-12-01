// Issue #102 — useClassifiedReview: the Annotations destination's
// classification, computed once per snapshot rows and spread over short
// main-thread slices on a large library. The seam: what the hook returns for
// the rows it is given — immediately for a small library, eventually (never
// stale once settled) for a large one, and the previous classification while
// a fresh one completes (the snapshot's stale-while-revalidate rule).
import { describe, expect, it } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useClassifiedReview } from "../../../src/routes/review/useClassifiedReview";
import { classifyReviewEntries } from "../../../src/routes/review/reviewFilter";
import { heavyLibrary } from "../../fixtures/heavyLibrary";
import type { ArticleNote } from "../../../src/persistence/articleNotesStore";
import type { CanonicalArticle, HighlightRecord, NoteRecord } from "../../../src/content/schema";

interface Rows {
  articles: readonly CanonicalArticle[];
  highlights: readonly HighlightRecord[];
  notes: readonly NoteRecord[];
  articleNotes: readonly ArticleNote[];
}

const lib = heavyLibrary({
  articles: 6,
  longArticles: 1,
  paragraphsPerArticle: 6,
  paragraphsPerLongArticle: 30,
  highlights: 40,
  articleNotes: 6,
  readingSessions: 0,
  locations: 0,
});
const base: Rows = {
  articles: lib.articles,
  highlights: lib.highlights,
  notes: lib.notes,
  articleNotes: lib.articleNotes,
};
const oneShot = (r: Rows) =>
  classifyReviewEntries(r.articles, r.highlights, r.notes, r.articleNotes);

function useRows(rows: Rows, sliceMs?: number) {
  return useClassifiedReview(
    rows.articles,
    rows.highlights,
    rows.notes,
    rows.articleNotes,
    sliceMs === undefined ? undefined : { sliceMs },
  );
}

describe("useClassifiedReview (issue #102)", () => {
  it("classifies a small library within the first render", () => {
    const { result } = renderHook(() => useRows(base));
    expect(result.current.pending).toBe(false);
    expect(result.current.classified).toEqual(oneShot(base));
  });

  it("spreads a library that does not fit one slice over later tasks, then settles", async () => {
    const { result } = renderHook(() => useRows(base, 0));
    expect(result.current.classified).toBeNull();
    expect(result.current.pending).toBe(true);
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.classified).toEqual(oneShot(base));
  });

  const removedHighlight = lib.highlights[3]!;
  const editedNote = lib.notes[0]!;
  const changes: Array<[string, Rows]> = [
    [
      "a highlight added",
      { ...base, highlights: lib.highlights.slice(0, -1) }, // starts without it
    ],
    [
      "a highlight removed",
      { ...base, highlights: lib.highlights.filter((h) => h.id !== removedHighlight.id) },
    ],
    [
      "a highlight edited (tags)",
      {
        ...base,
        highlights: lib.highlights.map((h, i) => (i === 0 ? { ...h, tags: ["edited"] } : h)),
      },
    ],
    [
      "a note edited",
      {
        ...base,
        notes: lib.notes.map((n) => (n.id === editedNote.id ? { ...n, text: "Edited." } : n)),
      },
    ],
    ["a note removed", { ...base, notes: lib.notes.slice(1) }],
    [
      "an article note added",
      {
        ...base,
        articleNotes: [
          ...lib.articleNotes,
          { ...lib.articleNotes[0]!, id: "an-new", text: "A new article note" },
        ],
      },
    ],
    ["an article note removed", { ...base, articleNotes: lib.articleNotes.slice(1) }],
    [
      "an article removed (its annotations become orphans)",
      { ...base, articles: lib.articles.filter((a) => a.id !== lib.highlights[0]!.articleId) },
    ],
    [
      "an article re-imported with new content (anchors re-resolve)",
      {
        ...base,
        articles: lib.articles.map((a) =>
          a.id === lib.highlights[0]!.articleId
            ? { ...a, revision: 2, blocks: a.blocks.slice(1) }
            : a,
        ),
      },
    ],
  ];

  it.each(changes)("fresh rows after %s are classified fresh, never stale", async (_, next) => {
    const first = _ === "a highlight added" ? next : base;
    const second = _ === "a highlight added" ? base : next;
    expect(oneShot(second)).not.toEqual(oneShot(first)); // the change is observable
    for (const sliceMs of [undefined, 0]) {
      const { result, rerender } = renderHook(({ rows }) => useRows(rows, sliceMs), {
        initialProps: { rows: first },
      });
      await waitFor(() => expect(result.current.pending).toBe(false));
      expect(result.current.classified).toEqual(oneShot(first));
      rerender({ rows: second });
      await waitFor(() => expect(result.current.pending).toBe(false));
      expect(result.current.classified).toEqual(oneShot(second));
    }
  });

  it("keeps showing the previous classification while a fresh one completes", async () => {
    const { result, rerender } = renderHook(({ rows }) => useRows(rows, 0), {
      initialProps: { rows: base },
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    const settled = result.current.classified;
    const next = { ...base, highlights: base.highlights.slice(1) };
    rerender({ rows: next });
    expect(result.current.pending).toBe(true);
    expect(result.current.classified).toBe(settled);
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.classified).toEqual(oneShot(next));
  });

  it("the same rows (an unrelated re-render) never re-classify", () => {
    const { result, rerender } = renderHook(({ rows }) => useRows(rows), {
      initialProps: { rows: base },
    });
    const first = result.current.classified;
    rerender({ rows: { ...base } }); // new wrapper, same arrays
    expect(result.current.classified).toBe(first);
  });

  it("rows that are rebuilt on every render still settle (no render loop)", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useRows({ ...base, highlights: [...base.highlights] });
    });
    expect(result.current.classified).toEqual(oneShot(base));
    expect(renders).toBeLessThan(5);
  });
});
