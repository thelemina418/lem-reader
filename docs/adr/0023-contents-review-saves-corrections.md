# Contents review saves the reader's changes as corrections, not as the ingested original

Before a PDF or EPUB is saved, the reader can use **Contents review** to rename headings, change their level, take them out of the Contents or add new ones, and, for a book, choose where chapters begin. We decided that heading changes made there are saved as ordinary **corrections** layered over the article as ingested (ADR 0014), even though they happen before the article exists in the library. Chapter boundaries are saved on the book as the reader's choice. Reprocessing carries that choice over, as it does the display title.

We chose this because baking review changes into the ingested original would bring back the problem ADR 0014 avoids: the reader could not undo one change on its own or restore the original, and reprocessing would have to either throw the reader's work away or skip the improved ingest. Treating review as "corrections made early" also gives one place, the correction view, to revise them later.

## Considered options

- **Apply review changes to the ingested result before saving** (rejected): simpler to store, but it loses the original for exactly the documents most likely to need reprocessing (PDFs whose headings were guessed).

## Consequences

- An article added through Contents review can already carry corrections the first time it is opened, and "Restore original" shows the structure as it was guessed.
- Choosing chapter boundaries for a PDF book is not a correction: corrections act on blocks within one article, while chapter boundaries decide which articles exist.
