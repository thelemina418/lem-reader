// Spec #100 / issue #102 review — "curation commits must still produce a
// fresh, never-stale row". The Annotations destination over the REAL
// library snapshot (fake-indexeddb + loadLibrarySnapshot + the invalidation
// bus): each case persists a curation commit through the stores, invalidates
// the snapshot exactly as the committing surface does, and asserts the
// reloaded rows. A MutationObserver watches every DOM state in between:
// once the snapshot loaded after the commit is on the page, the rows on
// screen must already be the fresh ones — never a removed row, an old note
// text, or a removed article's section.
//
// One long article (thousands of paragraphs) makes a from-scratch
// classification take longer than a main-thread slice, so a panel that
// re-classified everything on reload would show its previous rows here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import {
  ArticleNoteSchema,
  ArticleSchema,
  HighlightRecordSchema,
  NoteRecordSchema,
} from "../../../src/content/schema";
import type { CanonicalArticle, HighlightRecord } from "../../../src/content/schema";
import {
  deriveQuoteSelector,
  graphemeClusters,
  normalizeText,
} from "../../../src/content/normalizeText";
import { findAllOccurrences } from "../../../src/annotations/resolution";

// The one observation point that is not the DOM: which snapshot the panel
// has COMMITTED to the page. Each loaded snapshot is tagged with the number
// of commits made before its load started; a layout effect (run right after
// React writes the DOM, before any MutationObserver callback) records the
// tag of the snapshot just committed. Once that tag covers the latest
// commit, the fresh snapshot is on the page — and so must its fresh rows be.
const loads = vi.hoisted(() => ({
  commits: 0,
  committedFor: -1,
  tagOf: new WeakMap<object, number>(),
}));
vi.mock("../../../src/ingestion/library/librarySnapshot", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/ingestion/library/librarySnapshot")>();
  return {
    ...actual,
    loadLibrarySnapshot: async (...args: Parameters<typeof actual.loadLibrarySnapshot>) => {
      const startedAfter = loads.commits;
      const snapshot = await actual.loadLibrarySnapshot(...args);
      loads.tagOf.set(snapshot, startedAfter);
      return snapshot;
    },
  };
});
vi.mock("../../../src/ingestion/library/useLibrarySnapshot", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/ingestion/library/useLibrarySnapshot")>();
  const { useLayoutEffect } = await import("react");
  return {
    ...actual,
    useLibrarySnapshot: () => {
      const result = actual.useLibrarySnapshot();
      useLayoutEffect(() => {
        loads.committedFor = loads.tagOf.get(result.snapshot) ?? -1;
      });
      return result;
    },
  };
});

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

const { db } = await import("../../../src/persistence/db");
const { saveHighlight, deleteHighlight } = await import("../../../src/persistence/highlightsStore");
const { saveNote } = await import("../../../src/persistence/notesStore");
const { editArticleNote, deleteArticleNote } =
  await import("../../../src/persistence/articleNotesStore");
const { invalidateLibrarySnapshot } =
  await import("../../../src/ingestion/library/librarySnapshotBus");
const { ReviewView } = await import("../../../src/routes/review/ReviewView");
// (Imported after the fake IndexedDB is installed: it opens the database.)
const { SettingsProvider } = await import("../../../src/settings/SettingsContext");

const para = (text: string) => ({ kind: "paragraph" as const, content: [{ text, marks: [] }] });

function article(id: string, title: string, paragraphs: string[], revision = 1): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision,
    lang: "en",
    provenance: {
      title,
      retrievedAt: "2026-01-01T00:00:00.000Z",
      originalHtmlHash: "0".repeat(64),
    },
    blocks: paragraphs.map(para),
  });
}

