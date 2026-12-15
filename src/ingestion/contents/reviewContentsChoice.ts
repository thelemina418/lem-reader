// src/ingestion/contents/reviewContentsChoice.ts
// Issue #208 (CONTEXT.md "Contents review") — when the Add dialog opens
// Contents review before saving a PDF or EPUB, on this device: every time,
// when the document's headings are uncertain (the default), or never. Review
// stays offered either way. The one place an absent setting is interpreted.
import type { ReviewContentsChoice } from "../../content/schema";

export const DEFAULT_REVIEW_CONTENTS: ReviewContentsChoice = "when-uncertain";

export const REVIEW_CONTENTS_OPTIONS: ReadonlyArray<{ id: ReviewContentsChoice; label: string }> = [
  { id: "always", label: "Always" },
  { id: "when-uncertain", label: "When uncertain" },
  { id: "never", label: "Never" },
];

/** The stored choice, or the default when none is stored. */
export function reviewContentsChoice(
  stored: ReviewContentsChoice | undefined,
): ReviewContentsChoice {
  return stored ?? DEFAULT_REVIEW_CONTENTS;
}

/** Does adding open Contents review first? `uncertain` is the document's
 * own state (no outline, or a flagged reading order); a review the reader
 * asked for always opens. */
export function opensReview(
  stored: ReviewContentsChoice | undefined,
  uncertain: boolean,
  asked: boolean,
): boolean {
  if (asked) return true;
  const choice = reviewContentsChoice(stored);
  return choice === "always" || (choice === "when-uncertain" && uncertain);
}
