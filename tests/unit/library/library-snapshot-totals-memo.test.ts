// Issue #101 — reader → library navigation froze for seconds on a large
// library because every snapshot load re-segmented the FULL text of every
// article (the grapheme-total fold over freshly read article objects). The
// totals now come from a content-keyed memo: a reload over unchanged
// articles segments nothing, while any change to an article's text — an
// edit in place, a re-import over the same id and revision, a correction,
// a removal and re-add — is reflected in the very next load.
//
// Expected totals are hand-counted literals (ASCII text: one grapheme per
// character, "\n" between blocks), never recomputed the way the code does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ArticleSchema } from "../../../src/content/schema";
import type { CanonicalArticle } from "../../../src/content/schema";
import { applyCorrections, blockCorrection } from "../../../src/content/corrections/engine";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
(globalThis as { indexedDB?: typeof fakeIndexedDB }).indexedDB = fakeIndexedDB;
(globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange = IDBKeyRange;

const para = (text: string) => ({ kind: "paragraph" as const, content: [{ text, marks: [] }] });

function article(id: string, paragraphs: string[], revision = 1): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision,
    lang: "en",
    provenance: {
      title: `Article ${id}`,
      retrievedAt: "2026-01-01T00:00:00Z",
      originalHtmlHash: "hash",
    },
    blocks: paragraphs.map(para),
  });
}

async function modules() {
  const { db } = await import("../../../src/persistence/db");
  const { loadLibrarySnapshot } = await import("../../../src/ingestion/library/librarySnapshot");
  return { db, loadLibrarySnapshot };
}

beforeEach(async () => {
  await new Promise<void>((resolve) => {
    const req = fakeIndexedDB.deleteDatabase("lem-reader");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the snapshot's grapheme totals (issue #101)", () => {
  it("a reload over unchanged articles segments no article text again", async () => {
    const { db, loadLibrarySnapshot } = await modules();
    await db.articles.bulkPut([
      article("memo-one", ["First article body text."]),
      article("memo-two", ["Second.", "Two paragraphs."]),
    ]);
    const first = await loadLibrarySnapshot();
    expect(first.totalsByArticleId.get("memo-one")).toBe(24);
    expect(first.totalsByArticleId.get("memo-two")).toBe(23);

    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const second = await loadLibrarySnapshot();
    expect(segment).not.toHaveBeenCalled();
    expect(second.totalsByArticleId.get("memo-one")).toBe(24);
    expect(second.totalsByArticleId.get("memo-two")).toBe(23);
  });

  it("an edit in place (same id, same revision) changes the next load's total", async () => {
    const { db, loadLibrarySnapshot } = await modules();
    await db.articles.put(article("memo-edit", ["Short."]));
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-edit")).toBe(6);

    await db.articles.put(article("memo-edit", ["Rather longer now."]));
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-edit")).toBe(18);
  });

  it("a re-import at a new revision, and a removal then re-add, are both counted afresh", async () => {
    const { db, loadLibrarySnapshot } = await modules();
    await db.articles.put(article("memo-import", ["One two."]));
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-import")).toBe(8);

    await db.articles.put(article("memo-import", ["One two three."], 2));
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-import")).toBe(14);

    await db.articles.delete("memo-import");
    expect((await loadLibrarySnapshot()).totalsByArticleId.has("memo-import")).toBe(false);

    await db.articles.put(article("memo-import", ["Back."]));
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-import")).toBe(5);
  });

  it("a correction applied after a load is reflected in the next load's total", async () => {
    const { db, loadLibrarySnapshot } = await modules();
    const original = article("memo-correct", ["Keep this.", "Hide this related chrome."]);
    await db.articles.put(original);
    // "Keep this." (10) + "\n" + "Hide this related chrome." (25)
    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-correct")).toBe(36);

    const result = applyCorrections(original, []);
    const hide = blockCorrection("hide", result, result.view.blocks[1]!, {
      id: "hide-chrome",
      createdAt: "2026-11-27T00:00:00.000Z",
    })!;
    const { previewAddCorrection, applyCorrectionsChange } =
      await import("../../../src/persistence/correctionsStore");
    await applyCorrectionsChange(await previewAddCorrection(original.id, hide));

    expect((await loadLibrarySnapshot()).totalsByArticleId.get("memo-correct")).toBe(10);
  });
});
