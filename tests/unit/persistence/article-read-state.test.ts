import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import { ArticleSchema } from "../../../src/content/schema";
import { textStamp } from "../../../src/content/sameText";
import {
  graphemeClusters,
  mainTextLength,
  normalizeText,
} from "../../../src/content/normalizeText";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange });

const { db } = await import("../../../src/persistence/db");
const { loadLocation, loadAllLocations, saveLocation, setArticleReadState } =
  await import("../../../src/persistence/locationStore");

function article(text = "A reader 👩🏽‍💻 enjoys café.") {
  return ArticleSchema.parse({
    id: "read-state-article",
    revision: 2,
    lang: "en",
    provenance: {
      title: "A reader",
      retrievedAt: "2026-09-08T00:00:00.000Z",
      originalHtmlHash: "sha256:" + "0".repeat(64),
    },
    blocks: [{ kind: "paragraph", content: [{ text, marks: [] }] }],
    footnotes: [],
  });
}

beforeEach(async () => {
  await db.location.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("explicit article reading state", () => {
  it("marks the current revision read at its normalized grapheme end", async () => {
    const target = article();
    await setArticleReadState(target, true);
    const result = await loadLocation(target.id, textStamp(target));
    expect(result).toMatchObject({
      ok: true,
      location: {
        articleId: target.id,
        revision: 2,
        graphemeOffset: graphemeClusters(normalizeText(target), target.lang).length,
      },
    });
  });

  // Spec #66 — Mark read writes the modern end pin (the main-text end), never
  // the legacy notes-end pin, so a footnoted article marked read is finished.
  it("marks a footnoted article read at its main-text end", async () => {
    const target = ArticleSchema.parse({
      ...article("Main text."),
      footnotes: [{ id: "fn-1", content: [{ text: "A longer note body.", marks: [] }] }],
    });
    await setArticleReadState(target, true);
    expect(await loadLocation(target.id, textStamp(target))).toMatchObject({
      ok: true,
      location: { graphemeOffset: mainTextLength(target) },
    });
    expect(mainTextLength(target)).toBe(10);
  });

  it("uses a positive end marker for documents without normalized text", async () => {
    const target = { ...article(), blocks: [] };
    await setArticleReadState(target, true);
    expect(await loadLocation(target.id, { revision: 2 })).toMatchObject({
      ok: true,
      location: { graphemeOffset: 1 },
    });
  });

  it("marks unread by removing every revision while retaining other articles", async () => {
    const target = article();
    for (const [articleId, revision] of [
      [target.id, 1],
      [target.id, 2],
      ["other-article", 1],
    ] as const) {
      await saveLocation({
        schemaVersion: 1,
        articleId,
        revision,
        graphemeOffset: 10,
        savedAt: "2026-09-08T00:00:00.000Z",
      });
    }
    await setArticleReadState(target, false);
    expect(await loadAllLocations()).toEqual([
      expect.objectContaining({ articleId: "other-article" }),
    ]);
    await setArticleReadState(target, false);
    expect(await loadLocation(target.id, { revision: 2 })).toEqual({ ok: true, location: null });
  });

  it("propagates write failure so the library can retain state and show an error", async () => {
    vi.spyOn(db.location, "put").mockRejectedValueOnce(new Error("Storage unavailable"));
    await expect(setArticleReadState(article(), true)).rejects.toThrow("Storage unavailable");
    expect(await loadAllLocations()).toEqual([]);
  });

  it("propagates deletion failure without falsely clearing the saved location", async () => {
    const target = article();
    await setArticleReadState(target, true);
    const rejectDelete = () => {
      throw new Error("Cannot update storage");
    };
    db.location.hook("deleting", rejectDelete);
    try {
      await expect(setArticleReadState(target, false)).rejects.toThrow("Cannot update storage");
      expect(await loadLocation(target.id, textStamp(target))).toMatchObject({
        ok: true,
        location: { revision: 2 },
      });
    } finally {
      db.location.hook("deleting").unsubscribe(rejectDelete);
    }
  });
});

// Issue #144 — the revision is a per-device counter, so the row under this
// device's [articleId+revision] key may have been saved against another
// device's different copy. Its offset would land in the wrong place.
describe("loading a position saved against another copy", () => {
  it("does not trust a position saved on a different text at the same revision", async () => {
    const mine = article("The words on this device.");
    const theirs = article("Other words on another device, after the site changed.");
    await db.location.put({
      schemaVersion: 1,
      articleId: theirs.id,
      revision: theirs.revision,
      text: textStamp(theirs).text,
      graphemeOffset: 20,
      savedAt: "2026-09-08T00:00:00.000Z",
    });
    expect(await loadLocation(mine.id, textStamp(mine))).toEqual({ ok: true, location: null });
    expect(await loadLocation(theirs.id, textStamp(theirs))).toMatchObject({
      ok: true,
      location: { graphemeOffset: 20 },
    });
  });
});
