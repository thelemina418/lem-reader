// Reprocessing an EPUB book (#64, spec #66 story 59; Seam 3): a book
// reprocesses as a whole book from its re-chosen original file, with the
// chapter consequences shown in the preview and applied only on explicit
// acceptance. Observed through the operation's public interface plus what
// the library holds afterwards.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
import {
  ArticleSchema,
  BookSchema,
  type CanonicalArticle,
  type UnplacedOutlineEntry,
} from "../../../src/content/schema";
import { deriveQuoteSelector, normalizeText } from "../../../src/content/normalizeText";
import type { EpubIngestionSuccess } from "../../../src/ingestion/IngestionClient";

Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
Object.assign(globalThis, { indexedDB: fakeIndexedDB, IDBKeyRange });

const para = (text: string) => ({ kind: "paragraph" as const, content: [{ text, marks: [] }] });
const BOOK = "epub-0123456789ab";
const stamp = "2026-01-01T00:00:00Z";

function chapter(
  index: number,
  title: string,
  hash: string,
  texts: string[],
  id = `${BOOK}-c${String(index).padStart(2, "0")}`,
): CanonicalArticle {
  return ArticleSchema.parse({
    id,
    revision: 1,
    lang: "en",
    provenance: { title, retrievedAt: stamp, originalHtmlHash: `sha256:${hash}` },
    blocks: texts.map(para),
    ingestionMeta: {
      source: "epub-chapter",
      origin: "upload",
      originalHtmlHash: `sha256:${hash}`,
      extractionConfidence: "high",
      bookId: BOOK,
      chapterIndex: index,
    },
  });
}

const one = chapter(0, "One", "one", ["The first chapter begins1 here, calmly."]);
const two = chapter(1, "Two", "two", ["The second chapter is the one that goes away."]);
const three = chapter(2, "Three", "three", ["The third chapter stays exactly the same."]);

const book = BookSchema.parse({
  id: BOOK,
  title: "A book",
  authors: ["An author"],
  language: "en",
  chapterArticleIds: [one.id, two.id, three.id],
  skippedChapterCount: 1,
  source: "epub-upload",
  originalFileHash: "sha256:book-bytes",
  tags: ["shelf"],
  addedAt: stamp,
});

// The re-processed book: chapter One gains a linked marker, Two is no longer
// admitted, and a previously skipped Interlude is admitted between them. Its
// fresh positional id (c01) is the dropped chapter's id.
function reingested(fileHash = "sha256:book-bytes"): EpubIngestionSuccess {
  const fresh = (c: CanonicalArticle) => ({
    ...c,
    provenance: { ...c.provenance, retrievedAt: "2026-11-27T00:00:00Z" },
  });
  const articles = [
    fresh(chapter(0, "One", "one", ["The first chapter begins here, calmly."])),
    fresh(chapter(1, "Interlude", "interlude", ["An interlude, once skipped."])),
    fresh(chapter(2, "Three", "three", ["The third chapter stays exactly the same."])),
  ];
  return {
    book: BookSchema.parse({
      ...book,
      tags: [],
      addedAt: "2026-11-27T00:00:00Z",
      chapterArticleIds: articles.map((a) => a.id),
      skippedChapterCount: 0,
      originalFileHash: fileHash,
    }),
    articles,
    skippedCount: 0,
    assets: [],
  };
}

function highlight(id: string, article: CanonicalArticle, exact: string) {
  const text = normalizeText(article);
  const start = [...text.slice(0, text.indexOf(exact))].length;
  const position = { start, end: start + [...exact].length };
  return {
    schemaVersion: 1 as const,
    id,
    articleId: article.id,
    revision: 1,
    position,
    quote: deriveQuoteSelector(article, position),
    createdAt: stamp,
  };
}

const completion = (articleId: string) => ({
  schemaVersion: 1 as const,
  targetKey: `article:${articleId}`,
  target: { kind: "book-chapter" as const, bookId: BOOK, articleId },
  finished: true,
  source: "reader" as const,
  updatedAt: stamp,
});

