// Issue #208 (ADR 0023) — Reprocessing carries the reader's chapter choice
// over to the re-read file.
import { describe, expect, it } from "vitest";
import { BookSchema } from "../../../src/content/schema";
import {
  carryEpubChoice,
  carryPdfChoice,
} from "../../../src/ingestion/contents/chapterChoiceCarry";
import { choiceFromPlan } from "../../../src/ingestion/contents/pdfBook";
import { evidence, pdfArticle } from "./pdfBookFixture";

describe("carryPdfChoice", () => {
  it("divides by today's defaults when the book was saved without a choice", () => {
    const split = carryPdfChoice({ article: pdfArticle(), evidence: evidence() });
    expect(split.articles.map((a) => a.provenance.title)).toEqual([
      "Opening pages",
      "The River",
      "The Sea",
      "Notes on Sources",
    ]);
  });

  it("divides by the saved choice, even where the defaults would differ", () => {
    const article = pdfArticle();
    const choice = choiceFromPlan(article, {
      level: 1,
      starts: [{ blockIndex: 6, title: "Seas", titleBlock: true }],
    });
    const split = carryPdfChoice({ article, evidence: evidence(), choice });
    expect(split.articles.map((a) => a.provenance.title)).toEqual(["Opening pages", "Seas"]);
  });
});

describe("carryEpubChoice", () => {
  const chapter = (n: number, source: string) => ({
    ...pdfArticle(),
    id: `epub-aaaaaaaaaaaa-c0${n}`,
    provenance: { ...pdfArticle().provenance, title: `Ch ${n}`, originalHtmlHash: source },
    ingestionMeta: {
      ...pdfArticle().ingestionMeta!,
      source: "epub-chapter" as const,
      chapterIndex: n,
    },
  });
  const articles = [chapter(0, "sha256:a"), chapter(1, "sha256:b"), chapter(2, "sha256:c")];
  const book = BookSchema.parse({
    id: "epub-aaaaaaaaaaaa",
    title: "Days",
    language: "en",
    chapterArticleIds: articles.map((a) => a.id),
    source: "epub-upload",
    originalFileHash: "sha256:days",
    addedAt: "2026-12-01T00:00:00.000Z",
  });

  it("keeps leave-outs and names by source, numbering the rest", () => {
    const choice = {
      kind: "epub" as const,
      chapters: [
        { source: "sha256:a", leftOut: true },
        { source: "sha256:c", title: "Last" },
      ],
    };
    const carried = carryEpubChoice(book, articles, choice);
    expect(
      carried.articles.map((a) => [a.provenance.title, a.ingestionMeta!.chapterIndex]),
    ).toEqual([
      ["Ch 1", 0],
      ["Last", 1],
    ]);
    expect(carried.book.chapterArticleIds).toEqual([
      "epub-aaaaaaaaaaaa-c01",
      "epub-aaaaaaaaaaaa-c02",
    ]);
    expect(carried.book.chapterChoice).toEqual(choice);
  });

  it("never empties a book the choice no longer describes", () => {
    const choice = {
      kind: "epub" as const,
      chapters: articles.map((a) => ({ source: a.provenance.originalHtmlHash, leftOut: true })),
    };
    expect(carryEpubChoice(book, articles, choice).articles).toHaveLength(3);
  });

  it("changes nothing without a choice", () => {
    expect(carryEpubChoice(book, articles, undefined)).toEqual({ book, articles });
  });
});
