# A reprocessed book carries annotations to the chapter its text went to, previewed and never silently

When the reader changes where a PDF book's chapters begin (**Change chapters** in **Reprocessing**), merging a chapter into the one before it used to delete the merged chapter's highlights, notes and reading position, behind an explicit consequence checklist. The text still exists, now inside the chapter it joined. We decided that a reprocessed book moves a highlight to another chapter article when its text is there: exactly one chapter that shares a passage with the text the highlight was made on finds it confidently, by the same quote-selector rule a revision uses (D5-01/D5-02). The highlight takes that chapter's article id, revision and text stamp. Its note follows, because notes are keyed by highlight. The reading position moves the same way when it is newer than the receiving chapter's own. A split works the same way: a kept chapter's highlight that no longer matches its own chapter (an orphan) moves to the new chapter that now holds its words.

ADR 0011 rules out _silent_ annotation reattachment. This move is not silent. The preview lists every highlight that moves, from which chapter to which, and every reading position. A highlight that is not found confidently, or is found in more than one chapter, does not move. A removed chapter's highlight goes with its chapter, as a listed consequence that needs explicit acceptance. A kept chapter's highlight stays listed as unmatched (CONTEXT.md "Reprocessing").

## Considered options

- **Keep deleting the merged chapter's reader data** (rejected): honest, but it throws away annotations whose text the reader still has.
- **Transfer completion and collection entries too** (rejected): the chapter the merged one joined is a different chapter. Finishing "The Sea" does not finish "The River", and a collection entry is never redirected to another chapter (the chapterConsequences rule). They stay disclosed consequences and go on apply.

## Consequences

- An EPUB chapter that current ingestion no longer admits takes the same path. A highlight moves only if another chapter shares a passage with it and holds its exact text and context.
- A highlight whose words a correction hides in the receiving chapter is not found there, so it is listed as lost. The merged chapter's own corrections do not move with it.
- A moved highlight keeps its stored quote (prefix and suffix included) as the recovery substrate. Its position and stamp are the receiving chapter's.