async function seed() {
  const { db } = await import("../../../src/persistence/db");
  await db.books.put(book);
  for (const c of [one, two, three]) await db.articles.put({ ...c, bookId: BOOK });
  await db.highlights.bulkPut([
    highlight("h-one", one, "here, calmly"),
    highlight("h-two", two, "goes away"),
  ]);
  await db.location.put({
    schemaVersion: 1,
    articleId: one.id,
    revision: 1,
    graphemeOffset: normalizeText(one).indexOf("here"),
    savedAt: stamp,
  });
  const { completionTargetKey } = await import("../../../src/content/completion");
  for (const id of [two.id, three.id]) {
    const row = completion(id);
    await db.completions.put({ ...row, targetKey: completionTargetKey(row.target) });
  }
  await db.collections.put({
    schemaVersion: 1,
    id: "plan",
    name: "Plan",
    entries: [
      {
        id: "e-two",
        target: { kind: "book-chapter", bookId: BOOK, articleId: two.id },
        addedAt: stamp,
      },
      { id: "e-book", target: { kind: "book", bookId: BOOK }, addedAt: stamp },
    ],
    createdAt: stamp,
    updatedAt: stamp,
  });
  return db;
}

const epub = () => new File(["epub"], "book.epub");

beforeEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.open();
});

afterEach(async () => {
  const { db } = await import("../../../src/persistence/db");
  await db.delete();
});

