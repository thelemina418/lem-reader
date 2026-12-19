// Issue #102 — useClassifiedReview: the Annotations destination's
// classification, computed once per snapshot rows and spread over short
// main-thread slices on a large library. The seam: what the hook returns for
// the rows it is given — immediately for a small library, eventually (never
// stale once settled) for a large one. A reload after a curation commit
// reuses the previous classification for every unchanged row, so it lands
// within the same render; work that does spill over never shows a removed
// or edited row as current (spec #100 "fresh, never-stale row").
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useClassifiedReview } from "../../../src/routes/review/useClassifiedReview";
import { classifyReviewEntries, type ReviewEntry } from "../../../src/routes/review/reviewFilter";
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

// A snapshot load reads every row fresh from IndexedDB: equal content, new
// objects. structuredClone stands in for that read.
const reload = (r: Rows): Rows => structuredClone(r);
const ids = (c: { entries: readonly ReviewEntry[] } | null) =>
  (c?.entries ?? []).map((e) => (e.kind === "highlight" ? e.highlight.id : e.note.id));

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
    // Genuinely small (no book-length article), so the first slice holds
    // it even on a loaded machine.
    const tiny = heavyLibrary({
      articles: 3,
      longArticles: 0,
      paragraphsPerArticle: 3,
      paragraphsPerLongArticle: 0,
      highlights: 6,
      articleNotes: 2,
      readingSessions: 0,
      locations: 0,
    });
    const rows: Rows = {
      articles: tiny.articles,
      highlights: tiny.highlights,
      notes: tiny.notes,
      articleNotes: tiny.articleNotes,
    };
    const { result } = renderHook(() => useRows(rows));
    expect(result.current.pending).toBe(false);
    expect(result.current.classified).toEqual(oneShot(rows));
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
  const editedNoteArticle = lib.highlights.find((h) => h.id === editedNote.highlightId)!.articleId;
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
      // A snapshot reload of the same rows (fresh objects, equal content).
      rerender({ rows: reload(second) });
      await waitFor(() => expect(result.current.pending).toBe(false));
      expect(result.current.classified).toEqual(oneShot(second));
    }
  });

  it("a reload after a curation commit is classified within the same render, segmenting nothing", async () => {
    const { result, rerender } = renderHook(({ rows }) => useRows(rows), {
      initialProps: { rows: reload(base) },
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    const next = reload({
      ...base,
      highlights: base.highlights.filter((h) => h.id !== removedHighlight.id),
      notes: base.notes.map((n) => (n.id === editedNote.id ? { ...n, text: "Edited." } : n)),
    });
    const expected = oneShot(reload(next));
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    try {
      rerender({ rows: next });
      expect(result.current.pending).toBe(false);
      expect(result.current.classified).toEqual(expected);
      expect(segment).not.toHaveBeenCalled();
    } finally {
      segment.mockRestore();
    }
  });

  it("while a reload is still classifying, no removed or edited row is shown as current", async () => {
    const { result, rerender } = renderHook(({ rows }) => useRows(rows, 0), {
      initialProps: { rows: reload(base) },
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    const next = reload({
      ...base,
      // Changed anchors on the OTHER articles force real work, so the job
      // cannot finish in one zero-budget slice; the edited note's row is
      // reused and must already show its new text.
      highlights: base.highlights
        .filter((h) => h.id !== removedHighlight.id)
        .map((h) =>
          h.articleId === editedNoteArticle
            ? h
            : { ...h, position: { ...h.position, start: h.position.start + 1 } },
        ),
      notes: base.notes.map((n) => (n.id === editedNote.id ? { ...n, text: "Edited." } : n)),
    });
    rerender({ rows: next });
    expect(result.current.pending).toBe(true);
    const shown = result.current.classified;
    expect(ids(shown)).not.toContain(removedHighlight.id);
    const editedRow = shown?.entries.find(
      (e) => e.kind === "highlight" && e.note?.id === editedNote.id,
    );
    expect(editedRow?.kind === "highlight" && editedRow.note?.text).toBe("Edited.");
    // Every row shown is a fresh row exactly as a from-scratch
    // classification of the fresh snapshot shows it.
    const expected = oneShot(reload(next));
    const expectedById = new Map(expected.entries.map((e, i) => [ids(expected)[i], e] as const));
    const shownIds = ids(shown);
    shown?.entries.forEach((entry, i) => {
      expect(entry).toEqual(expectedById.get(shownIds[i]!));
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.classified).toEqual(oneShot(reload(next)));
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

  it("a later visit reuses the session classification: settled in the first render, segmenting nothing", async () => {
    const visited = reload(base);
    const first = renderHook(() => useRows(visited));
    await waitFor(() => expect(first.result.current.pending).toBe(false));
    first.unmount();

    const again = reload(base);
    const expected = oneShot(reload(base));
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    try {
      const { result } = renderHook(() => useRows(again));
      expect(result.current.pending).toBe(false);
      expect(result.current.classified).toEqual(expected);
      expect(segment).not.toHaveBeenCalled();
    } finally {
      segment.mockRestore();
    }
  });

  it("a first open shows the rows the reader sees first, fully classified, before the rest settle", async () => {
    const rows = reload(base);
    const expected = oneShot(rows);
    const byId = new Map(
      expected.entries.map((e) => [e.kind === "highlight" ? e.highlight.id : e.note.id, e]),
    );
    const articleIds = new Set(rows.articles.map((a) => a.id));
    // The last three resolvable highlights in storage order: resolved in
    // storage order they would come last.
    const first = rows.highlights
      .filter((h) => articleIds.has(h.articleId))
      .slice(-3)
      .map((h) => h.id);
    const seen: Array<{ classified: ReturnType<typeof useRows>["classified"]; pending: boolean }> =
      [];
    const { result } = renderHook(() => {
      const r = useClassifiedReview(rows.articles, rows.highlights, rows.notes, rows.articleNotes, {
        sliceMs: 0,
        resolveFirst: () => first,
      });
      seen.push(r);
      return r;
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.classified).toEqual(expected);

    const early = seen.find((r) => r.pending && r.classified !== null);
    expect(early).toBeDefined();
    const earlyIds = ids(early!.classified);
    for (const id of first) expect(earlyIds).toContain(id);
    // Fewer rows than the whole set, and each one exactly as it settles.
    expect(earlyIds.length).toBeLessThan(expected.entries.length);
    for (const entry of early!.classified!.entries) {
      const id = entry.kind === "highlight" ? entry.highlight.id : entry.note.id;
      expect(entry).toEqual(byId.get(id));
    }
  });

  it("a first open shows nothing before it settles when no first rows are named", async () => {
    const rows = reload(base);
    const seen: boolean[] = [];
    const { result } = renderHook(() => {
      const r = useClassifiedReview(rows.articles, rows.highlights, rows.notes, rows.articleNotes, {
        sliceMs: 0,
        resolveFirst: () => null,
      });
      seen.push(r.pending && r.classified !== null);
      return r;
    });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(seen).not.toContain(true);
  });
});
