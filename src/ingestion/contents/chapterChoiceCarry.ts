// src/ingestion/contents/chapterChoiceCarry.ts
// Issue #208 (ADR 0023) — Reprocessing carries a book's chapter choice over
// to the book re-read from its original file, like the display title: the
// reader's chapter boundaries, names and leave-outs are kept, the ingest
// evidence underneath is fresh. Pure.
//
//   - A PDF book is divided again where the saved choice says, each start
//     found by its text in the re-read PDF (planFromChoice); a book saved
//     without a choice is divided by today's defaults.
//   - An EPUB book's chapters are the EPUB's own documents: a left-out
//     document stays out and a renamed one keeps its name, matched by the
//     document's source fingerprint. A document the choice does not name is
//     a chapter as ingested.
import type { Book, CanonicalArticle, ChapterChoice } from "../../content/schema";
import type { PdfEvidence } from "../types";
import { NO_EDITS, pdfBookPlan } from "./contentsReviewModel";
import { planFromChoice, splitPdfBook, type PdfBookSplit } from "./pdfBook";

/** The re-read PDF divided into the saved book's chapters. */
export function carryPdfChoice(input: {
  readonly article: CanonicalArticle;
  readonly evidence?: PdfEvidence;
  readonly choice?: ChapterChoice;
  readonly addedAt?: string;
}): PdfBookSplit {
  const { article, evidence, choice } = input;
  const plan =
    choice?.kind === "pdf"
      ? planFromChoice(article, choice)
      : pdfBookPlan(
          { kind: "pdf", article, ...(evidence !== undefined ? { evidence } : {}), asBook: true },
          NO_EDITS,
        ).plan;
  return splitPdfBook({
    article,
    ...(evidence !== undefined ? { evidence } : {}),
    plan,
    ...(input.addedAt !== undefined ? { addedAt: input.addedAt } : {}),
  });
}

/** The re-read EPUB with the saved choice's leave-outs and names. */
export function carryEpubChoice(
  book: Book,
  articles: readonly CanonicalArticle[],
  choice: ChapterChoice | undefined,
): { book: Book; articles: CanonicalArticle[] } {
  if (choice?.kind !== "epub") return { book, articles: [...articles] };
  const bySource = new Map(choice.chapters.map((c) => [c.source, c]));
  const kept: CanonicalArticle[] = [];
  for (const article of articles) {
    const chosen = bySource.get(article.provenance.originalHtmlHash);
    if (chosen?.leftOut === true) continue;
    kept.push({
      ...article,
      provenance:
        chosen?.title !== undefined
          ? { ...article.provenance, title: chosen.title }
          : article.provenance,
      ingestionMeta:
        article.ingestionMeta !== undefined
          ? { ...article.ingestionMeta, chapterIndex: kept.length }
          : article.ingestionMeta,
    });
  }
  // Never an empty book: when every document the re-read EPUB has was left
  // out, the leave-outs no longer describe this file, so the book is kept
  // whole rather than emptied.
  if (kept.length === 0) return { book, articles: [...articles] };
  return {
    book: { ...book, chapterArticleIds: kept.map((a) => a.id), chapterChoice: choice },
    articles: kept,
  };
}