describe("reprocessing an EPUB book", () => {
  it("previews the whole book: chapters before and after, highlights, and chapter consequences, without writing", async () => {
    const db = await seed();
    const { previewBookReprocess } = await import("../../../src/persistence/reprocessStore");
    const before = JSON.stringify(await db.articles.toArray());

    const preview = await previewBookReprocess(BOOK, epub(), async () => reingested());

    expect(preview.chaptersBefore).toEqual(["One", "Two", "Three"]);
    expect(preview.chaptersAfter).toEqual(["One", "Interlude", "Three"]);
    expect(preview.removed.map((c) => c.title)).toEqual(["Two"]);
    expect(preview.added.map((c) => c.title)).toEqual(["Interlude"]);
    expect(preview.highlights.map((h) => [h.chapter, h.highlightId, h.outcome])).toEqual([
      ["One", "h-one", "confident"],
    ]);
    const labels = preview.consequences.map((c) => c.label).join("\n");
    expect(preview.consequences).toHaveLength(3);
    expect(labels).toMatch(/Two.*1 highlight/);
    expect(labels).toMatch(/finished status.*Two/);
    expect(labels).toMatch(/Two.*from “Plan”/);
    expect(JSON.stringify(await db.articles.toArray())).toBe(before);
  });

  it("refuses an EPUB that is not the original, calmly, and changes nothing", async () => {
    const db = await seed();
    const { previewBookReprocess, ReprocessRefusal } =
      await import("../../../src/persistence/reprocessStore");
    const attempt = previewBookReprocess(BOOK, epub(), async () => reingested("sha256:other"));
    await expect(attempt).rejects.toBeInstanceOf(ReprocessRefusal);
    await expect(attempt).rejects.toThrow(/not the original file/);
    expect(BookSchema.parse(await db.books.get(BOOK))).toEqual(book);
  });

  it("applies the book only with consequences accepted, keeping chapter identity and reader data", async () => {
    const db = await seed();
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const preview = await previewBookReprocess(BOOK, epub(), async () => reingested());

    await expect(applyBookReprocess(preview)).rejects.toThrow(/Explicit acceptance/);
    expect(BookSchema.parse(await db.books.get(BOOK))).toEqual(book);

    await applyBookReprocess(preview, { acceptConsequences: true });

    const after = BookSchema.parse(await db.books.get(BOOK));
    expect(after.tags).toEqual(["shelf"]);
    expect(after.addedAt).toBe(stamp);
    expect(after.skippedChapterCount).toBe(0);
    const [firstId, interludeId, thirdId] = after.chapterArticleIds;
    expect(firstId).toBe(one.id);
    expect(thirdId).toBe(three.id);
    // The dropped chapter's id is never reused for a different chapter.
    expect(interludeId).not.toBe(two.id);
    const chapters = await Promise.all(
      after.chapterArticleIds.map(async (id) => ArticleSchema.parse(await db.articles.get(id))),
    );
    expect(
      chapters.map((c) => [c.provenance.title, c.revision, c.ingestionMeta?.chapterIndex]),
    ).toEqual([
      ["One", 2, 0],
      ["Interlude", 1, 1],
      ["Three", 2, 2],
    ]);
    expect(normalizeText(chapters[0]!)).toBe("The first chapter begins here, calmly.");
    expect(await db.articles.where("bookId").equals(BOOK).count()).toBe(3);
    expect(await db.articles.get(two.id)).toBeUndefined();
    expect((await db.highlights.toArray()).map((h) => h.id)).toEqual(["h-one"]);
    expect((await db.location.get([one.id, 2]))?.graphemeOffset).toBe(
      normalizeText(chapters[0]!).indexOf("here"),
    );
    expect((await db.completions.toArray()).map((c) => c.target)).toEqual([
      completion(three.id).target,
    ]);
    expect((await db.collections.get("plan"))!.entries.map((e) => e.id)).toEqual(["e-book"]);
  });

  // Issue #207 — a book added before covers existed gains its cover by
  // being reprocessed with its original file; the cover is an asset of the
  // BOOK, written in the same transaction as the book row.
  it("gives an older book the cover its original file declares", async () => {
    const db = await seed();
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const cover = {
      assetId: "img-c0c0c0c0c0c0",
      contentType: "image/png" as const,
      byteLength: bytes.byteLength,
      bytes,
    };
    const preview = await previewBookReprocess(BOOK, epub(), async () => {
      const base = reingested();
      return { ...base, book: { ...base.book, coverAssetId: cover.assetId }, cover };
    });
    expect(preview.proposedBook.coverAssetId).toBe(cover.assetId);
    await applyBookReprocess(preview, { acceptConsequences: true });
    expect(BookSchema.parse(await db.books.get(BOOK)).coverAssetId).toBe(cover.assetId);
    const row = await db.assets.get([BOOK, cover.assetId]);
    expect(row?.byteLength).toBe(bytes.byteLength);
  });

  // Issue #220 — the reader's display overrides are the reader's: a
  // reprocess carries them over like tags and the chapter choice, and the
  // freshly ingested title/authors land underneath, untouched.
  it("keeps the book's reader-owned title, author and date", async () => {
    const db = await seed();
    const overrides = {
      readerTitle: "My name for it",
      readerAuthor: "The Editors",
      readerPublishedAt: "2001-05-04T12:00:00.000Z",
    };
    await db.books.put({ ...book, ...overrides });
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const preview = await previewBookReprocess(BOOK, epub(), async () => reingested());
    expect(preview.proposedBook).toMatchObject(overrides);
    await applyBookReprocess(preview, { acceptConsequences: true });
    const after = BookSchema.parse(await db.books.get(BOOK));
    expect(after).toMatchObject(overrides);
    expect(after.title).toBe("A book");
    expect(after.authors).toEqual(["An author"]);
  });

  // The reader's chosen cover is theirs: a reprocess carries its name over
  // and keeps its asset row, while the book's own cover is replaced by the
  // reprocessed one.
  it("keeps the reader's chosen cover and its picture", async () => {
    const db = await seed();
    const mine = new Uint8Array([82, 73, 70, 70, 9, 9, 9, 9]);
    const readerCover = "img-7eade7c07e71";
    await db.books.put({ ...book, readerCoverAssetId: readerCover });
    await db.assets.put({
      articleId: BOOK,
      assetId: readerCover,
      contentType: "image/webp",
      byteLength: mine.byteLength,
      data: new Blob([mine], { type: "image/webp" }),
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const cover = {
      assetId: "img-c0c0c0c0c0c0",
      contentType: "image/png" as const,
      byteLength: bytes.byteLength,
      bytes,
    };
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const preview = await previewBookReprocess(BOOK, epub(), async () => {
      const base = reingested();
      return { ...base, book: { ...base.book, coverAssetId: cover.assetId }, cover };
    });
    expect(preview.proposedBook.readerCoverAssetId).toBe(readerCover);
    await applyBookReprocess(preview, { acceptConsequences: true });
    const after = BookSchema.parse(await db.books.get(BOOK));
    expect(after.readerCoverAssetId).toBe(readerCover);
    expect(after.coverAssetId).toBe(cover.assetId);
    expect((await db.assets.get([BOOK, readerCover]))?.byteLength).toBe(mine.byteLength);
    expect((await db.assets.get([BOOK, cover.assetId]))?.byteLength).toBe(bytes.byteLength);
  });

  it("introduces no override on a book that had none", async () => {
    await seed();
    const { previewBookReprocess } = await import("../../../src/persistence/reprocessStore");
    const preview = await previewBookReprocess(BOOK, epub(), async () => reingested());
    expect("readerTitle" in preview.proposedBook).toBe(false);
    expect("readerAuthor" in preview.proposedBook).toBe(false);
    expect("readerPublishedAt" in preview.proposedBook).toBe(false);
  });

  it("refuses a preview made against an older state", async () => {
    const db = await seed();
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const preview = await previewBookReprocess(BOOK, epub(), async () => reingested());
    await db.highlights.put(highlight("h-new", two, "second chapter"));
    await expect(applyBookReprocess(preview, { acceptConsequences: true })).rejects.toThrow(
      /changed after the preview/,
    );
    expect(BookSchema.parse(await db.books.get(BOOK))).toEqual(book);
    expect(await db.articles.get(two.id)).toBeDefined();
  });
});

// Spec #81 / issue #90 — a book gains its embed cards when the reader
// reprocesses it: the preview lists every chapter's cards beside the chapter
// consequences, and applying writes the cards with their thumbnails as each
// chapter's assets.
describe("reprocessing brings embed cards to an EPUB book", () => {
  const THUMB = "img-abcdefabcdef";
  const videoCard = {
    kind: "embed-card" as const,
    embedKind: "video" as const,
    provider: { id: "youtube" as const, name: "YouTube" },
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    title: [{ text: "The open rabbit film", marks: [] }],
    thumbnail: { src: `asset:${THUMB}`, alt: "", width: 480, height: 360 },
    capture: "captured" as const,
  };
  const notCaptured = {
    kind: "embed-card" as const,
    embedKind: "other" as const,
    provider: { id: "unknown" as const, name: "archive.org" },
    url: "https://archive.org/details/BigBuckBunny_124",
    capture: "not-captured" as const,
  };

  function withCards(): EpubIngestionSuccess {
    const result = reingested();
    const [first, , third] = result.articles;
    first!.blocks = [...first!.blocks, videoCard];
    third!.blocks = [...third!.blocks, notCaptured];
    result.assets = [
      { assetId: THUMB, contentType: "image/jpeg", byteLength: 2, bytes: new Uint8Array([1, 2]) },
    ];
    return result;
  }

  it("lists each chapter's new cards with the chapter consequences, and applies them with their thumbnails", async () => {
    const db = await seed();
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");

    const preview = await previewBookReprocess(BOOK, epub(), async () => withCards());

    expect(preview.cards).toEqual([
      { chapter: "One", kind: "added", label: "YouTube video" },
      { chapter: "Three", kind: "added", label: "Embedded content from archive.org, not captured" },
    ]);
    // A not-captured card has no reading text: no passage shows it.
    expect(preview.changes.map((c) => c.chapter)).not.toContain("Three");
    expect(preview.consequences.length).toBeGreaterThan(0);

    await applyBookReprocess(preview, { acceptConsequences: true });

    const first = ArticleSchema.parse(await db.articles.get(one.id));
    const third = ArticleSchema.parse(await db.articles.get(three.id));
    expect(first.blocks.at(-1)).toEqual(videoCard);
    expect(third.blocks.at(-1)).toEqual(notCaptured);
    expect(
      (await db.assets.toArray()).map((row) => [row.articleId, row.assetId, row.byteLength]),
    ).toEqual([[one.id, THUMB, 2]]);
  });
});

describe("reprocessing a PDF book (issue #208)", () => {
  it("divides the re-read PDF where the reader chose, keeping chapter identity", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { saveBook } = await import("../../../src/persistence/booksStore");
    const { buildReviewSave, NO_EDITS } =
      await import("../../../src/ingestion/contents/contentsReviewModel");
    const { carryPdfChoice } = await import("../../../src/ingestion/contents/chapterChoiceCarry");
    const { evidence, p, pdfArticle } = await import("../ingestion/pdfBookFixture");
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");

    // Added with "The Sea" merged into "The River" and the river renamed.
    const original = pdfArticle();
    const saved = buildReviewSave(
      { kind: "pdf", article: original, evidence: evidence(), asBook: true },
      { ...NO_EDITS, startsRemoved: new Set([6]), chapterTitles: new Map([["s1", "Rivers"]]) },
      { createdAt: stamp, newId: () => "c1" },
    );
    if (saved.kind !== "book") throw new Error("expected a book");
    await saveBook(saved.book, saved.articles);

    // A better ingest finds a new first line; the outline is gone.
    const reread = pdfArticle([
      p("A title page line the better ingest found."),
      ...original.blocks,
    ]);
    const preview = await previewBookReprocess(
      saved.book.id,
      new File(["%PDF"], "calm.pdf"),
      async (_f, book) => {
        const split = carryPdfChoice({ article: reread, choice: book.chapterChoice });
        return { book: split.book, articles: split.articles, assets: [] };
      },
    );

    expect(preview.chaptersBefore).toEqual(["Opening pages", "Rivers", "Notes on Sources"]);
    expect(preview.chaptersAfter).toEqual(["Opening pages", "Rivers", "Notes on Sources"]);
    expect(preview.added).toEqual([]);
    expect(preview.removed).toEqual([]);
    expect(preview.proposedBook.chapterChoice).toEqual(saved.book.chapterChoice);
    await applyBookReprocess(preview);
    const after = BookSchema.parse(await db.books.get(saved.book.id));
    expect(after.chapterArticleIds).toEqual(saved.book.chapterArticleIds);
  });

  it("divides an added book again where the reader now chooses (Change chapters)", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { choiceFromEdits, editsFromChoice } =
      await import("../../../src/ingestion/contents/contentsReviewModel");
    const { carryPdfChoice } = await import("../../../src/ingestion/contents/chapterChoiceCarry");
    const { evidence, pdfArticle } = await import("../ingestion/pdfBookFixture");
    const { previewBookReprocess, applyBookReprocess } =
      await import("../../../src/persistence/reprocessStore");
    const book = await addPdfBook();
    const sea = book.chapterArticleIds[2]!;

    // The review reopens on the saved choice; the reader merges "The Sea"
    // into "The River".
    const doc = {
      kind: "pdf" as const,
      article: pdfArticle(),
      evidence: evidence(),
      asBook: true,
    };
    const reopened = editsFromChoice(doc, book.chapterChoice);
    const choice = choiceFromEdits(doc, {
      ...reopened,
      startsRemoved: new Set([...reopened.startsRemoved, 6]),
    });
    const preview = await previewBookReprocess(
      book.id,
      new File(["%PDF"], "calm.pdf"),
      async () => {
        const split = carryPdfChoice({ article: doc.article, evidence: doc.evidence, choice });
        return { book: split.book, articles: split.articles, assets: [] };
      },
    );

    expect(preview.chaptersBefore).toEqual([
      "Opening pages",
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
    expect(preview.chaptersAfter).toEqual(["Opening pages", "The River", "Notes on Sources"]);
    // The merged chapter leaves the book, and the reader is asked first.
    expect(preview.removed.map((c) => [c.articleId, c.title])).toEqual([[sea, "The Sea"]]);
    expect(preview.consequences.map((c) => c.kind)).toContain("chapter-removed");
    await applyBookReprocess(preview, { acceptConsequences: true });
    const after = BookSchema.parse(await db.books.get(book.id));
    expect(after.chapterArticleIds).toEqual(book.chapterArticleIds.filter((id) => id !== sea));
    expect(after.chapterChoice).toEqual(choice);
  });

  // Issue #237 — a chapter merged into the one before it: its text still
  // exists, now inside the chapter it joined, so its highlights go there.
  describe("carrying a merged or split chapter's reader data (issue #237)", () => {
    /** Re-divide the saved book with `startsRemoved` / `startsAdded` block
     * starts changed from the saved choice (Change chapters). */
    async function changeChapters(bookId: string, change: { remove?: number[]; add?: number[] }) {
      const { choiceFromEdits, editsFromChoice } =
        await import("../../../src/ingestion/contents/contentsReviewModel");
      const { carryPdfChoice } = await import("../../../src/ingestion/contents/chapterChoiceCarry");
      const { evidence, pdfArticle } = await import("../ingestion/pdfBookFixture");
      const { previewBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const { db } = await import("../../../src/persistence/db");
      const saved = BookSchema.parse(await db.books.get(bookId));
      const doc = {
        kind: "pdf" as const,
        article: pdfArticle(),
        evidence: evidence(),
        asBook: true,
      };
      const reopened = editsFromChoice(doc, saved.chapterChoice);
      const startsRemoved = new Set([...reopened.startsRemoved, ...(change.remove ?? [])]);
      const startsAdded = new Set([...reopened.startsAdded, ...(change.add ?? [])]);
      for (const n of change.add ?? []) startsRemoved.delete(n);
      const choice = choiceFromEdits(doc, { ...reopened, startsRemoved, startsAdded });
      return previewBookReprocess(bookId, new File(["%PDF"], "calm.pdf"), async () => {
        const split = carryPdfChoice({ article: doc.article, evidence: doc.evidence, choice });
        return { book: split.book, articles: split.articles, assets: [] };
      });
    }

    async function chapterArticle(id: string) {
      const { db } = await import("../../../src/persistence/db");
      return ArticleSchema.parse(await db.articles.get(id));
    }

    it("moves the merged chapter's confidently matched highlights and their notes into the chapter it joins", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const [, river, sea] = book.chapterArticleIds as [string, string, string, string];
      await db.highlights.put(highlight("h-sea", await chapterArticle(sea), "past the salt marsh"));
      await db.notes.put({
        schemaVersion: 1,
        id: "n-sea",
        highlightId: "h-sea",
        text: "Where the marsh begins.",
        updatedAt: stamp,
      });

      const preview = await changeChapters(book.id, { remove: [6] });

      expect(preview.highlightsMoved.map((m) => [m.highlightId, m.from, m.to])).toEqual([
        ["h-sea", "The Sea", "The River"],
      ]);
      expect(preview.removed).toEqual([{ articleId: sea, title: "The Sea", highlightCount: 0 }]);
      const label = preview.consequences.find((c) => c.kind === "chapter-removed")!.label;
      expect(label).toMatch(/1 highlight .*moves? to “The River”/);

      await applyBookReprocess(preview, { acceptConsequences: true });

      const moved = await db.highlights.get("h-sea");
      const riverNow = await chapterArticle(river);
      expect(moved?.articleId).toBe(river);
      expect(moved?.revision).toBe(riverNow.revision);
      const { resolveQuoteSelector } = await import("../../../src/content/normalizeText");
      expect(resolveQuoteSelector(riverNow, moved!.quote)).toEqual(moved!.position);
      expect((await db.notes.get("n-sea"))?.highlightId).toBe("h-sea");
    });

    it("keeps a highlight it cannot place confidently a listed consequence that still needs acceptance", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const sea = book.chapterArticleIds[2]!;
      const lost = highlight("h-lost", await chapterArticle(sea), "the salt marsh");
      // Words the re-read book no longer has anywhere.
      lost.quote = { prefix: "A passage ", exact: "the better ingest", suffix: " dropped." };
      await db.highlights.bulkPut([
        highlight("h-sea", await chapterArticle(sea), "past the salt marsh"),
        lost,
      ]);

      const preview = await changeChapters(book.id, { remove: [6] });

      expect(preview.highlightsMoved.map((m) => m.highlightId)).toEqual(["h-sea"]);
      expect(preview.removed[0]?.highlightCount).toBe(1);
      const label = preview.consequences.find((c) => c.kind === "chapter-removed")!.label;
      expect(label).toMatch(/other 1 highlight/);
      await expect(applyBookReprocess(preview)).rejects.toThrow(/Explicit acceptance/);
      expect((await db.highlights.get("h-sea"))?.articleId).toBe(sea);

      await applyBookReprocess(preview, { acceptConsequences: true });
      expect(await db.highlights.get("h-lost")).toBeUndefined();
      expect((await db.highlights.get("h-sea"))?.articleId).toBe(book.chapterArticleIds[1]);
    });

    it("re-anchors the reading position in the chapter the merged one joins", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const [, river, sea] = book.chapterArticleIds as [string, string, string, string];
      const seaText = normalizeText(await chapterArticle(sea));
      await db.location.bulkPut([
        { schemaVersion: 1, articleId: river, revision: 1, graphemeOffset: 4, savedAt: stamp },
        {
          schemaVersion: 1,
          articleId: sea,
          revision: 1,
          graphemeOffset: seaText.indexOf("past the salt"),
          savedAt: "2026-02-01T00:00:00Z",
        },
      ]);

      const preview = await changeChapters(book.id, { remove: [6] });
      expect(preview.positionsMoved.map((m) => [m.from, m.to])).toEqual([["The Sea", "The River"]]);
      const label = preview.consequences.find((c) => c.kind === "chapter-removed")!.label;
      expect(label).toMatch(/reading position moves to “The River”/);

      await applyBookReprocess(preview, { acceptConsequences: true });
      const riverNow = await chapterArticle(river);
      const { latestLocation } = await import("../../../src/persistence/readerRows");
      const position = await latestLocation(river);
      expect(position?.revision).toBe(riverNow.revision);
      expect(position?.savedAt).toBe("2026-02-01T00:00:00Z");
      expect(position?.graphemeOffset).toBe(normalizeText(riverNow).indexOf("past the salt"));
    });

    it("moves a merged chapter's bookmarks with their words, and says which go", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const [, river, sea] = book.chapterArticleIds as [string, string, string, string];
      const seaArticle = await chapterArticle(sea);
      const mark = (id: string, words: string) => {
        const { revision, position, quote } = highlight(id, seaArticle, words);
        return {
          schemaVersion: 1 as const,
          id,
          articleId: sea,
          revision,
          position,
          quote,
          note: "Back here",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        };
      };
      const lost = mark("b-lost", "past the salt marsh");
      await db.bookmarks.bulkPut([
        mark("b-sea", "The sea is where"),
        { ...lost, quote: { prefix: "", exact: "words nowhere in it", suffix: "" } },
      ]);

      const preview = await changeChapters(book.id, { remove: [6] });
      const label = preview.consequences.find((c) => c.kind === "chapter-removed")!.label;
      expect(label).toMatch(/1 bookmark moves to “The River”/);
      expect(label).toMatch(/other 1 bookmark/);

      await applyBookReprocess(preview, { acceptConsequences: true });
      const riverNow = await chapterArticle(river);
      const rows = await db.bookmarks.toArray();
      expect(rows.map((b) => [b.id, b.articleId, b.note])).toEqual([["b-sea", river, "Back here"]]);
      expect(rows[0]!.position.start).toBe(normalizeText(riverNow).indexOf("The sea is where"));
    });

    it("keeps the newest position when two merged chapters' positions land in one chapter", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const [, river, sea, notes] = book.chapterArticleIds as [string, string, string, string];
      const at = async (id: string, text: string) =>
        normalizeText(await chapterArticle(id)).indexOf(text);
      await db.location.bulkPut([
        {
          schemaVersion: 1,
          articleId: sea,
          revision: 1,
          graphemeOffset: await at(sea, "past the salt"),
          savedAt: "2026-03-01T00:00:00Z",
        },
        {
          schemaVersion: 1,
          articleId: notes,
          revision: 1,
          graphemeOffset: await at(notes, "listed at the end"),
          savedAt: "2026-02-01T00:00:00Z",
        },
      ]);

      const preview = await changeChapters(book.id, { remove: [6, 8] });
      expect(preview.positionsMoved.map((m) => m.from)).toEqual(["The Sea"]);
      const labels = preview.consequences.filter((c) => c.kind === "chapter-removed");
      expect(labels.map((c) => /reading position moves/.test(c.label))).toEqual([true, false]);

      await applyBookReprocess(preview, { acceptConsequences: true });
      const { latestLocation } = await import("../../../src/persistence/readerRows");
      expect((await latestLocation(river))?.graphemeOffset).toBe(
        normalizeText(await chapterArticle(river)).indexOf("past the salt"),
      );
    });

    it("moves highlights in the part of a chapter that now starts a chapter of its own (a split)", async () => {
      const { db } = await import("../../../src/persistence/db");
      const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
      const book = await addPdfBook();
      const river = book.chapterArticleIds[1]!;
      const riverNow = await chapterArticle(river);
      await db.highlights.bulkPut([
        highlight("h-town", riverNow, "past the town"),
        highlight("h-ford", riverNow, "when the water is low"),
      ]);

      // "At the ford" (block 3) becomes a chapter of its own.
      const preview = await changeChapters(book.id, { add: [3] });

      expect(preview.chaptersAfter).toContain("At the ford");
      expect(preview.highlightsMoved.map((m) => [m.highlightId, m.from, m.to])).toEqual([
        ["h-ford", "The River", "At the ford"],
      ]);
      expect(preview.highlights.map((h) => [h.highlightId, h.outcome])).toEqual([
        ["h-town", "confident"],
      ]);

      await applyBookReprocess(preview, { acceptConsequences: true });
      const ford = preview.added.find((c) => c.title === "At the ford")!.articleId;
      expect((await db.highlights.get("h-ford"))?.articleId).toBe(ford);
      expect((await db.highlights.get("h-town"))?.articleId).toBe(river);
    });
  });

  async function addPdfBook(unplaced?: UnplacedOutlineEntry[]) {
    const { saveBook } = await import("../../../src/persistence/booksStore");
    const { buildReviewSave, NO_EDITS } =
      await import("../../../src/ingestion/contents/contentsReviewModel");
    const { evidence, pdfArticle } = await import("../ingestion/pdfBookFixture");
    const saved = buildReviewSave(
      {
        kind: "pdf",
        article: pdfArticle(undefined, unplaced ? { unplacedOutlineEntries: unplaced } : {}),
        evidence: evidence(),
        asBook: true,
      },
      NO_EDITS,
      { createdAt: stamp, newId: () => "c1" },
    );
    if (saved.kind !== "book") throw new Error("expected a book");
    await saveBook(saved.book, saved.articles);
    return saved.book;
  }

  async function reprocessWith(bookId: string, unplaced?: UnplacedOutlineEntry[]) {
    const { carryPdfChoice } = await import("../../../src/ingestion/contents/chapterChoiceCarry");
    const { pdfArticle } = await import("../ingestion/pdfBookFixture");
    const { previewBookReprocess } = await import("../../../src/persistence/reprocessStore");
    return previewBookReprocess(bookId, new File(["%PDF"], "calm.pdf"), async (_f, book) => {
      const split = carryPdfChoice({
        article: pdfArticle(undefined, unplaced ? { unplacedOutlineEntries: unplaced } : {}),
        choice: book.chapterChoice,
      });
      return { book: split.book, articles: split.articles, assets: [] };
    });
  }

  it("puts the fresh ingest's unplaced outline entries on the proposed book (issue #225)", async () => {
    const { db } = await import("../../../src/persistence/db");
    const { applyBookReprocess } = await import("../../../src/persistence/reprocessStore");
    const book = await addPdfBook();
    expect(Object.keys(book)).not.toContain("unplacedOutlineEntries");

    const unplaced = [{ title: "Plates", depth: 0 }];
    const preview = await reprocessWith(book.id, unplaced);
    expect(preview.proposedBook.unplacedOutlineEntries).toEqual(unplaced);
    for (const plan of preview.kept)
      expect(Object.keys(plan.proposed.ingestionMeta!)).not.toContain("unplacedOutlineEntries");
    await applyBookReprocess(preview);
    expect(BookSchema.parse(await db.books.get(book.id)).unplacedOutlineEntries).toEqual(unplaced);
  });

  it("never carries saved unplaced outline entries the fresh ingest no longer has (issue #225)", async () => {
    const book = await addPdfBook([{ title: "A stale entry", depth: 0 }]);
    expect(book.unplacedOutlineEntries).toEqual([{ title: "A stale entry", depth: 0 }]);

    const preview = await reprocessWith(book.id);
    expect(Object.keys(preview.proposedBook)).not.toContain("unplacedOutlineEntries");
  });
});