function highlight(id: string, a: CanonicalArticle, exact: string, day: number): HighlightRecord {
  const clusters = graphemeClusters(normalizeText(a), a.lang);
  const exactClusters = graphemeClusters(exact, a.lang);
  const [start, ...more] = findAllOccurrences(clusters, exactClusters);
  if (start === undefined || more.length > 0) throw new Error(`fixture: "${exact}" not unique`);
  const position = { start, end: start + exactClusters.length };
  return HighlightRecordSchema.parse({
    schemaVersion: 1,
    id,
    articleId: a.id,
    revision: a.revision,
    position,
    quote: deriveQuoteSelector(a, position),
    createdAt: `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    tags: [],
  });
}

const note = (highlightId: string, text: string) =>
  NoteRecordSchema.parse({
    schemaVersion: 1,
    id: `note-${highlightId}`,
    highlightId,
    text,
    updatedAt: "2026-02-20T00:00:00.000Z",
  });

const articleNote = (id: string, articleId: string, text: string) =>
  ArticleNoteSchema.parse({
    schemaVersion: 1,
    id,
    articleId,
    text,
    tags: [],
    createdAt: "2026-02-21T00:00:00.000Z",
    updatedAt: "2026-02-21T00:00:00.000Z",
  });

const LONG = article(
  "fresh-long",
  "A Long Work",
  Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} of the long work, numbered ${i}.`),
);
const SHORT = article("fresh-short", "A Short Essay", [
  "The morning register recorded every bell.",
  "The evening ledger tracked every debt.",
]);
const LONG_EARLY = highlight("hl-long-early", LONG, "Paragraph 10 of the long work", 1);
const LONG_LATE = highlight("hl-long-late", LONG, "Paragraph 3900 of the long work", 2);
const SHORT_MORNING = highlight("hl-morning", SHORT, "morning register recorded", 3);

const list = () => document.querySelector<HTMLElement>(".review-list");
const countText = () => document.querySelector(".review-count")?.textContent ?? "";
const listText = () => list()?.textContent ?? "";

interface Expect {
  count: number;
  present: readonly string[];
  absent: readonly string[];
}

/** Run `commit`, then wait for the panel to settle on `expected`. No DOM
 * state after the fresh snapshot is in may show a removed or superseded row
 * — busy or not. */
async function commitAndExpectFresh(commit: () => Promise<void>, expected: Expect) {
  const label = `${expected.count} ${expected.count === 1 ? "annotation" : "annotations"}`;
  const violations: string[] = [];
  let armed = false;
  const check = () => {
    if (!armed) return; // the commit has not landed yet
    if (loads.committedFor < loads.commits) return; // the fresh snapshot is not in yet
    const text = listText();
    for (const absent of expected.absent) {
      if (text.includes(absent)) violations.push(`stale "${absent}" shown as current`);
    }
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  try {
    await act(async () => {
      await commit();
      loads.commits++;
      armed = true;
      invalidateLibrarySnapshot();
    });
    await waitFor(
      () => {
        expect(countText()).toBe(label);
        expect(list()?.getAttribute("aria-busy")).not.toBe("true");
        for (const present of expected.present) expect(listText()).toContain(present);
        for (const absent of expected.absent) expect(listText()).not.toContain(absent);
      },
      { timeout: 10_000 },
    );
    check();
  } finally {
    observer.disconnect();
  }
  expect(violations).toEqual([]);
}

beforeEach(async () => {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  await db.articles.bulkPut([LONG, SHORT]);
  await db.highlights.bulkPut([LONG_EARLY, LONG_LATE, SHORT_MORNING]);
  await db.notes.put(note(LONG_LATE.id, "A first thought on the late paragraph."));
  render(
    <SettingsProvider>
      <ReviewView hasAppHistory={false} />
    </SettingsProvider>,
  );
  await waitFor(() => expect(countText()).toBe("3 annotations"), { timeout: 10_000 });
  await waitFor(() => expect(listText()).toContain("A first thought on the late paragraph."));
});

afterEach(() => {
  cleanup();
});

describe("Annotations destination — fresh rows after a curation commit (spec #100)", () => {
  it("a highlight added", async () => {
    await commitAndExpectFresh(
      () => saveHighlight(highlight("hl-evening", SHORT, "evening ledger tracked", 4)),
      { count: 4, present: ["evening ledger tracked"], absent: [] },
    );
  });

  it("a highlight's note edited", async () => {
    await commitAndExpectFresh(() => saveNote(note(LONG_LATE.id, "A revised thought entirely.")), {
      count: 3,
      present: ["A revised thought entirely."],
      absent: ["A first thought on the late paragraph."],
    });
  });

  it("a highlight removed", async () => {
    await commitAndExpectFresh(() => deleteHighlight(LONG_LATE.id), {
      count: 2,
      present: ["Paragraph 10 of the long work"],
      absent: ["Paragraph 3900 of the long work", "A first thought on the late paragraph."],
    });
  });

  it("an article note added, edited, then removed", async () => {
    await commitAndExpectFresh(
      () => editArticleNote(articleNote("an-1", SHORT.id, "An overall reflection.")),
      { count: 4, present: ["An overall reflection."], absent: [] },
    );
    await commitAndExpectFresh(
      () => editArticleNote(articleNote("an-1", SHORT.id, "A reconsidered reflection.")),
      { count: 4, present: ["A reconsidered reflection."], absent: ["An overall reflection."] },
    );
    await commitAndExpectFresh(() => deleteArticleNote("an-1"), {
      count: 3,
      present: [],
      absent: ["A reconsidered reflection."],
    });
  });

  it("an article removed: its highlights move to the orphan tail", async () => {
    await commitAndExpectFresh(() => db.articles.delete(SHORT.id), {
      count: 3,
      present: ["Annotations without an article", "morning register recorded"],
      absent: ["A Short Essay"],
    });
  });

  it("an article imported with a highlight, and a re-import that drops a highlighted passage", async () => {
    const imported = article("fresh-imported", "An Imported Piece", [
      "Imported words about tides and harbors.",
    ]);
    await commitAndExpectFresh(
      async () => {
        await db.articles.put(imported);
        await saveHighlight(highlight("hl-imported", imported, "tides and harbors", 5));
      },
      { count: 4, present: ["An Imported Piece", "tides and harbors"], absent: [] },
    );
    // Re-import of the long work without paragraph 3900: that highlight can
    // no longer be found, and the panel must say so on the next load.
    const reimported = article(
      LONG.id,
      "A Long Work",
      LONG.blocks.flatMap((b, i) =>
        i === 3900 ? [] : b.kind === "paragraph" ? [b.content[0]!.text] : [],
      ),
      2,
    );
    await commitAndExpectFresh(() => db.articles.put(reimported).then(() => undefined), {
      count: 4,
      present: [],
      absent: [],
    });
    const row = screen
      .getAllByRole("button", { name: /Paragraph 3900 of the long work/ })[0]!
      .closest("li");
    expect(row?.textContent).toContain("Article missing");
  });
});
